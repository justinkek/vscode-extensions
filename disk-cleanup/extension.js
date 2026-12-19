require("../shared/tool-path").addToolDirs();
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vscode = require("vscode");
const { diskItem, pruneMessage } = require("./disk-item");
const { tilde, setting, pathSetting, isShipped } = require("./settings");

const INSTALLED = 1;
const DEVELOPMENT = 2;
const PRUNE_AFTER_MS = 60 * 1000;
const BUFFER = 16 * 1024 * 1024;

const launch = (file, args) => (isShipped(file) ? ["bash", [file, ...args]] : [file, args]);

let mayPrune = false;
let pruned = Promise.resolve();
function pruneStorage(...args) {
	if (!mayPrune) return Promise.resolve({ skipped: true });
	const script = pathSetting(vscode, "storagePruneScript");
	if (!script) return Promise.resolve({ unset: true });
	pruned = pruned.then(
		() =>
			new Promise((resolve) =>
				execFile(...launch(script, ["--apply", ...args]), { maxBuffer: BUFFER }, (err, out, stderr) => {
					if (err && err.code === "ENOENT") return resolve({ missing: script });
					if (err) console.error("vscode-storage-prune failed:", stderr || err.message);
					resolve({ err, out: out || "", stderr: stderr || "" });
				}),
			),
	);
	return pruned;
}
async function pruneStorageAsked(disk) {
	const result = await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: "Pruning VS Code's storage…" },
		() => pruneStorage(),
	);
	if (result.skipped)
		return vscode.window.showInformationMessage(
			"Prune VS Code Storage only runs in the installed extension, so a window under development or test leaves your storage alone.",
		);
	if (result.unset)
		return vscode.window.showInformationMessage(
			"Prune VS Code Storage is off. Set diskCleanup.storagePruneScript to a script that deletes the storage of folders that are gone, to turn it on.",
		);
	if (result.missing)
		return vscode.window.showWarningMessage(
			`Prune VS Code Storage needs a script at ${tilde(result.missing)}, and there is none. Set diskCleanup.storagePruneScript to where yours is.`,
		);
	if (result.err)
		return vscode.window.showErrorMessage(
			`vscode-storage-prune failed: ${(result.stderr || result.err.message).trim()}`,
		);
	disk.refresh();
	return vscode.window.showInformationMessage(pruneMessage(result.out));
}
const runQuietly = (file, args) =>
	new Promise((resolve) =>
		execFile(...launch(file, args), { maxBuffer: BUFFER }, (err, out, stderr) =>
			resolve({ err, out: out || "", stderr: stderr || "" }),
		),
	);
function pruneStorageDaily(context) {
	mayPrune = context.extensionMode === INSTALLED;
	if (!mayPrune) return;
	const timer = setTimeout(() => pruneStorage("--daily"), PRUNE_AFTER_MS);
	context.subscriptions.push({ dispose: () => clearTimeout(timer) });
}

const workspaceStorageOf = (context) =>
	context.globalStorageUri && context.globalStorageUri.fsPath
		? path.join(path.dirname(path.dirname(context.globalStorageUri.fsPath)), "workspaceStorage")
		: path.join(os.homedir(), "Library", "Application Support", "Code", "User", "workspaceStorage");

function activate(context) {
	pruneStorageDaily(context);
	const where = () => ({
		storage: workspaceStorageOf(context),
		repositories: pathSetting(vscode, "repositoriesFolder"),
		agentWorktrees: String(setting(vscode, "agentWorktreesFolder") || "").trim(),
		cachesFile: pathSetting(vscode, "clearableCachesFile"),
		diskUsage: pathSetting(vscode, "diskUsageScript"),
	});
	const disk = diskItem(vscode, {
		run: runQuietly,
		fs,
		home: os.homedir(),
		live: context.extensionMode === INSTALLED || context.extensionMode === DEVELOPMENT,
		prune: () => pruneStorageAsked(disk),
		where,
	});
	context.subscriptions.push(
		disk,
		vscode.commands.registerCommand("diskCleanup.pruneStorage", () => pruneStorageAsked(disk)),
		vscode.commands.registerCommand("diskCleanup.diskSpace", () => disk.show()),
		vscode.commands.registerCommand("diskCleanup.clearCaches", () => disk.clearCaches()),
		vscode.commands.registerCommand("diskCleanup.pruneStorageQuietly", () => pruneStorage().then(() => undefined)),
	);
}

module.exports = { activate };
