// Resolve in VS Code: the base branch merged into the pull request's branch
// in this window's worktree, and each file left in conflict opened in VS
// Code's merge editor. Nothing is committed past the merge or pushed; you
// finish the merge and push it yourself. Answers as the overview's actions
// do: undefined once done, null when you said no, or what went wrong.
const vscode = require("vscode");
const { ask } = require("../shared/confirm");
const { Jobs } = require("../shared/background-jobs");
const { run: git, lines, conflicted } = require("./merge-job");

// Each file in VS Code's merge editor, or as text when it can't open one
async function openAll(dir, files) {
	for (const file of files) {
		const uri = vscode.Uri.file(`${dir}/${file}`);
		try {
			await vscode.commands.executeCommand("git.openMergeEditor", uri);
		} catch {
			await vscode.commands.executeCommand("vscode.open", uri);
		}
	}
}

function done(files, base) {
	const count = `${files.length} file${files.length === 1 ? "" : "s"}`;
	vscode.window.showInformationMessage(`Merged origin/${base} with conflicts in ${count}. Resolve each in the merge editor, then commit the merge and push it.`);
}

async function resolveConflicts({ jobs = new Jobs(""), dir, here, number, base, head }) {
	if (!dir) return "open a folder first";
	if (!here) return `#${number} isn't this window's branch: open it in its worktree, then Resolve in VS Code there`;
	// A merge already under way: its conflicts opened again
	if (!(await git(dir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).err) {
		const files = await conflicted(dir);
		if (!files.length) return "a merge is under way here with nothing left in conflict: commit it, then push";
		await openAll(dir, files);
		done(files, base);
		return undefined;
	}
	const changes = lines((await git(dir, ["status", "--porcelain", "--untracked-files=no"])).out);
	if (changes.length) return `${changes.length} file${changes.length === 1 ? " has" : "s have"} changes that aren't committed: commit or stash them, then Resolve in VS Code again`;
	if (!(await ask(vscode, `Merge origin/${base} into ${head} here?`, "Merge", "Files in conflict open in the merge editor. Nothing is pushed: commit the merge and push it when you're done."))) return null;
	let merged;
	try {
		merged = await jobs.run({ module: require.resolve("./merge-job"), job: "mergeBase", params: { dir, base }, label: `Merging origin/${base} into ${head}`, lane: `worktree:${dir}`, repo: dir });
	} catch (err) {
		return err.message;
	}
	if (merged.problem) return merged.problem;
	const { files } = merged;
	if (!files.length) {
		vscode.window.showInformationMessage(`Merged origin/${base} into ${head} with no conflicts. Push it when you're ready.`);
		return undefined;
	}
	await openAll(dir, files);
	done(files, base);
	return undefined;
}

module.exports = { resolveConflicts };
