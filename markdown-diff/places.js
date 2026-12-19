// Where a page's file sits in its pull request
const path = require("path");
const vscode = require("vscode");
const { GIT_SCHEME, pullRequestOf } = require("../shared/review/comments");
const { forkOf } = require("../shared/review/fork");
const { exec } = require("../shared/gh");
const { limitedUntil } = require("../shared/github-limit");

// The folder a diff's file sits in on disk, for its images and relative links:
// the file's own, or for a pull request's diff, the same path in the open
// folder. Undefined when there's none.
function folderOf(original, modified) {
	if (modified.scheme === "file") return vscode.Uri.file(path.dirname(modified.fsPath));
	const pr = pullRequestOf(original, modified);
	const root = (pr && pr.root) || ((vscode.workspace.workspaceFolders || [])[0] || {}).uri?.fsPath;
	if (pr && pr.path && root) return vscode.Uri.file(path.join(root, path.dirname(pr.path)));
	return undefined;
}

// A Markdown file's path in its repository, for its pull request's comments:
// { path, root, file: true }, and for a pull request's file at an old commit
// (from an outdated comment) that commit as outdated. Undefined outside a
// repository, and for any other pull request file not on disk, whose lines
// needn't match the comments'.
async function repositoryPath(uri) {
	if (uri.scheme === "review" || uri.scheme === GIT_SCHEME) {
		const pr = pullRequestOf(uri, uri);
		return pr && pr.outdated ? { ...pr, file: true } : undefined;
	}
	if (uri.scheme !== "file") return undefined;
	try {
		const root = (await exec("git", ["rev-parse", "--show-toplevel"], path.dirname(uri.fsPath))).trim();
		return { path: path.relative(root, uri.fsPath), root, file: true };
	} catch {
		return undefined;
	}
}

// own: the pull requests' and reviews' owner (shared/review/reviews.js)
function placesOf(own) {
	if (!own) return { pullRequestContext: async () => undefined, knownContext: async () => undefined };
	// A pull request's comments on a page: where to run gh, the pull request's
	// number and repository, and the file's path in it, from the diff's
	// addresses unless given. On a file's page (file), only when the branch's
	// pull request changes the file, and new comments only when it adds it.
	// Undefined when there's no pull request, or gh can't tell; GitHub's error
	// when its hourly limit is used up, so the page can say why.
	async function pullRequestContext(original, modified, given) {
		const where = await pullRequestPlace(original, modified, given);
		if (!where) return undefined;
		const { pr, folder } = where;
		let info;
		try {
			info = await own.pullRequestInfo(folder, pr.number);
		} catch (err) {
			if (limitedUntil()) throw err;
			return undefined;
		}
		return withCanAdd(pr, folder, info);
	}
	// The context from the pull request's details, a file's page taking new
	// comments when the pull request adds the file
	async function withCanAdd(pr, folder, info) {
		const context = contextOf(pr, folder, info);
		if (!context || !pr.file || pr.outdated) return context;
		return { ...context, canAdd: await addsFile(folder, info, pr.path) };
	}
	// Added: not there where the branch left the base. Unknown, as with no base
	// commit to compare with, it takes no new comments but still shows the ones
	// made
	function addsFile(folder, info, file) {
		return forkOf(folder, info).then(
			(fork) =>
				exec("git", ["cat-file", "-e", `${fork}:${file}`], folder).then(
					() => false,
					() => true,
				),
			() => false,
		);
	}
	// The file's path in the pull request and the folder gh runs in
	async function pullRequestPlace(original, modified, given) {
		const pr = (await given) || pullRequestOf(original, modified);
		if (!pr || !pr.path) return undefined;
		const folder =
			pr.root ||
			(vscode.workspace.getWorkspaceFolder(modified) || (vscode.workspace.workspaceFolders || [])[0] || {}).uri?.fsPath;
		return folder ? { pr, folder } : undefined;
	}
	// The context from the pull request's details, new comments not yet allowed
	// on a file's page; undefined when the pull request doesn't change the file
	function contextOf(pr, folder, info) {
		// A file at an old commit had threads left on it, so it was in the pull
		// request then, even if a later push took it out
		if (pr.file && !pr.outdated && !info.files.includes(pr.path)) return undefined;
		const context = { folder, number: info.number, path: pr.path, root: pr.root, owner: info.owner, repo: info.repo };
		if (!pr.file) return { ...context, canAdd: true };
		// An old commit takes no new comments, only replies to its own
		if (pr.outdated) return { ...context, canAdd: false, file: true, outdated: pr.outdated };
		return { ...context, canAdd: false, file: true };
	}
	// The context as far as it's known without asking GitHub, for drawing a
	// page's comments before GitHub answers; adds: a file's page asks git
	// whether the pull request adds the file, for new comments when GitHub can't
	// answer
	async function knownContext(original, modified, given, adds) {
		try {
			const where = await pullRequestPlace(original, modified, given);
			const info = where && (await own.knownInfo(where.folder, where.pr.number));
			return info && (adds ? await withCanAdd(where.pr, where.folder, info) : contextOf(where.pr, where.folder, info));
		} catch {
			return undefined;
		}
	}
	return { pullRequestContext, knownContext };
}

module.exports = { folderOf, repositoryPath, placesOf };
