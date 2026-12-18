const vscode = require("vscode");

// Microsoft's Live Preview, which renders the page in a VS Code tab
const LIVE_PREVIEW = "ms-vscode.live-server";
// Its command, taking the file's Uri. Its tab is the webview "browserPreview",
// which package.json's Show source button is shown on.
const SHOW_PREVIEW = "livePreview.start.preview.atFile";
// Whether the notice that Live Preview is missing has been shown, which it is
// once
const NOTICE_SHOWN_KEY = "livePreviewNoticeShown";

const isHtml = (uri) => uri && uri.scheme === "file" && /\.html?$/i.test(uri.path);
const isPreview = (tab) => tab.input instanceof vscode.TabInputWebview && /browserPreview$/.test(tab.input.viewType);

// Live Preview's command returns before its tab opens, so the tab is waited
// for, giving up after 5 seconds: whether it opened
const timing = { openMs: 5000 };
const previewShown = () =>
	new Promise((resolve) => {
		const done = (opened) => {
			listener.dispose();
			clearTimeout(timer);
			resolve(opened);
		};
		const listener = vscode.window.tabGroups.onDidChangeTabs((e) => {
			if ([...e.opened, ...e.changed].some((t) => t.isActive && isPreview(t))) done(true);
		});
		const timer = setTimeout(() => done(false), timing.openMs);
	});

function activate(context) {
	// Files opened as source through the button, kept as source until the
	// window closes, so going back to their tab doesn't turn them into a
	// preview again
	const asSource = new Set();
	// The HTML file the preview shows: the last one sent to it, or the last one
	// in front as text, from which Live Preview's own button opens it
	let shown;

	const enabled = () => vscode.workspace.getConfiguration("htmlPreview").get("openAsPreview", true);
	const installed = () => !!vscode.extensions.getExtension(LIVE_PREVIEW);
	// Without Live Preview an HTML file stays as its code, which is said once,
	// with a button to Live Preview's page in the Extensions view
	const noticeMissing = async () => {
		if (context.globalState.get(NOTICE_SHOWN_KEY)) return;
		await context.globalState.update(NOTICE_SHOWN_KEY, true);
		const choice = await vscode.window.showInformationMessage(
			"HTML files open as code because the Live Preview extension isn't installed. Install it to open them as a page.",
			"Install",
		);
		if (choice === "Install") await vscode.commands.executeCommand("extension.open", LIVE_PREVIEW);
	};
	const dirty = (uri) =>
		vscode.workspace.textDocuments.some((d) => d.uri.toString() === uri.toString() && d.isDirty);

	// An HTML file opened as text in front is shown as a preview instead: the
	// preview opens, then the text tab closes. Live Preview opens beside the
	// text, so the preview is moved back into the text's group when that group
	// still holds other tabs.
	const replace = async (tab) => {
		const uri = tab.input.uri;
		shown = uri;
		if (enabled() && !installed()) noticeMissing();
		if (!enabled() || !installed() || asSource.has(uri.toString()) || dirty(uri)) return;
		// Group objects go stale like tabs do, so the group is kept by its column
		const column = tab.group && tab.group.viewColumn;
		// A preview tab Live Preview no longer tracks, such as one restored with
		// the window, stays blank beside the new one, so every open one is
		// closed first; Live Preview shows one page at a time anyway
		const previews = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter(isPreview);
		if (previews.length) await vscode.window.tabGroups.close(previews);
		const shownNow = previewShown();
		await vscode.commands.executeCommand(SHOW_PREVIEW, uri);
		// No preview, or text typed meanwhile: the text stays
		if (!(await shownNow) || dirty(uri)) return;
		// The tab object from the event is stale once the preview opens, and
		// closing it fails, so the text tab is looked up again
		const text = vscode.window.tabGroups.all
			.flatMap((g) => g.tabs)
			.find((t) => t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri.toString());
		if (text) await vscode.window.tabGroups.close(text);
		const now = vscode.window.tabGroups.activeTabGroup;
		const group = vscode.window.tabGroups.all.find((g) => g.viewColumn === column);
		if (group && now && now.viewColumn !== column && group.tabs.length) {
			await vscode.commands.executeCommand("workbench.action.moveEditorToPreviousGroup");
		}
	};

	// A file opened with a single click reuses the italic preview tab, which
	// counts as a changed tab, not an opened one; a tab restored when the
	// window opens is already there before this runs
	const busy = new Set();
	const check = (tabs) => {
		for (const tab of tabs) {
			if (!tab.isActive || !(tab.input instanceof vscode.TabInputText) || !isHtml(tab.input.uri)) continue;
			const key = tab.input.uri.toString();
			if (busy.has(key)) return;
			busy.add(key);
			return replace(tab).finally(() => busy.delete(key));
		}
	};
	const active = vscode.window.tabGroups.activeTabGroup;
	if (active && active.activeTab) check([active.activeTab]);

	context.subscriptions.push(
		vscode.window.tabGroups.onDidChangeTabs((e) => check([...e.opened, ...e.changed])),
		vscode.window.onDidChangeActiveTextEditor((editor) => {
			if (editor && isHtml(editor.document.uri)) shown = editor.document.uri;
		}),
		// The preview tab's title bar button: the HTML it shows, as text, in the
		// same group
		// An HTML file as text, kept as text, for another extension opening it
		// at a line, as Markdown Diff's rendered page does
		vscode.commands.registerCommand("htmlPreview.openSource", async (uri, options = {}) => {
			asSource.add(uri.toString());
			await vscode.window.showTextDocument(uri, { preview: false, ...options });
		}),
		vscode.commands.registerCommand("htmlPreview.showSource", async () => {
			if (!shown) return vscode.window.showWarningMessage("HTML Preview: no HTML file has been previewed yet.");
			asSource.add(shown.toString());
			const group = vscode.window.tabGroups.activeTabGroup;
			await vscode.window.showTextDocument(shown, { viewColumn: group && group.viewColumn, preview: false });
		}),
	);
}

function deactivate() {}

module.exports = { activate, deactivate, timing };
