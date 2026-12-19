// A pull request's file opened as text at the commit an outdated comment was
// left on carries the marks the rendered page's pinned bar gives a Markdown
// file: a yellow name and "O" badge on its tab, a yellow status bar item and
// a title bar button while it's in front, a line above its first line, and a
// warning once each time it opens. Each one opens the file as it is now.
// The tab's name comes from the customLabels patterns in VS Code's settings,
// which match the file's address, /@<commit>/<path>.
const { GIT_SCHEME, pullRequestOf } = require("../shared/review/comments");

const SCHEMES = [GIT_SCHEME, "review"];
const CONTEXT_KEY = "reviewComments.outdatedFiles";

// The pull request's file and old commit an address shows: { root, path,
// commit }, undefined for anything that isn't a file at an outdated commit
function outdatedOf(uri) {
	if (!uri || !SCHEMES.includes(uri.scheme)) return undefined;
	const pr = pullRequestOf(uri, uri);
	return pr && pr.outdated ? { root: pr.root, path: pr.path, commit: pr.outdated } : undefined;
}

const shortCommit = (commit) => commit.slice(0, 7);
const outdatedLabel = (commit) => `Outdated - showing ${shortCommit(commit)} · Open latest`;
const warningText = (commit) => `This file is outdated: showing ${shortCommit(commit)}`;

// The address a customLabels pattern names an outdated file by
function outdatedPath(file, commit) {
	return `/@${shortCommit(commit)}/${file.replace(/^\/+/, "")}`;
}

function outdatedMarks(vscode, { openLatest }) {
	const disposables = [];
	const tabUris = (tab) => {
		const input = tab && tab.input;
		if (input instanceof vscode.TabInputText) return [input.uri];
		if (input instanceof vscode.TabInputTextDiff) return [input.modified, input.original];
		return [];
	};
	const firstOutdated = (uris) => uris.find((u) => outdatedOf(u));
	const item = vscode.window.createStatusBarItem("reviewComments.outdated", vscode.StatusBarAlignment.Left, 1000);
	item.name = "Outdated File";
	item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
	disposables.push(item);
	// The open tabs warned about, so a tab warns once until it closes
	const warned = new Set();
	let shownContext;

	const open = (key) => {
		const uri = vscode.Uri.parse(key);
		const found = outdatedOf(uri);
		return found && openLatest(found, uri);
	};

	function update() {
		const active = vscode.window.tabGroups.activeTabGroup.activeTab;
		const uris = tabUris(active);
		const editor = vscode.window.activeTextEditor;
		if (editor && !uris.length) uris.push(editor.document.uri);
		const front = firstOutdated(uris);
		if (front) {
			const { commit } = outdatedOf(front);
			item.text = `$(warning) ${outdatedLabel(commit)}`;
			item.tooltip = `This file is shown at commit ${shortCommit(commit)}, not the latest. Click to open the latest.`;
			item.command = { command: "reviewComments.openLatest", title: "Open latest", arguments: [front.toString()] };
			item.show();
		} else item.hide();
		const outdatedOpen = new Map();
		// Both sides of a diff showing an outdated file, as the title bar's
		// button is shown by the side its editor has
		const withButton = new Set();
		for (const group of vscode.window.tabGroups.all)
			for (const tab of group.tabs) {
				const sides = tabUris(tab);
				const uri = firstOutdated(sides);
				if (!uri) continue;
				outdatedOpen.set(uri.toString(), uri);
				for (const side of sides) withButton.add(side.toString());
			}
		const keys = [...withButton];
		const context = JSON.stringify(keys);
		if (context !== shownContext) {
			shownContext = context;
			vscode.commands.executeCommand("setContext", CONTEXT_KEY, keys);
		}
		for (const key of warned) if (!outdatedOpen.has(key)) warned.delete(key);
		for (const [key, uri] of outdatedOpen) {
			if (warned.has(key)) continue;
			warned.add(key);
			Promise.resolve(vscode.window.showWarningMessage(warningText(outdatedOf(uri).commit), "Open Latest")).then(
				(pick) => pick === "Open Latest" && open(key),
				() => {},
			);
		}
	}

	disposables.push(
		vscode.window.registerFileDecorationProvider({
			provideFileDecoration: (uri) => {
				const found = outdatedOf(uri);
				return found ? new vscode.FileDecoration("O", `Outdated - showing ${shortCommit(found.commit)}`, new vscode.ThemeColor("list.warningForeground")) : undefined;
			},
		}),
		vscode.languages.registerCodeLensProvider(
			SCHEMES.map((scheme) => ({ scheme })),
			{
				provideCodeLenses: (document) => {
					const found = outdatedOf(document.uri);
					if (!found) return [];
					const command = { title: `$(warning) ${outdatedLabel(found.commit)}`, command: "reviewComments.openLatest", arguments: [document.uri.toString()] };
					return [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), command)];
				},
			},
		),
		// From the status bar and the line above line 1, the outdated file's
		// address; from the title bar button, its editor's side; else the tab
		// in front
		vscode.commands.registerCommand("reviewComments.openLatest", (arg) => {
			const given = typeof arg === "string" ? vscode.Uri.parse(arg) : arg && arg.scheme ? arg : undefined;
			const chosen = given && outdatedOf(given) ? given : firstOutdated(tabUris(vscode.window.tabGroups.activeTabGroup.activeTab));
			return chosen ? open(chosen.toString()) : undefined;
		}),
		vscode.window.tabGroups.onDidChangeTabs(update),
		vscode.window.tabGroups.onDidChangeTabGroups(update),
		vscode.window.onDidChangeActiveTextEditor(update),
	);
	update();
	return { dispose: () => disposables.forEach((d) => d.dispose()), update };
}

module.exports = { outdatedOf, outdatedLabel, warningText, outdatedPath, outdatedMarks, CONTEXT_KEY };
