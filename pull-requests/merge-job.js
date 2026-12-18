// The base branch fetched and merged into a worktree, as a background job:
// { files }, those left in conflict, or { problem }.
const fs = require("fs");
const path = require("path");
const { git, listedPath } = require("../shared/git");

const run = (dir, args) =>
	git(dir, args, { trim: false }).then(
		(out) => ({ err: "", out }),
		(err) => ({ err: err.message, out: "" }),
	);
const lines = (text) => text.split("\n").filter(Boolean);
// The files git has left in conflict
const conflicted = async (dir) => lines((await run(dir, ["diff", "--name-only", "--diff-filter=U"])).out).map(listedPath);

// A commit as git shortens it
const short = (sha) => String(sha || "").slice(0, 7);
const head = async (dir) => (await run(dir, ["rev-parse", "--verify", "--quiet", "HEAD"])).out.trim();

async function mergeBase({ dir, base }, { keep } = { keep: () => {} }) {
	keep({ before: await head(dir) });
	const fetched = await run(dir, ["fetch", "origin", base]);
	if (fetched.err) return { problem: `couldn't fetch ${base}: ${fetched.err}` };
	const merged = await run(dir, ["merge", "--no-edit", `origin/${base}`]);
	if (!merged.err) return { files: [] };
	const files = await conflicted(dir);
	return files.length ? { files } : { problem: `git didn't merge ${base}: ${merged.err}` };
}
mergeBase.unseen = ({ files, problem }, { base }) => {
	if (problem) return `Resolve in VS Code: ${problem}`;
	return files.length ? `Merged origin/${base} with conflicts in ${files.length} file${files.length === 1 ? "" : "s"}. Press Resolve in VS Code to open them.` : undefined;
};
// How many files are named before the rest are counted
const NAMED = 5;
// Files as a list: "a, b and c", or the first NAMED and how many more
const fileList = (files) => {
	const shown = files.slice(0, NAMED);
	const more = files.length - shown.length;
	if (more) return `${shown.join(", ")} and ${more} more`;
	return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : shown[0];
};
// A merge left in progress may hold your own work by now, so it's only named,
// with the files it left staged, as when it was stopped in a pre-merge-commit
// hook. One that had finished says where the branch is now
mergeBase.recover = async ({ dir, base }, { before } = {}) => {
	const place = path.resolve(dir, (await run(dir, ["rev-parse", "--git-path", "MERGE_HEAD"])).out.trim());
	if (fs.existsSync(place)) {
		const staged = lines((await run(dir, ["diff", "--cached", "--name-only"])).out).map(listedPath);
		const holding = staged.length ? ` It left ${fileList(staged)} staged.` : "";
		return `A merge is left in progress.${holding} Press Resolve in VS Code to go on, or run git merge --abort to undo it.`;
	}
	const now = before && (await head(dir));
	return now && now !== before ? { done: `origin/${base} was merged: the branch is now at ${short(now)}, and was at ${short(before)}.` } : "";
};

module.exports = { run, lines, conflicted, mergeBase };
