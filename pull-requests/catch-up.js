// A pull request's branch brought up to date with its remote: fetched, then
// fast-forwarded when it has no commits of its own and no uncommitted change
// to a file the pull changes. Otherwise it is left as it is, and the answer
// says how many of the remote's commits it lacks.
const { git, gitOk, wouldReplace } = require("../shared/git");

// The remote branch `branch` follows: its upstream, else origin's branch of
// the same name; tracked says whether an upstream is set
async function remoteOf(dir, branch) {
	const configured = await git(dir, ["config", `branch.${branch}.remote`], { quiet: true });
	const remote = configured || "origin";
	const merge = ((await git(dir, ["config", `branch.${branch}.merge`], { quiet: true })) || `refs/heads/${branch}`).replace(/^refs\/heads\//, "");
	return { remote, merge, ref: `refs/remotes/${remote}/${merge}`, tracked: !!configured };
}

// git's -z output as a list of paths
const paths = (out) => String(out || "").split("\0").filter(Boolean);

// The uncommitted changes, tracked, untracked or ignored, to files the pull
// from HEAD to ref changes
async function inTheWay(dir, ref) {
	const pulled = new Set(paths(await git(dir, ["diff", "--name-only", "--no-renames", "-z", "HEAD", ref], { quiet: true })));
	const edited = paths(await git(dir, ["diff", "--name-only", "--no-renames", "-z", "HEAD"], { quiet: true }));
	return [...new Set([...edited.filter((file) => pulled.has(file)), ...(await wouldReplace(dir, "HEAD", ref))])];
}

// { state, behind, files, message }: state is "pulled", "current", "none"
// (no upstream, and origin has no branch of its name), "changes"
// (uncommitted changes to `files`, which the pull changes), "diverged" (has
// commits of its own), "behind" (pull false) or "failed"
async function catchUp(dir, branch, { pull = true } = {}) {
	const { remote, merge, ref, tracked } = await remoteOf(dir, branch);
	if (remote === ".") return { state: "current", behind: 0 };
	try {
		await git(dir, ["fetch", "--quiet", remote, `+refs/heads/${merge}:${ref}`]);
	} catch (err) {
		if (!tracked) return { state: "none", behind: 0 };
		return { state: "failed", behind: 0, message: err.message };
	}
	const behind = Number(await git(dir, ["rev-list", "--count", `HEAD..${ref}`], { quiet: true })) || 0;
	if (!behind) return { state: "current", behind: 0 };
	const files = await inTheWay(dir, ref);
	if (files.length) return { state: "changes", behind, files };
	if (!(await gitOk(dir, ["merge-base", "--is-ancestor", "HEAD", ref]))) return { state: "diverged", behind };
	if (!pull) return { state: "behind", behind };
	try {
		await git(dir, ["merge", "--ff-only", "--quiet", ref]);
	} catch (err) {
		return { state: "failed", behind, message: err.message };
	}
	return { state: "pulled", behind };
}

// The same, as a background job
const catchUpJob = async ({ dir, branch, pull }, { keep } = { keep: () => {} }) => {
	keep({ before: await git(dir, ["rev-parse", "--verify", "--quiet", "HEAD"], { quiet: true }) });
	return catchUp(dir, branch, { pull });
};
catchUpJob.unseen = (result) => (result.state === "failed" ? `Couldn't pull: ${result.message}` : undefined);
// A pull only moves the branch forward, so one that had moved it had finished
catchUpJob.recover = async ({ dir, branch }, { before }) => {
	const now = before && (await git(dir, ["rev-parse", "--verify", "--quiet", "HEAD"], { quiet: true }));
	return now && now !== before ? { done: `${branch} was pulled: it is now at ${now.slice(0, 7)}, and was at ${before.slice(0, 7)}.` } : "";
};

const commits = (n) => `${n} commit${n === 1 ? "" : "s"}`;

// Up to three file names, then how many more
function named(files = []) {
	const names = files.slice(0, 3).map((file) => file.split("/").at(-1));
	const more = files.length - names.length;
	return more ? `${names.join(", ")} and ${more} more` : names.join(", ");
}

// What Pull and Refresh say when they couldn't pull
function refusal({ state, behind, files, message }) {
	if (state === "changes") return `Not pulled: this worktree has uncommitted changes to files the pull changes (${named(files)}). Commit or stash them, then Pull for the ${commits(behind)} it's behind.`;
	if (state === "diverged") return `Not pulled: this branch has commits the pull request doesn't, and is ${commits(behind)} behind it. Rebase or merge by hand.`;
	if (state === "failed") return `Couldn't pull: ${message}`;
	return undefined;
}

module.exports = { catchUp, catchUpJob, refusal, commits, named };
