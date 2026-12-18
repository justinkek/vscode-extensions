// Checks Resolve in VS Code against real git repositories in a temporary
// folder: a bare "origin", and a clone on the pull request's branch
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "resolve-conflicts."));
const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (dir, file, text) => fs.writeFileSync(path.join(dir, file), text);

// origin with main, and a clone on feature/cart whose total.txt and main's
// differ on the same line when `clash`
function repos(name, { clash = true } = {}) {
	const origin = path.join(root, `${name}-origin.git`);
	const seed = path.join(root, `${name}-seed`);
	const work = path.join(root, `${name}-work`);
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	execFileSync("git", ["init", "-q", "-b", "main", seed]);
	write(seed, "total.txt", "total = 1\n");
	write(seed, "notes.txt", "notes\n");
	git(seed, "add", ".");
	git(seed, "commit", "-q", "-m", "start");
	git(seed, "remote", "add", "origin", origin);
	git(seed, "push", "-q", "origin", "main");
	execFileSync("git", ["-c", "core.hooksPath=/dev/null", "clone", "-q", origin, work]);
	git(work, "checkout", "-q", "-b", "feature/cart");
	write(work, "total.txt", "total = 2\n");
	git(work, "commit", "-q", "-am", "feature");
	git(work, "push", "-q", "origin", "feature/cart");
	if (clash) write(seed, "total.txt", "total = 3\n");
	else write(seed, "notes.txt", "more notes\n");
	git(seed, "commit", "-q", "-am", "main moves on");
	git(seed, "push", "-q", "origin", "main");
	return { origin, work };
}

function start() {
	const fake = fakeVscode();
	load(path.join(__dirname, ".."), fake.vscode);
	delete require.cache[require.resolve("../resolve-conflicts")];
	const { resolveConflicts } = require("../resolve-conflicts");
	return { fake, resolveConflicts };
}
const pr = (dir, here = true) => ({ dir, here, number: 7, base: "main", head: "feature/cart" });
const merging = (dir) => fs.existsSync(path.join(dir, ".git", "MERGE_HEAD"));

(async () => {
	{
		const { work } = repos("elsewhere");
		const { fake, resolveConflicts } = start();
		check(
			"on another branch's window, it says to open the pull request's worktree and merges nothing",
			[await resolveConflicts(pr(work, false)), merging(work), fake.messages.length],
			["#7 isn't this window's branch: open it in its worktree, then Resolve in VS Code there", false, 0],
		);
	}
	{
		const { work } = repos("dirty");
		write(work, "total.txt", "total = 9\n");
		const { fake, resolveConflicts } = start();
		check(
			"with changes that aren't committed, it asks for them to be committed or stashed first, and merges nothing",
			[await resolveConflicts(pr(work)), merging(work), fake.messages.length],
			["1 file has changes that aren't committed: commit or stash them, then Resolve in VS Code again", false, 0],
		);
	}
	{
		const { work } = repos("declined");
		const { fake, resolveConflicts } = start();
		fake.answers.push(undefined);
		check("it asks first, and saying no merges nothing", [await resolveConflicts(pr(work)), merging(work), fake.messages[0].text], [null, false, "Merge origin/main into feature/cart here?"]);
	}
	{
		const { origin, work } = repos("clash");
		const pushed = git(origin, "rev-parse", "feature/cart");
		const { fake, resolveConflicts } = start();
		fake.answers.push("Merge");
		const answer = await resolveConflicts(pr(work));
		const opened = fake.executed.filter((c) => Array.isArray(c) && c[0] === "git.openMergeEditor").map((c) => c[1].fsPath);
		check(
			"saying yes fetches and merges origin's main, and each file in conflict opens in the merge editor",
			[answer, merging(work), opened],
			[undefined, true, [path.join(work, "total.txt")]],
		);
		check(
			"it says what's left: resolve, commit and push",
			fake.messages.at(-1).text,
			"Merged origin/main with conflicts in 1 file. Resolve each in the merge editor, then commit the merge and push it.",
		);
		check("nothing is pushed", git(origin, "rev-parse", "feature/cart"), pushed);
		fake.executed.length = 0;
		const again = await resolveConflicts(pr(work));
		check(
			"pressed again while the merge is under way, its conflicts open again without asking",
			[again, fake.executed.filter((c) => Array.isArray(c) && c[0] === "git.openMergeEditor").length, fake.messages.filter((m) => m.level === "warning").length],
			[undefined, 1, 1],
		);
	}
	{
		const { work } = repos("clean", { clash: false });
		const { fake, resolveConflicts } = start();
		fake.answers.push("Merge");
		check(
			"when GitHub's conflict is already gone here, it merges and says to push",
			[await resolveConflicts(pr(work)), fake.messages.at(-1).text, fake.executed.filter((c) => Array.isArray(c) && c[0] === "git.openMergeEditor").length],
			[undefined, "Merged origin/main into feature/cart with no conflicts. Push it when you're ready.", 0],
		);
	}
	{
		start();
		const { actionsHtml } = require("../overview");
		const open = { number: 7, state: "OPEN", base: "main", head: "feature/cart", methods: ["MERGE"], canUpdateBranch: true };
		const acts = (o) => [...actionsHtml(o, {}).matchAll(/data-act="(\w+)"/g)].map((m) => m[1]).filter((a) => a === "resolveConflicts" || a === "updateBranch");
		check(
			"the merge box offers Resolve in VS Code in place of Update branch only when the branch has conflicts",
			[acts({ ...open, conflict: true }), acts({ ...open, conflict: false })],
			[["resolveConflicts"], ["updateBranch"]],
		);
	}
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
