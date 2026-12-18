// Better Search's views for the page tests: the extension run against the
// stand-in for VS Code on throwaway files, with a real ripgrep, and the page
// it draws shown in a hidden window of VS Code's own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, textDocument, load } = require("../../test-support/fake-vscode");
const { launch } = require("../../markdown-diff/tests/page-window");

const APP_ROOT = "/Applications/Visual Studio Code.app/Contents/Resources/app";
const HEAD = `<head><script>window.__sent = []; acquireVsCodeApi = () => ({ postMessage(m) { window.__sent.push(m) }, setState() {}, getState() {} });</script>`;

// A project of these files, by name, with an editor on the first at `line`
// and `character`
function project(files, { line = 0, character = 0 } = {}) {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "search-window.")));
	for (const [name, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
		fs.writeFileSync(path.join(root, name), text);
	}
	const fake = fakeVscode({ folders: [root], settings: { "workbench.editor.useModal": "some" }, appRoot: APP_ROOT });
	load(path.join(__dirname, ".."), fake.vscode, { "./clipboard-kinds": { onlyText: async () => true } }).activate(fakeContext());
	const { Uri, Position, Range, Location } = fake.vscode;
	const [first] = Object.keys(files);
	const active = new Position(line, character);
	fake.vscode.window.activeTextEditor = {
		document: textDocument(Uri.file(path.join(root, first)), files[first], "java"),
		selection: Object.assign(new Range(active, active), { active }),
		viewColumn: 1,
	};
	const at = (name, l, from, to) => new Location(Uri.file(path.join(root, name)), new Range(l, from, l, to));
	return { fake, root, at, remove: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// A panel's page in the hidden window, and the ways to drive it
async function show(panel) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "search-window-page."));
	const file = path.join(dir, "page.html");
	fs.writeFileSync(file, panel.webview.html.replace("<head>", HEAD));
	const app = await launch(file);
	await app.open();
	const wait = (ms = 150) => app.page(`await new Promise((r) => setTimeout(r, ${ms})); return true;`);
	return {
		page: app.page,
		wait,
		// A message from the extension, taken in
		send: async (msg) => {
			await app.page(`window.postMessage(${JSON.stringify(msg)}, "*"); return true;`);
			return wait();
		},
		// Text typed into a box
		type: (selector, text) =>
			app.page(`const box = document.querySelector(${JSON.stringify(selector)}); box.value = ${JSON.stringify(text)}; box.dispatchEvent(new Event("input", { bubbles: true })); return true;`),
		// A key pressed on an element, as the browser does it: a button not
		// told otherwise is pressed by Enter
		key: (key, selector) =>
			app.page(
				`const t = document.querySelector(${JSON.stringify(selector)}); t.focus(); const e = new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }); t.dispatchEvent(e); if (!e.defaultPrevented && t.tagName === "BUTTON") t.click(); return true;`,
			),
		sent: (type) => app.page(`return window.__sent.filter((m) => m.type === ${JSON.stringify(type)});`),
		finish: async () => {
			await app.finish();
			fs.rmSync(dir, { recursive: true, force: true });
		},
	};
}

module.exports = { project, show };
