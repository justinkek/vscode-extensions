// The title bar's pull request number: registered as a title variable, kept in
// a context key from the saved list, and named by window.title in the settings.
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, until, checker } = require("../../test-support/fake-vscode");
const { userFile } = require("../../test-support/user-config");

const check = checker();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "title-number."));
const shop = path.join(root, "shop");
const bin = path.join(root, "bin");
fs.mkdirSync(shop);
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
fs.watch = () => ({ close() {} });
global.fetch = async () => ({ ok: false, status: 404 });
process.env.PATH = `${bin}:${process.env.PATH}`;
const git = (...args) => execFileSync("git", ["-C", shop, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
git("init", "--quiet", "--initial-branch", "main");
git("remote", "add", "origin", "https://github.com/owner/shop.git");
git("commit", "--quiet", "--allow-empty", "--message", "one");
git("checkout", "--quiet", "-b", "fix/one");

const pr = (number, branch) => ({ number, branch, title: "One", author: "alice", url: `https://github.com/owner/shop/pull/${number}`, reviewers: [], reviews: [], labels: [], checks: [], updated: "2026-01-01T00:00:00Z", created: "2026-01-01T00:00:00Z" });
const start = async (missing) => {
	const fake = fakeVscode({ folders: [shop] });
	fake.vscode.RelativePattern = class {};
	fake.vscode.workspace.createFileSystemWatcher = () => ({ onDidChange: () => ({ dispose() {} }), onDidCreate: () => ({ dispose() {} }), dispose() {} });
	fake.vscode.window.registerWebviewViewProvider = () => ({ dispose() {} });
	if (missing)
		fake.commandResults.registerWindowTitleVariable = () => {
			throw new Error("command 'registerWindowTitleVariable' not found");
		};
	const globalState = { "pullRequests:owner/shop": { list: [pr(355, "fix/one")], at: "2026-01-01T00:00:00Z" } };
	const context = fakeContext({ globalState, globalStorage: path.join(root, "storage") });
	context.extensionUri = fake.vscode.Uri.file("/ext");
	const tree = await load(path.join(__dirname, ".."), fake.vscode).activate(context);
	await until(() => tree.loaded);
	const number = () => (fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.titleNumber").at(-1) || [])[2];
	return { fake, tree, number };
};

(async () => {
	const { fake, tree, number } = await start();
	const registered = fake.executed.find((e) => e[0] === "registerWindowTitleVariable");
	check("the title variable is registered for the context key", registered, ["registerWindowTitleVariable", "pullRequestNumber", "pullRequests.titleNumber"]);
	check("the branch's number comes from the saved list", number(), "  #355");
	tree.branch = "main";
	tree.show();
	check("a branch with no pull request has none, not even a space", number(), "");
	tree.viewing = { number: 9, merged: true, title: "Nine", author: "alice", url: "" };
	tree.showContext();
	check("a merged one only being read isn't this branch's", number(), "");
	tree.viewing = undefined;
	tree.branch = "HEAD";
	tree.useCheckedOut({ number: 9, merged: true, title: "Nine", author: "alice", url: "" });
	tree.showContext();
	check("the worktree of a merged one shows its number", number(), "  #9");
	tree.viewing = tree.checkedOut = undefined;
	tree.branch = "fix/one";
	tree.showContext();
	check("back on the branch, its own shows again", number(), "  #355");
	tree.list = [];
	tree.showContext();
	check("merged or closed, it goes", number(), "");

	const without = await start(true);
	check("a VS Code without the command still starts the extension", without.number(), "  #355");

	const settings = userFile("settings.json");
	if (settings) {
		const title = fs.readFileSync(settings, "utf8").match(/"window\.title": "(.*)"/)[1];
		check("window.title names it straight after the branch", title.includes("${activeRepositoryBranchName}${pullRequestNumber}${separator}"), true);
	}
	check.done();
})();
