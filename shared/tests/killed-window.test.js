// Kills a window (killed-window.js) while it changes a throwaway repository,
// and checks the change still ends whole. git is slowed by a stand-in on PATH
// that waits and prints before the step named, then runs the real one, so the
// window dies just before it.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "killed-window.")));
const real = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();
const bin = path.join(home, "bin");
fs.mkdirSync(bin);
const config = path.join(home, "config");
fs.writeFileSync(config, `[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n`);
// The step named by SLOW is announced, then waited for
fs.writeFileSync(
	path.join(bin, "git"),
	`#!/bin/bash
for arg in "$@"; do
	# origin reads as GitHub's, and is fetched from a folder
	if [ "$arg" = get-url ]; then echo https://github.com/acme/shop.git; exit; fi
	if [ "$arg" = "$SLOW" ] && [ ! -e "$REACHED" ]; then
		touch "$REACHED"
		sleep 2
	fi
done
exec ${real} "$@"
`,
	{ mode: 0o755 },
);
const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
const run = (...args) => execFileSync(real, args, { encoding: "utf8", stdio: "pipe", env }).trim();
const git = (dir, ...args) => run("-C", dir, ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready, ms = 20000) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(50))
		try {
			if (ready()) return true;
		} catch {}
	return false;
}
const commit = (dir, file, text, subject) => {
	fs.writeFileSync(path.join(dir, file), text);
	git(dir, "add", file);
	git(dir, "commit", "-q", "-m", subject);
};

// origin with main and topic, and a clone on topic with three commits
let count = 0;
function repo({ clash = false } = {}) {
	const name = `shop${++count}`;
	const seed = path.join(home, `${name}-seed`);
	const dir = path.join(home, name, "shop");
	run("init", "-q", "--bare", path.join(home, name, "shop.git"));
	run("init", "-q", seed);
	commit(seed, "file.txt", "0\n", "first");
	git(seed, "remote", "add", "origin", path.join(home, name, "shop.git"));
	git(seed, "push", "-q", "origin", "main");
	run("clone", "-q", path.join(home, name, "shop.git"), dir);
	git(dir, "checkout", "-q", "-b", "topic");
	["a", "b", "c"].forEach((s, i) => commit(dir, clash ? "file.txt" : `${s}.txt`, `${i + 1}\n`, s));
	git(dir, "branch", "other", "main");
	git(dir, "push", "-q", "-u", "origin", "topic:topic");
	return { dir, seed };
}

// Runs the action, killing the window once git reaches the slow step, or a
// moment after the window ends
async function killed(action, dir, slow) {
	const reached = path.join(home, `reached-${action}`);
	const window = spawn(process.execPath, [path.join(__dirname, "killed-window.js"), action, dir, path.join(dir, "..", "storage")], {
		env: { ...env, PATH: `${bin}:${process.env.PATH}`, SLOW: slow, REACHED: reached },
		stdio: "pipe",
		// Its own group, killed whole, as everything a window holds goes with it
		detached: true,
	});
	let said = "";
	window.stderr.on("data", (d) => (said += d));
	window.stdout.resume();
	const was = await until(() => fs.existsSync(reached) || window.exitCode !== null);
	if (!was || window.exitCode !== null) console.log(`     the window ended first: ${window.exitCode} ${said}`);
	try {
		process.kill(-window.pid, "SIGKILL");
	} catch {}
	return fs.existsSync(reached);
}
const subjects = (dir, ref = "HEAD") => git(dir, "log", "--format=%s", ref).split("\n");
const inProgress = (dir) => ["rebase-merge", "sequencer", "REVERT_HEAD", "MERGE_HEAD"].filter((n) => fs.existsSync(path.join(dir, ".git", n)));
// The change over, and its last cleanup with it
const jobsOver = (dir) =>
	until(() => {
		const jobs = path.join(dir, "..", "storage", "jobs");
		return fs.readdirSync(jobs).every((id) => id === "lanes" || fs.existsSync(path.join(jobs, id, "result.json")));
	}, 15000);

(async () => {
	{
		const { dir } = repo();
		const was = await killed("revert", dir, "revert");
		await jobsOver(dir);
		check("a revert of three commits ends whole", [was, subjects(dir).slice(0, 3), inProgress(dir)], [true, ['Revert "a"', 'Revert "b"', 'Revert "c"'], []]);
	}
	{
		const { dir } = repo();
		git(dir, "push", "-q", "origin", ":topic");
		git(dir, "remote", "prune", "origin");
		const was = await killed("reword", dir, "rebase");
		await jobsOver(dir);
		check("a reword ends whole", [was, subjects(dir), inProgress(dir)], [true, ["c", "new words", "a", "first"], []]);
	}
	{
		const { dir } = repo({ clash: true });
		git(dir, "push", "-q", "origin", ":topic");
		git(dir, "remote", "prune", "origin");
		const head = git(dir, "rev-parse", "HEAD");
		const was = await killed("conflict", dir, "--abort");
		await jobsOver(dir);
		check("a reorder that conflicts is undone", [was, git(dir, "rev-parse", "HEAD") === head, git(dir, "branch", "--show-current"), inProgress(dir)], [true, true, "topic", []]);
	}
	{
		const { dir } = repo();
		const was = await killed("cherryPick", dir, "cherry-pick");
		await jobsOver(dir);
		check("a cherry-pick moves its branch and leaves no worktree", [was, subjects(dir, "other"), git(dir, "worktree", "list").split("\n").length], [true, ["c", "b", "first"], 1]);
	}
	{
		const { dir } = repo();
		git(dir, "checkout", "-q", "main");
		git(dir, "config", "--remove-section", "branch.topic");
		const was = await killed("branch", dir, "fetch");
		await until(() => fs.existsSync(path.join(dir, "..", "storage")));
		await jobsOver(dir);
		const tree = `${dir}.worktrees/topic`;
		const tracking = fs.existsSync(tree) ? git(tree, "rev-parse", "--abbrev-ref", "topic@{upstream}") : "no worktree";
		check("a pull request's worktree is made, with its tracking branch", [was, tracking], [true, "origin/topic"]);
	}
	{
		const { dir, seed } = repo();
		commit(seed, "fork.txt", "1\n", "from the fork");
		git(seed, "push", "-q", "origin", "HEAD:refs/pull/7/head");
		const was = await killed("fork", dir, "fetch");
		await jobsOver(dir);
		const branch = "pr-7-from-bob";
		const read = (...args) => {
			try {
				return git(dir, ...args);
			} catch {
				return "none";
			}
		};
		check(
			"a fork's pull request gets its branch, worktree and settings",
			[was, read("log", "-1", "--format=%s", branch), fs.existsSync(`${dir}.worktrees/${branch}/fork.txt`), read("config", `branch.${branch}.github-pr-owner-number`)],
			[true, "from the fork", true, "acme#shop#7"],
		);
	}
	{
		const { dir, seed } = repo();
		git(seed, "fetch", "-q", "origin");
		git(seed, "checkout", "-q", "topic");
		commit(seed, "more.txt", "1\n", "pushed since");
		git(seed, "push", "-q", "origin", "topic");
		const was = await killed("catchUp", dir, "fetch");
		await jobsOver(dir);
		check("a pull is fast-forwarded", [was, subjects(dir)[0]], [true, "pushed since"]);
	}
	{
		const { dir, seed } = repo({ clash: true });
		commit(seed, "file.txt", "9\n", "main moves on");
		git(seed, "push", "-q", "origin", "main");
		const was = await killed("resolve", dir, "fetch");
		await jobsOver(dir);
		check("Resolve in VS Code's merge is made", [was, inProgress(dir), git(dir, "diff", "--name-only", "--diff-filter=U")], [true, ["MERGE_HEAD"], "file.txt"]);
	}
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
