// Where a branch left its pull request's base, as the comment boxes take it
const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
const { forkOf } = require("../review/fork");

const check = checker();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fork-"));
const git = (...args) =>
	childProcess
		.execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: ["ignore", "pipe", "ignore"] })
		.toString()
		.trim();
const commit = (message) => (git("commit", "--quiet", "--allow-empty", "--message", message), git("rev-parse", "HEAD"));

(async () => {
	git("init", "--quiet", "--initial-branch", "main");
	const first = commit("first");
	git("checkout", "--quiet", "-b", "feature");
	commit("change");
	git("checkout", "--quiet", "main");
	const second = commit("second");
	git("update-ref", "refs/remotes/origin/main", second);
	git("checkout", "--quiet", "feature");
	git("merge", "--quiet", "--no-edit", "main");
	check("a branch that merged in main before GitHub compared it again left it where GitHub says, as its diffs do", await forkOf(dir, { base: "main", baseOid: first }), first);
	check("and where origin's copy says when GitHub's base commit isn't here", await forkOf(dir, { base: "main", baseOid: "1".repeat(40) }), second);
	fs.rmSync(dir, { recursive: true });
	check.done();
})();
