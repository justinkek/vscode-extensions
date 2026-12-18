const { execFile } = require("child_process");
const os = require("os");
const path = require("path");
const vscode = require("vscode");
const { readClipboard, pastedPaths, progressIn, pasteRoot } = require("../shared/finder-paste");

function pasteFolder() {
	const value = String(vscode.workspace.getConfiguration("terminalImagePaste").get("pasteFolder", "") || "").trim();
	if (!value) return pasteRoot();
	return value === "~" || value.startsWith("~/") ? path.join(os.homedir(), value.slice(1)) : path.resolve(value);
}

const platform = () => process.platform;

function activate(context) {
	context.subscriptions.push(
		vscode.commands.registerCommand("terminalImagePaste.paste", async () => {
			const terminal = vscode.window.activeTerminal;
			if (terminal && platform() === "darwin") {
				const clipboard = await readClipboard(execFile);
				// Files copied in Finder type the paths of copies a sandboxed
				// agent may read, not the icon Finder puts beside them
				if (clipboard.files.length) {
					try {
						terminal.sendText(await pastedPaths(clipboard.files, { root: pasteFolder(), withProgress: progressIn(vscode) }), false);
					} catch (err) {
						if (!err.cancelled) vscode.window.showErrorMessage(`Couldn't paste the copied files: ${err.message}`);
					}
					return;
				}
				// VS Code's own paste only sends clipboard text, so an image-only
				// clipboard arrives as an empty paste. Send Ctrl+V instead and let
				// the program read the image from the clipboard itself.
				if (clipboard.image && !(await vscode.env.clipboard.readText())) {
					terminal.sendText("\u0016", false);
					return;
				}
			}
			await vscode.commands.executeCommand("workbench.action.terminal.paste");
		}),
	);
}

module.exports = { activate };
