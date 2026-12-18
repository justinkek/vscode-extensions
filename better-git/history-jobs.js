// The changes Better Git makes to history, as background jobs: each runs to
// its end, its abort and cleanup included, whatever becomes of the window.
const fs = require("fs");
const os = require("os");
const path = require("path");
const shared = require("../shared/git");

const git = (cwd, args, env) => shared.git(cwd, args, { env });
const gitOr = (cwd, args, fallback) => git(cwd, args).catch(() => fallback);
const gitPath = async (root, name) => path.resolve(root, await git(root, ["rev-parse", "--git-path", name]));
const alone = { keep: () => {} };
// The file that marks a rebase as ours, in git's own folder for it
const MARK = "better-git";
// A commit as git shortens it
const short = (sha) => String(sha || "").slice(0, 7);
// The commit HEAD is on, or "" with none
const head = (root) => gitOr(root, ["rev-parse", "--verify", "--quiet", "HEAD"], "");

// The rebase todo for commits listed oldest first as { sha, action, message },
// where action is pick or fixup and message, when set, rewrites the commit
// the lines before it made
function todoText(steps, messageFile) {
	const lines = [];
	steps.forEach((step, i) => {
		lines.push(`${step.action} ${step.sha}`);
		if (step.message !== undefined) lines.push(`exec git commit --amend --quiet --allow-empty --file=${quote(messageFile(i))}`);
	});
	return lines.join("\n") + "\n";
}
const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

// Rewrites the branch from `from` with these steps through a rebase that asks
// nothing: the todo is copied in place of the one git writes. On a conflict
// the rebase is aborted and the conflicted files are given in the error
async function rebase({ root, from, steps }, { keep } = alone) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "better-git."));
	keep({ dir, before: await head(root) });
	try {
		const messageFile = (i) => path.join(dir, `message-${i}`);
		steps.forEach((step, i) => step.message !== undefined && fs.writeFileSync(messageFile(i), step.message));
		const todo = path.join(dir, "todo");
		fs.writeFileSync(todo, todoText(steps, messageFile));
		const env = { GIT_SEQUENCE_EDITOR: `put() { cp ${quote(todo)} "$1" && touch "$(dirname "$1")/${MARK}"; }; put`, GIT_EDITOR: "true" };
		try {
			await git(
				root,
				["-c", "rebase.autoSquash=false", "-c", "rebase.autoStash=false", "-c", "rebase.updateRefs=false", "rebase", "-i", "--quiet", from],
				env,
			);
		} catch (err) {
			throw await abortConflict(root, ["rebase", "--abort"], err);
		}
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}
// A rebase of ours left in progress is undone; one of yours is not touched.
// One that had finished says where the branch is now
rebase.recover = async ({ root }, { dir, before }) => {
	const ours = fs.existsSync(path.join(await gitPath(root, "rebase-merge"), MARK));
	if (ours) await git(root, ["rebase", "--abort"]);
	if (dir) fs.rmSync(dir, { recursive: true, force: true });
	if (ours) return "It was undone. Nothing was changed.";
	const now = before && !fs.existsSync(await gitPath(root, "rebase-merge")) && (await head(root));
	return now && now !== before ? { done: `The branch was rewritten: it is now at ${short(now)}, and was at ${short(before)}.` } : "";
};

// The files git left conflicted, then the operation aborted; err carries them
async function abortConflict(cwd, abort, err) {
	const conflicted = (await gitOr(cwd, ["diff", "--name-only", "--diff-filter=U"], "")).split("\n").filter(Boolean).map(shared.listedPath);
	await gitOr(cwd, abort, "");
	const e = new Error(err.message);
	e.conflicted = conflicted;
	return e;
}

// Cherry-picks the commits, oldest first, onto a branch without checking it
// out: in a worktree of its own made for the purpose, its hooks off, then the
// branch moved to the result. Gives the branch's commit before and after
async function cherryPick({ root, branch, shas }, { keep } = alone) {
	const old = await git(root, ["rev-parse", "--verify", `refs/heads/${branch}`]);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "better-git-pick."));
	const tree = path.join(dir, "tree");
	keep({ dir, tree, old });
	try {
		await git(root, ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--quiet", "--detach", tree, old]);
		try {
			await git(tree, ["-c", "core.hooksPath=/dev/null", "cherry-pick", ...shas], { GIT_EDITOR: "true" });
		} catch (err) {
			throw await abortConflict(tree, ["cherry-pick", "--abort"], err);
		}
		const now = await git(tree, ["rev-parse", "HEAD"]);
		await git(root, ["update-ref", `refs/heads/${branch}`, now, old]);
		return { old, now };
	} finally {
		await gitOr(root, ["worktree", "remove", "--force", tree], "");
		fs.rmSync(dir, { recursive: true, force: true });
	}
}
// A branch moved before the job was stopped says where it is now
cherryPick.recover = async ({ root, branch, shas }, { dir, tree, old }) => {
	if (!dir) return "";
	await gitOr(root, ["worktree", "remove", "--force", "--force", tree], "");
	fs.rmSync(dir, { recursive: true, force: true });
	const now = old && (await gitOr(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], ""));
	if (!now || now === old) return "";
	const picked = shas.length === 1 ? "The commit was" : `The ${shas.length} commits were`;
	return { done: `${picked} put on ${branch}: it is now at ${short(now)}, and was at ${short(old)}.` };
};

// Reverts the commits, newest first, each as a new commit on this branch
async function revert({ root, shas }, { keep } = alone) {
	keep({ before: await head(root) });
	try {
		await git(root, ["revert", "--no-edit", ...shas], { GIT_EDITOR: "true" });
	} catch (err) {
		throw await abortConflict(root, ["revert", "--abort"], err);
	}
}
// git marks no revert as ours, so one left in progress is named, not undone.
// One that had finished says where the branch is now
revert.recover = async ({ root, shas }, { before }) => {
	for (const name of ["REVERT_HEAD", "sequencer"])
		if (fs.existsSync(await gitPath(root, name))) return "A revert is left in progress. Run git revert --abort to undo it.";
	const now = before && (await head(root));
	if (!now || now === before) return "";
	const reverted = shas.length === 1 ? "The commit was" : `The ${shas.length} commits were`;
	return { done: `${reverted} reverted: the branch is now at ${short(now)}, and was at ${short(before)}.` };
};

module.exports = { todoText, rebase, cherryPick, revert };
