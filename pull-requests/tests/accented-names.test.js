// Checks files whose names git lists in quotes, as ones with an accent: their
// renames, the commits compared, binary files and conflicts, read by real git
// in a repository of its own.
const { execFile, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "accents."));
const shop = path.join(root, "shop");
process.env.HOME = root;
fs.mkdirSync(shop);
const git = (...args) => execFileSync("git", ["-C", shop, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (name, text) => {
	fs.mkdirSync(path.dirname(path.join(shop, name)), { recursive: true });
	fs.writeFileSync(path.join(shop, name), text);
};
const commit = (message) => (git("add", "--all"), git("commit", "--quiet", "--message", message), git("rev-parse", "HEAD"));
git("init", "--quiet", "--initial-branch=main");
git("config", "user.name", "T");
git("config", "user.email", "t@example.com");
write("docs/café.txt", "1\n2\n3\n4\n5\n6\n");
write('say "hi"\tthere.txt', "a\n");
write("日本.txt", "a\n");
const baseOid = commit("base");
git("checkout", "--quiet", "-b", "fix/one");
git("mv", "docs/café.txt", "docs/thé.txt");
write("日本.txt", "b\n");
write('say "hi"\tthere.txt', "b\n");
write("naïve.bin", Buffer.from([0, 1, 2, 0]));
const headOid = commit("change");

const fake = fakeVscode({ folders: [shop] });
load(path.join(__dirname, ".."), fake.vscode);
fake.vscode.workspace.fs.stat = async (uri) => fs.statSync(uri.fsPath);
const { ThisPullRequest } = require("../this-pull-request");
const { mergeBase } = require("../merge-job");
const run = (command, args) => new Promise((resolve) => execFile(command, args, (err, out, stderr) => resolve({ err: err && (stderr.trim() || err.message), out })));
const view = new ThisPullRequest(fakeContext({ globalState: {}, globalStorage: path.join(root, "storage") }), { dir: shop, repo: "owner/shop", shown: { number: 7, branch: "fix/one", title: "One" } }, run);
const file = (name, change = "MODIFIED") => ({ path: name, change, additions: 1, deletions: 1 });
view.detail = { number: 7, headOid, baseOid, base: "main", files: [file("docs/thé.txt", "RENAMED"), file("日本.txt"), file('say "hi"\tthere.txt'), file("naïve.bin", "ADDED")] };

(async () => {
	const { renames } = await view.base();
	check("a renamed file's old name is found", [...renames], [["docs/thé.txt", "docs/café.txt"]]);
	await view.findBinaries();
	check("a binary file is known as one", view.isBinary("naïve.bin"), true);
	await view.compareCommits(headOid, headOid);
	const range = view.rangeChanges();
	check("the commits compared change each file by its name", range && [...range.files.keys()].sort(), ["docs/thé.txt", "naïve.bin", 'say "hi"\tthere.txt', "日本.txt"].sort());

	const origin = path.join(root, "origin.git");
	execFileSync("git", ["clone", "--quiet", "--bare", shop, origin]);
	git("remote", "add", "origin", origin);
	git("checkout", "--quiet", "main");
	write("日本.txt", "c\n");
	commit("main's");
	git("push", "--quiet", "origin", "main");
	git("checkout", "--quiet", "fix/one");
	const merged = await mergeBase({ dir: shop, base: "main" });
	check("a file left in conflict is given by its name, to open", merged.files && merged.files.map((f) => [f, fs.existsSync(path.join(shop, f))]), [["日本.txt", true]]);
	git("merge", "--abort");
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
