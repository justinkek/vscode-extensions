const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const shared = require("../shared/git");

const git = (dir, ...args) => shared.git(dir, args, { quiet: true });

function pullRequestLink(item) {
	const model = (item && item.pullRequestModel) || item || {};
	return model.html_url || (model.item && model.item.html_url);
}

async function pullRequestFile(item, mayBeGone) {
	const name = (item && item.changeModel && item.changeModel.fileName) || (item && item.kind === "file" && item.file.path) || (item && item.kind === "folder" && item.path);
	if (!name) return { error: "No pull request file was selected." };
	const pr = item.pullRequest || {};
	const head = pr.head && pr.head.ref;
	for (const folder of vscode.workspace.workspaceFolders || []) {
		if (folder.uri.scheme !== "file") continue;
		const root = await git(folder.uri.fsPath, "rev-parse", "--show-toplevel");
		if (!root) continue;
		const file = path.join(root, name);
		const branch = await git(root, "branch", "--show-current");
		if (head && branch && branch !== head)
			return { error: `${name} is on pull request #${pr.number}'s branch ${head}, which isn't checked out in this window.` };
		if (!mayBeGone && !fs.existsSync(file))
			return { error: `${name} isn't in this worktree, as the pull request deletes it.` };
		return { file, root };
	}
	return { error: `${name} isn't in any folder open in this window.` };
}

async function revealPullRequestFile(item, command) {
	const { file, error } = await pullRequestFile(item);
	if (error) return vscode.window.showErrorMessage(error);
	await vscode.commands.executeCommand(command, vscode.Uri.file(file));
}

async function copyPullRequestFilePath(item, relative) {
	const { file, root, error } = await pullRequestFile(item, true);
	if (error) return vscode.window.showErrorMessage(error);
	const copied = relative ? path.relative(root, file) : file;
	await vscode.env.clipboard.writeText(copied);
	vscode.window.setStatusBarMessage("Copied " + copied, 3000);
}

async function copyPullRequestFile(item) {
	const { file, error } = item && item.scheme === "file" ? { file: item.fsPath } : await pullRequestFile(item);
	if (error) return vscode.window.showErrorMessage(error);
	if (process.platform !== "darwin") return vscode.window.showErrorMessage("Copy File copies a file as Finder does, which only works on macOS. Copy Path copies where it is.");
	const script = ["-e", "on run argv", "-e", "set the clipboard to (POSIX file (item 1 of argv))", "-e", "end run"];
	const failed = await new Promise((resolve) => require("child_process").execFile("osascript", [...script, file], (err) => resolve(err)));
	if (failed) return vscode.window.showErrorMessage(`Couldn't copy ${path.basename(file)}: ${failed.message}`);
	vscode.window.setStatusBarMessage("Copied " + path.basename(file), 3000);
}

async function copyFileName(target) {
	const editor = vscode.window.activeTextEditor;
	const uri = target && typeof target.path === "string" ? target : editor && editor.document.uri;
	const fromRow = target && ((target.changeModel && target.changeModel.fileName) || (target.kind === "file" && target.file.path));
	const name = path.posix.basename(fromRow || (uri && uri.path) || "");
	if (!name) return vscode.window.showErrorMessage("No file was selected.");
	await vscode.env.clipboard.writeText(name);
	vscode.window.setStatusBarMessage("Copied " + name, 3000);
}

function fileCommands() {
	return [
		vscode.commands.registerCommand("pullRequests.copyPullRequestLink", async (item) => {
			const url = pullRequestLink(item);
			if (!url) return vscode.window.showErrorMessage("No pull request was selected.");
			await vscode.env.clipboard.writeText(url);
			vscode.window.setStatusBarMessage("Copied " + url, 3000);
		}),
		vscode.commands.registerCommand("pullRequests.revealFileInOS", (item) => revealPullRequestFile(item, "revealFileInOS")),
		vscode.commands.registerCommand("pullRequests.revealFileInExplorer", (item) => revealPullRequestFile(item, "revealInExplorer")),
		vscode.commands.registerCommand("pullRequests.copyFile", (item) => copyPullRequestFile(item)),
		vscode.commands.registerCommand("pullRequests.copyFilePath", (item) => copyPullRequestFilePath(item, false)),
		vscode.commands.registerCommand("pullRequests.copyFileRelativePath", (item) => copyPullRequestFilePath(item, true)),
		vscode.commands.registerCommand("pullRequests.copyFileName", (target) => copyFileName(target)),
	];
}

module.exports = { fileCommands };
