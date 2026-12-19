const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const home = fs.mkdtempSync(path.join(os.tmpdir(), "open-project-gate."));
process.env.HOME = home;
const menus = require("../package.json").contributes.menus["webview/context"];
const told = (fake) => fake.executed.filter(([id, key]) => id === "setContext" && key === "betterGit.openProject").map((e) => e[2]);

(async () => {
	const results = [];
	for (const installed of [{}, { "justinkek.open-project-kek": { id: "justinkek.open-project-kek" } }]) {
		const fake = fakeVscode({ folders: [] });
		fake.installed = installed;
		fake.vscode.window.registerWebviewViewProvider = () => ({ dispose() {} });
		const extension = load(path.join(__dirname, ".."), fake.vscode);
		await extension.activate(fakeContext({ globalStorage: path.join(home, "storage", String(results.length)) }));
		await settle();
		results.push(told(fake));
		if (extension.deactivate) await extension.deactivate();
	}
	check("Better Git tells its menus whether Open Project is installed", results, [[false], [true]]);
	check(
		"so a commit's Open Pull Request in Worktree entries show only with Open Project there to open it",
		["betterGit.openPullRequestInWorktree", "betterGit.openPullRequestInWorktreeAtLastCommit"].map((id) => / && betterGit\.openProject$/.test(menus.find((m) => m.command === id).when)),
		[true, true],
	);
	check("and Open Pull Request on GitHub, which needs nothing else, shows without it", /openProject/.test(menus.find((m) => m.command === "betterGit.openPullRequestOnGitHub").when), false);
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
