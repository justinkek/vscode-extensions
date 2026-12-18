// workbench.editor.useModal is shared by every window: two windows opening an
// overlay at once, or one that crashes while it opens, never leave it on
// "all", which would open every file in the overlay
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "overlay-setting.")));
const empty = path.join(root, "extension");
fs.mkdirSync(empty);
fs.writeFileSync(path.join(empty, "extension.js"), "");
const overlayFile = require.resolve("../overlay");
const STORE = Symbol.for("dotfiles.shared.overlayStore");
const WINDOW = Symbol.for("dotfiles.shared.overlayWindow");
const OPENING = Symbol.for("dotfiles.shared.overlayOpening");

// One window: its own extension host state, the settings every window shares,
// and the storage folder every window has
function window(name, settings, storage) {
	const vscode = fakeVscode();
	vscode.settings = settings;
	return { name, vscode, context: fakeContext({ globalStorage: path.join(storage, "globalStorage", "ext") }), state: { [WINDOW]: name } };
}

// Runs `body` as `win`: its vscode stand-in and its own host-wide state
async function as(win, body) {
	load(empty, win.vscode.vscode);
	delete require.cache[overlayFile];
	for (const key of [WINDOW, OPENING]) globalThis[key] = win.state[key];
	try {
		return await body(require("../overlay"));
	} finally {
		for (const key of [WINDOW, OPENING]) win.state[key] = globalThis[key];
	}
}

const setting = (settings) => settings["workbench.editor.useModal"];

(async () => {
	// Two windows opening an overlay at the same time, the first to start
	// finishing first
	{
		const storage = path.join(root, "two");
		const settings = { "workbench.editor.useModal": "some" };
		const a = window("a", settings, storage);
		const b = window("b", settings, storage);
		delete globalThis[STORE];
		const opens = {};
		const finishing = {};
		for (const win of [a, b]) {
			await as(win, async (overlay) => {
				await overlay.useOverlayStore(win.context);
				finishing[win.name] = overlay.inOverlay(`page${win.name}`, () => new Promise((resolve) => (opens[win.name] = resolve)));
			});
			await new Promise((resolve) => setImmediate(resolve));
		}
		await as(a, async () => {
			opens.a(a.vscode.vscode.window.createWebviewPanel("pagea", "A", 1, {}));
			await finishing.a;
		});
		check("a window finishing while another is still opening leaves the overlay setting on for it", setting(settings), "all");
		await as(b, async () => {
			opens.b(b.vscode.vscode.window.createWebviewPanel("pageb", "B", 1, {}));
			await finishing.b;
		});
		check("the last window to finish puts back the value you had, not the other window's \"all\"", setting(settings), "some");
	}

	// A window that crashed while it opened
	{
		const storage = path.join(root, "crash");
		const settings = { "workbench.editor.useModal": "off" };
		const a = window("a", settings, storage);
		delete globalThis[STORE];
		await as(a, async (overlay) => {
			await overlay.useOverlayStore(a.context);
			overlay.inOverlay("pageA", () => new Promise(() => {}));
		});
		await new Promise((resolve) => setImmediate(resolve));
		check("a window opening an overlay sets the setting to all", setting(settings), "all");
		// The window is gone; a new one opens after an open could have finished
		const file = path.join(storage, "globalStorage", "justinkek.overlay", "use-modal.json");
		const next = window("next", settings, storage);
		delete globalThis[STORE];
		const now = Date.now;
		Date.now = () => now() + 60000;
		await as(next, (overlay) => overlay.useOverlayStore(next.context));
		Date.now = now;
		check("a window opening after one crashed mid-open puts back the value you had, not the default", setting(settings), "off");
		check("and clears the kept value", fs.existsSync(file), false);
	}

	// A window opening while another is mid-open leaves it alone
	{
		const storage = path.join(root, "busy");
		const settings = {};
		const a = window("a", settings, storage);
		delete globalThis[STORE];
		await as(a, async (overlay) => {
			await overlay.useOverlayStore(a.context);
			overlay.inOverlay("pageA", () => new Promise(() => {}));
		});
		await new Promise((resolve) => setImmediate(resolve));
		const next = window("next", settings, storage);
		delete globalThis[STORE];
		await as(next, (overlay) => overlay.useOverlayStore(next.context));
		check("a window opening while another is still opening an overlay leaves the setting on for it", setting(settings), "all");
	}

	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
