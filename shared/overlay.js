// VS Code's floating editor overlay, over whatever is open, so the window's
// own layout never changes. Extensions can't ask for the overlay, so
// workbench.editor.useModal is set to "all" until VS Code reports a tab of
// the webview `viewType` has opened, then put back. vscode is looked up on
// each call, so a test's stand-in for it reaches this file too.
//
// The setting is shared by every window, so the value it had before any
// window set "all" is kept in a file every window reads, with the windows
// still opening an overlay. The last one to finish puts that value back, and
// a window that opens later puts it back when every one of them has been gone
// longer than an open can take, as after a reload or a crash.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const STORE = Symbol.for("dotfiles.shared.overlayStore");
const WINDOW = Symbol.for("dotfiles.shared.overlayWindow");
// Longer than the 10 seconds an open waits for its tab
const STALE_MS = 15000;

const windowId = () => (globalThis[WINDOW] = globalThis[WINDOW] || crypto.randomUUID());

function readStore() {
	const file = globalThis[STORE];
	if (!file) return undefined;
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
}

function writeStore(data) {
	const file = globalThis[STORE];
	if (!file) return;
	try {
		if (!data) return void fs.rmSync(file, { force: true });
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const temp = `${file}.${windowId()}`;
		fs.writeFileSync(temp, JSON.stringify(data));
		fs.renameSync(temp, file);
	} catch {}
}

// The windows still opening an overlay, those gone too long dropped
function live(holders = {}, now = Date.now()) {
	return Object.fromEntries(Object.entries(holders).filter(([, at]) => now - at < STALE_MS));
}

const put = (vscode, value) => vscode.workspace.getConfiguration("workbench.editor").update("useModal", value === null ? undefined : value, vscode.ConfigurationTarget.Global);

// Called by each extension as it activates: the file of the value to put back
// is found from its storage folder, and a value left by a window that
// reloaded or crashed mid-open is put back
async function useOverlayStore(context) {
	if (!globalThis[STORE] && context && context.globalStorageUri) globalThis[STORE] = path.join(path.dirname(context.globalStorageUri.fsPath), "justinkek.overlay", "use-modal.json");
	const vscode = require("vscode");
	const store = readStore();
	if (store) {
		if (Object.keys(live(store.holders)).length) return;
		writeStore(undefined);
		return put(vscode, store.before);
	}
	// "all" with no file is one left by a window from before the file was kept
	if (vscode.workspace.getConfiguration("workbench.editor").inspect("useModal").globalValue === "all") return put(vscode, null);
}
//
// One overlay is open at a time, across every extension: opening or showing
// one closes the others. The extensions share one extension host, so the
// open overlays are kept on globalThis, under a key each copy of this file
// finds.
const OPEN = Symbol.for("dotfiles.shared.overlays");
const overlays = () => (globalThis[OPEN] = globalThis[OPEN] || new Set());

// Every open overlay but `keep` closed
function closeOthers(keep) {
	for (const panel of [...overlays()]) {
		if (panel === keep) continue;
		overlays().delete(panel);
		try {
			panel.dispose();
		} catch {}
	}
}

// A panel kept as the open overlay until it closes
function track(panel) {
	if (!panel || typeof panel.onDidDispose !== "function") return panel;
	overlays().add(panel);
	panel.onDidDispose(() => overlays().delete(panel));
	return panel;
}

// One overlay opens at a time, so one opening while another is still opening
// reads the setting as you left it, not as "all"
const OPENING = Symbol.for("dotfiles.shared.overlayOpening");

function inOverlay(viewType, open) {
	const next = () => openInOverlay(viewType, open);
	const busy = globalThis[OPENING];
	const opened = busy ? busy.then(next) : next();
	const done = opened
		.catch(() => {})
		.then(() => {
			if (globalThis[OPENING] === done) globalThis[OPENING] = undefined;
		});
	globalThis[OPENING] = done;
	return opened;
}

async function openInOverlay(viewType, open) {
	const vscode = require("vscode");
	closeOthers();
	const config = vscode.workspace.getConfiguration("workbench.editor");
	const current = config.inspect("useModal").globalValue;
	const kept = globalThis[STORE] ? readStore() : undefined;
	// Another window's "all" is never taken for your own value
	const before = kept ? kept.before : current === "all" ? null : current === undefined ? null : current;
	writeStore({ before, holders: { ...live(kept && kept.holders), [windowId()]: Date.now() } });
	await config.update("useModal", "all", vscode.ConfigurationTarget.Global);
	let opened;
	const done = new Promise((resolve) => (opened = resolve));
	const watch = vscode.window.tabGroups.onDidChangeTabs((e) => {
		if (e.opened.some((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes(viewType))) opened();
	});
	try {
		const result = open();
		// A safety net only, so a tab that never opens can't leave every file
		// opening in the overlay
		await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 10000))]);
		return track(await result);
	} finally {
		watch.dispose();
		const now = globalThis[STORE] ? readStore() : undefined;
		const holders = live(now && now.holders);
		delete holders[windowId()];
		if (Object.keys(holders).length) writeStore({ before: now.before, holders });
		else {
			writeStore(undefined);
			await put(vscode, now ? now.before : before);
		}
	}
}

// An overlay already open shown again, the others closed
function revealOverlay(panel) {
	closeOthers(panel);
	panel.reveal();
}

module.exports = { inOverlay, revealOverlay, useOverlayStore };
