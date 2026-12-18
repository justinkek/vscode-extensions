// A pull request in a real git repository of its own, with stand-ins for
// VS Code and GitHub, for the tests of how each kind of file change shows.
const { execFile, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load } = require("../../test-support/fake-vscode");

const made = [];

// `steps`: what each commit does to the repository, the first being the base
// and the rest the pull request's own
function scratch(...steps) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-pr."));
	made.push(root);
	process.env.HOME = root;
	const shop = path.join(root, "shop");
	fs.mkdirSync(shop);
	const git = (...args) => execFileSync("git", ["-C", shop, "-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "protocol.file.allow=always", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
	const at = (name) => path.join(shop, name);
	const repository = {
		root,
		git,
		at,
		write: (name, text) => {
			fs.mkdirSync(path.dirname(at(name)), { recursive: true });
			fs.writeFileSync(at(name), text);
		},
		remove: (name) => fs.rmSync(at(name), { recursive: true }),
		link: (name, to) => fs.symlinkSync(to, at(name)),
		commit: () => (git("add", "--all"), git("commit", "--quiet", "--message", "x"), git("rev-parse", "HEAD")),
	};
	git("init", "--quiet", "--initial-branch=main");
	const commits = [];
	for (const [i, step] of steps.entries()) {
		step(repository);
		commits.push(repository.commit());
		if (!i) git("checkout", "--quiet", "-b", "fix/one");
	}
	const [base] = commits;
	const head = commits.at(-1);

	const fake = fakeVscode({ folders: [shop] });
	load(path.join(__dirname, ".."), fake.vscode);
	fake.vscode.workspace.fs.stat = async (uri) => fs.statSync(uri.fsPath);
	fake.vscode.workspace.fs.readFile = async (uri) => fs.readFileSync(uri.fsPath);
	const { ThisPullRequest } = require("../this-pull-request");
	const { detailOf } = require("../source-github");
	const run = (command, args) => new Promise((resolve) => execFile(command, args, { maxBuffer: 16 * 1024 * 1024 }, (err, out, stderr) => resolve({ err: err && (stderr.trim() || err.message), out: out || "" })));
	const owner = { dir: shop, repo: "owner/shop", shown: { number: 7, branch: "fix/one", title: "One" }, source: { setViewedMany: async () => ({ refused: [] }) }, saveList() {}, show() {} };
	const view = new ThisPullRequest(fakeContext({ globalState: {}, globalStorage: path.join(root, "storage") }), owner, run);
	view.key = "owner/shop#7";

	// The files as GitHub's API lists them: [path, change, added, deleted]
	const list = (...files) => {
		const nodes = files.map(([name, changeType = "MODIFIED", additions = 1, deletions = 1]) => ({ path: name, changeType, additions, deletions, viewerViewedState: "UNVIEWED" }));
		view.detail = detailOf({ id: "PR_7", number: 7, baseRefName: "main", baseRefOid: base, headRefOid: head, files: { nodes }, commits: { nodes: [] } });
	};
	// Everything git is asked about the files, for their rows
	const ask = async () => {
		for (const find of ["findBinaries", "findGenerated", "findRenames", "findEntries"]) await view[find]();
	};
	const row = (name) => view.fileItem({ kind: "file", name: path.posix.basename(name), path: name, file: view.detail.files.find((f) => f.path === name) });
	const pages = (type) => fake.panels.filter((p) => p.viewType === type && !p.disposed);
	const says = (panel) => [panel.title, panel.webview.html.match(/<p>(.*?)<\/p>/)[1]];
	const text = (uri) => (uri.scheme === "file" ? (fs.existsSync(uri.fsPath) ? fs.readFileSync(uri.fsPath, "utf8") : "not on disk") : view.provideTextDocumentContent(uri));
	// Opens a file, giving its note page's title and what it says, its diff's
	// title and two sides, or the one side it opens alone
	const opened = async (name, options) => {
		const before = fake.executed.length;
		await view.openFile(name, options);
		const call = fake.executed.slice(before).find((e) => /^vscode\.(diff|open|openWith)$/.test(e[0]));
		if (call) return call[0] === "vscode.diff" ? [call[3], await text(call[1]), await text(call[2])] : [await text(call[1])];
		const note = pages("pullRequests.unchanged").at(-1);
		if (note) return says(note);
		const page = fake.panels.filter((p) => !p.disposed).at(-1);
		return page ? [page.viewType, page.title] : "nothing";
	};
	return { ...repository, shop, fake, view, owner, run, commits, base, head, list, ask, row, pages, opened, text };
}

const cleanUp = () => made.forEach((root) => fs.rmSync(root, { recursive: true, force: true }));

module.exports = { scratch, cleanUp };
