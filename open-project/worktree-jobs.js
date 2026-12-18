// A pull request's worktree, made or brought up to date, as background jobs.
const path = require("path");
const { git, gitOk, worktrees, wouldReplace } = require("../shared/git");

const quiet = (dir, ...args) => git(dir, args, { quiet: true });
const alone = { keep: () => {} };
const dirOf = async (main, branch) => ((await worktrees(main)).find((w) => w.branch === branch) || {}).dir;

// `keep` names the folder being made, as a killed `worktree add` leaves it
async function add(main, dir, args, { keep }) {
	keep({ dir });
	await git(main, ["worktree", "add", ...args]);
	keep({ dir: undefined });
}
// git marks a worktree it hasn't finished making; only that one is removed
async function recover({ main }, { dir }) {
	if (!dir) return "";
	const block = (await quiet(main, "worktree", "list", "--porcelain")).split("\n\n").find((b) => b.startsWith(`worktree ${dir}\n`));
	if (!block || !/^locked initializing$/m.test(block)) return "";
	await git(main, ["worktree", "remove", "--force", "--force", dir]);
	return `Its unfinished folder, ${path.basename(dir)}, was removed.`;
}

// A branch's worktree, made with `make`, and its tracking branch
async function openBranch({ main, dir, branch, make }, job = alone) {
	if (make && !(await dirOf(main, branch))) {
		await gitOk(main, ["fetch", "origin", branch]);
		await add(main, dir, [dir, branch], job);
	}
	if (await quiet(dir, "rev-parse", "--abbrev-ref", `${branch}@{upstream}`)) return;
	await gitOk(main, ["fetch", "origin", branch]);
	await gitOk(dir, ["branch", `--set-upstream-to=origin/${branch}`, branch]);
}

// A fork's branch: its worktree, and why it is left on its old commits, if it is
async function openFork({ main, branch, owner, repo, number }, job = alone) {
	let dir = await dirOf(main, branch);
	const where = dir || main;
	const fetched = await gitOk(where, ["fetch", "--quiet", "--no-tags", "origin", `pull/${number}/head`]);
	const head = fetched ? await quiet(where, "rev-parse", "--verify", "--quiet", "FETCH_HEAD^{commit}") : "";
	const tip = await quiet(main, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
	const last = await quiet(main, "config", `branch.${branch}.github-pr-head`);
	let left = "";
	if (head && tip !== head) {
		const forward = !tip || (await gitOk(main, ["merge-base", "--is-ancestor", tip, head]));
		if (!forward && tip !== last) left = "the fork rewrote its history and the branch has commits of your own";
		else if (!tip) await gitOk(main, ["branch", branch, head]);
		else if (dir && (await wouldReplace(dir, "HEAD", head)).length) left = "its worktree has files in the way";
		else if (dir ? !(await gitOk(dir, [forward ? "merge" : "reset", forward ? "--ff-only" : "--keep", "--quiet", head])) : !(await gitOk(main, ["update-ref", `refs/heads/${branch}`, head, tip])))
			left = "its worktree has changes in the way";
	}
	if (head && !left) await gitOk(main, ["config", `branch.${branch}.github-pr-head`, head]);
	if (!dir) {
		dir = path.join(`${main}.worktrees`, branch);
		await add(main, dir, [dir, branch], job);
	}
	await gitOk(main, ["config", `branch.${branch}.github-pr-owner-number`, `${owner}#${repo}#${number}`]);
	return { dir, left };
}
const leftText = ({ branch, number, left }) => `${branch} is left on its old commits, not #${number}'s last one: ${left}.`;
openFork.unseen = ({ left }, params) => (left ? leftText({ ...params, left }) : undefined);

// A merged pull request's worktree, on no branch
async function openMerged({ main, dir, number, ref }, job = alone) {
	if ((await worktrees(main)).some((w) => w.dir === dir)) return;
	if (!(await quiet(main, "rev-parse", "--verify", "--quiet", ref))) await gitOk(main, ["fetch", "--quiet", "--no-tags", "origin", `+pull/${number}/head:${ref}`]);
	await add(main, dir, ["--detach", dir, ref], job);
}

for (const job of [openBranch, openFork, openMerged]) job.recover = recover;

module.exports = { openBranch, openFork, openMerged, leftText };
