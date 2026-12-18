// Checks that a symlink's or submodule's row opens what git keeps of it, where
// the link points and the submodule's commit, read by real git in a repository
// of its own.
const { execFile, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "links."));
const shop = path.join(root, "shop");
const library = path.join(root, "module");
const git = (dir, ...args) =>
	execFileSync("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "protocol.file.allow=always", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const commit = (dir) => (git(dir, "add", "--all"), git(dir, "commit", "--quiet", "--message", "x"), git(dir, "rev-parse", "HEAD"));
for (const dir of [shop, library]) {
	fs.mkdirSync(dir);
	git(dir, "init", "--quiet");
}
fs.writeFileSync(path.join(library, "s.txt"), "1\n");
const was = commit(library);
git(shop, "submodule", "--quiet", "add", library, "lib/mod");
fs.writeFileSync(path.join(shop, "a.txt"), "a\n");
fs.writeFileSync(path.join(shop, "b.txt"), "b\n");
fs.symlinkSync("a.txt", path.join(shop, "link.txt"));
const baseOid = commit(shop);
fs.writeFileSync(path.join(library, "s.txt"), "2\n");
const now = commit(library);
git(path.join(shop, "lib/mod"), "pull", "--quiet", library);
fs.unlinkSync(path.join(shop, "link.txt"));
fs.symlinkSync("b.txt", path.join(shop, "link.txt"));
fs.symlinkSync("lib", path.join(shop, "folder-link"));
fs.symlinkSync("nowhere.txt", path.join(shop, "broken.txt"));
fs.writeFileSync(path.join(shop, "a.txt"), "aa\n");
const headOid = commit(shop);

const fake = fakeVscode({ folders: [shop] });
load(path.join(__dirname, ".."), fake.vscode);
fake.vscode.workspace.fs.stat = async (uri) => fs.statSync(uri.fsPath);
const { ThisPullRequest } = require("../this-pull-request");
const run = (command, args) => new Promise((resolve) => execFile(command, args, (err, out, stderr) => resolve({ err: err && (stderr.trim() || err.message), out })));
const view = new ThisPullRequest(fakeContext({ globalState: {}, globalStorage: path.join(root, "storage") }), { dir: shop, repo: "owner/shop", shown: { number: 7, branch: "fix/one", title: "One" } }, run);
const file = (name, change = "MODIFIED") => ({ path: name, change, additions: 1, deletions: 1 });
view.detail = { number: 7, headOid, baseOid, files: [file("link.txt"), file("folder-link", "ADDED"), file("broken.txt", "ADDED"), file("lib/mod"), file("a.txt")] };
view.base = async () => ({ fork: baseOid, renames: new Map() });
const text = (uri) => (uri.scheme === "file" ? `on disk: ${path.basename(uri.fsPath)}` : view.provideTextDocumentContent(uri));
const opened = async (name) => {
	const before = fake.executed.length;
	const messages = fake.messages.length;
	await view.openFile(name);
	const call = fake.executed.slice(before).find((e) => /^vscode\.(diff|open|openWith)$/.test(e[0]));
	if (!call) return fake.messages.slice(messages).map((m) => m.text);
	return call[0] === "vscode.diff" ? [await text(call[1]), await text(call[2]), call[3]] : [await text(call[1])];
};

(async () => {
	check("a symlink opens as where it pointed and points, not the file it points to", await opened("link.txt"), ["a.txt", "b.txt", "link.txt (#7)"]);
	check("an added one to a folder opens as where it points", await opened("folder-link"), ["lib"]);
	check("an added one to nothing isn't taken as missing from the worktree", await opened("broken.txt"), ["nowhere.txt"]);
	check("a submodule opens as its commits", await opened("lib/mod"), [`Subproject commit ${was}\n`, `Subproject commit ${now}\n`, "mod (#7)"]);
	check("any other file still opens against the one in the worktree", await opened("a.txt"), ["a\n", "on disk: a.txt", "a.txt (#7)"]);
	await view.openAllChanges();
	const all = fake.executed.filter((e) => e[0] === "vscode.changes").at(-1)[2];
	check(
		"and in All Changes",
		await Promise.all(all.map(([, , right]) => text(right))),
		["b.txt", "lib", "nowhere.txt", `Subproject commit ${now}\n`, "on disk: a.txt"],
	);
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
