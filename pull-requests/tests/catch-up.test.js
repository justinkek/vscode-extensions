// Checks Refresh's catch-up against real git repositories in a temporary
// folder: a branch behind its remote is fast-forwarded, keeping uncommitted
// changes to files the pull doesn't change; one with uncommitted changes to
// files the pull changes, or commits of its own, is left alone and reported
// behind; a branch with no upstream that origin lacks is skipped.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { checker } = require("../../test-support/fake-vscode");

Object.assign(process.env, {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "Alice",
	GIT_AUTHOR_EMAIL: "alice@example.com",
	GIT_COMMITTER_NAME: "Alice",
	GIT_COMMITTER_EMAIL: "alice@example.com",
});
const { catchUp, refusal, named } = require("../catch-up");

const check = checker();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "catch-up."));
const run = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const git = (dir, ...args) => run("-C", dir, ...args);
const commit = (dir, file, text) => {
	fs.writeFileSync(path.join(dir, file), text);
	git(dir, "add", file);
	git(dir, "commit", "-q", "-m", `Edit ${file}`);
};

// A remote with branch-7, a clone on it, and the remote then `ahead`
// commits further on
function setup(name, ahead = 2) {
	const remote = path.join(root, `${name}.git`);
	const seed = path.join(root, `${name}-seed`);
	const local = path.join(root, name);
	run("init", "-q", "--bare", remote);
	run("init", "-q", "-b", "branch-7", seed);
	commit(seed, "cart.txt", "one\n");
	git(seed, "remote", "add", "origin", remote);
	git(seed, "push", "-q", "origin", "branch-7");
	run("clone", "-q", "-b", "branch-7", remote, local);
	for (let i = 0; i < ahead; i++) commit(seed, `step-${i}.txt`, `${i}\n`);
	git(seed, "push", "-q", "origin", "branch-7");
	return { local, seed };
}

(async () => {
	{
		const { local, seed } = setup("clean");
		check("a clean branch behind its remote is fast-forwarded", await catchUp(local, "branch-7"), { state: "pulled", behind: 2 });
		check("after the pull HEAD is the remote's head", git(local, "rev-parse", "HEAD"), git(seed, "rev-parse", "HEAD"));
		check("a branch already up to date says current", await catchUp(local, "branch-7"), { state: "current", behind: 0 });
	}
	{
		const { local } = setup("asked");
		const before = git(local, "rev-parse", "HEAD");
		check("pull false only fetches and counts", await catchUp(local, "branch-7", { pull: false }), { state: "behind", behind: 2 });
		check("pull false leaves HEAD", git(local, "rev-parse", "HEAD"), before);
	}
	{
		const { local, seed } = setup("edited");
		commit(seed, "cart.txt", "two\n");
		git(seed, "push", "-q", "origin", "branch-7");
		fs.writeFileSync(path.join(local, "cart.txt"), "changed here\n");
		const before = git(local, "rev-parse", "HEAD");
		const result = await catchUp(local, "branch-7");
		check("an uncommitted change to a file the pull changes stops the pull", result, { state: "changes", behind: 3, files: ["cart.txt"] });
		check("uncommitted changes leave HEAD", git(local, "rev-parse", "HEAD"), before);
		check("the uncommitted change is kept", fs.readFileSync(path.join(local, "cart.txt"), "utf8"), "changed here\n");
		check("Pull says why, naming the file", refusal(result), "Not pulled: this worktree has uncommitted changes to files the pull changes (cart.txt). Commit or stash them, then Pull for the 3 commits it's behind.");
	}
	{
		const { local, seed } = setup("edited-elsewhere");
		fs.writeFileSync(path.join(local, "cart.txt"), "changed here\n");
		check("an uncommitted change to a file the pull doesn't change doesn't stop the pull", await catchUp(local, "branch-7"), { state: "pulled", behind: 2 });
		check("after it HEAD is the remote's head", git(local, "rev-parse", "HEAD"), git(seed, "rev-parse", "HEAD"));
		check("and the uncommitted change is kept", fs.readFileSync(path.join(local, "cart.txt"), "utf8"), "changed here\n");
	}
	{
		const { local } = setup("untracked-in-the-way");
		fs.writeFileSync(path.join(local, "step-0.txt"), "mine\n");
		const result = await catchUp(local, "branch-7");
		check("an untracked file the pull adds stops the pull", [result.state, result.files], ["changes", ["step-0.txt"]]);
		check("and is kept", fs.readFileSync(path.join(local, "step-0.txt"), "utf8"), "mine\n");
	}
	{
		const { local } = setup("diverged", 1);
		commit(local, "mine.txt", "mine\n");
		const before = git(local, "rev-parse", "HEAD");
		const result = await catchUp(local, "branch-7");
		check("commits of its own stop the pull", result, { state: "diverged", behind: 1 });
		check("commits of its own leave HEAD", git(local, "rev-parse", "HEAD"), before);
		check("Pull says why, in the singular", refusal(result), "Not pulled: this branch has commits the pull request doesn't, and is 1 commit behind it. Rebase or merge by hand.");
	}
	{
		const { local } = setup("untracked-only");
		fs.writeFileSync(path.join(local, "notes.txt"), "scratch\n");
		check("an untracked file nothing touches doesn't stop the pull", (await catchUp(local, "branch-7")).state, "pulled");
	}
	{
		const { local } = setup("unreachable");
		git(local, "remote", "set-url", "origin", path.join(root, "gone.git"));
		const result = await catchUp(local, "branch-7");
		check("a failed fetch of the upstream says so", [result.state, /^Couldn't pull: /.test(refusal(result))], ["failed", true]);
	}
	{
		const { local } = setup("no-upstream");
		git(local, "checkout", "-q", "-b", "branch-8");
		const result = await catchUp(local, "branch-8");
		check("a branch with no upstream that origin doesn't have is skipped, saying nothing", [result.state, refusal(result)], ["none", undefined]);
	}
	// git goes over an ignored file without a word
	const forced = (dir, file, text) => {
		fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
		fs.writeFileSync(path.join(dir, file), text);
		git(dir, "add", "--force", file);
		git(dir, "commit", "-q", "-m", `Add ${file}`);
	};
	const kept = (file) => (fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file, "utf8") : "gone");
	{
		const { seed, local } = setup("ignored", 0);
		commit(seed, ".gitignore", "*.env\nbuild\n");
		git(seed, "push", "-q", "origin", "branch-7");
		await catchUp(local, "branch-7");
		fs.writeFileSync(path.join(local, "local.env"), "mine\n");
		fs.writeFileSync(path.join(local, "build"), "mine\n");
		forced(seed, "local.env", "theirs\n");
		git(seed, "push", "-q", "origin", "branch-7");
		const file = await catchUp(local, "branch-7");
		check("an ignored file the pull would go over is kept, and named", [file.state, file.files, kept(path.join(local, "local.env"))], ["changes", ["local.env"], "mine\n"]);
		fs.rmSync(path.join(local, "local.env"));
		forced(seed, "build/out.txt", "theirs\n");
		git(seed, "push", "-q", "origin", "branch-7");
		const folder = await catchUp(local, "branch-7");
		check("so is one where a folder of the pull's goes", [folder.state, kept(path.join(local, "build"))], ["changes", "mine\n"]);
		fs.rmSync(path.join(local, "build"), { recursive: true });
		check("with them out of the way it's pulled", (await catchUp(local, "branch-7")).state, "pulled");
	}
	{
		const { seed, local } = setup("own-files", 0);
		commit(seed, "plain", "file\n");
		forced(seed, "dir/one.txt", "1\n");
		git(seed, "push", "-q", "origin", "branch-7");
		await catchUp(local, "branch-7");
		git(seed, "mv", "cart.txt", "Cart.txt");
		git(seed, "rm", "-q", "plain", "dir/one.txt");
		forced(seed, "plain/inside.txt", "2\n");
		forced(seed, "dir", "now a file\n");
		git(seed, "push", "-q", "origin", "branch-7");
		const result = await catchUp(local, "branch-7");
		check("a rename by case, a file become a folder and a folder become a file are git's own, and pulled", [result.state, kept(path.join(local, "dir")), kept(path.join(local, "plain/inside.txt"))], ["pulled", "now a file\n", "2\n"]);
	}
	{
		// A fork's pull request, whose branch moves by itself when it's opened
		const { seed, local } = setup("fork", 0);
		const { openFork } = require("../../open-project/worktree-jobs");
		const head = () => git(seed, "push", "-q", "--force", "origin", "HEAD:refs/pull/5/head");
		commit(seed, ".gitignore", "*.env\n");
		head();
		const params = { main: local, branch: "pr-5-from-ana", owner: "ana", repo: "shop", number: 5 };
		const { dir } = await openFork(params);
		fs.writeFileSync(path.join(dir, "local.env"), "mine\n");
		forced(seed, "local.env", "theirs\n");
		head();
		const { left } = await openFork(params);
		check("a fork's branch isn't moved over an ignored file either, and says so", [left, kept(path.join(dir, "local.env"))], ["its worktree has files in the way", "mine\n"]);
		fs.rmSync(path.join(dir, "local.env"));
		check("and is once it's out of the way", [(await openFork(params)).left, kept(path.join(dir, "local.env"))], ["", "theirs\n"]);
	}
	{
		check("more than three files are counted", named(["a/one.js", "two.js", "three.js", "four.js", "five.js"]), "one.js, two.js, three.js and 2 more");
	}
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
