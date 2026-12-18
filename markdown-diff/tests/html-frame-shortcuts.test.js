// A shortcut pressed with the keyboard in an HTML page's frame reaches the
// review page's window, where VS Code listens for the keys of a webview, as
// one pressed on the review page does: Cmd+2, Cmd+1 and Cmd+F among them.
// Typing, copy, paste, undo and a key the page handles itself stay in the
// frame.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { htmlRows, FrameServer } = require("../html-page");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();

const FILE = `<!doctype html>
<html><head><style>
body { margin: 0; font: 14px sans-serif; padding: 40px; }
p { margin: 0 0 20px; height: 40px; width: 300px; }
</style></head>
<body>
<p>Paragraph 1.</p>
<input id="field" value="">
<script>addEventListener("keydown", (e) => parent.postMessage({ frameKey: e.key }, "*"), true); addEventListener("keydown", (e) => { if (e.metaKey && e.key === "k") e.preventDefault(); });</script>
</body></html>`;

const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } }); window.__keys = []; window.__frameKeys = []; addEventListener("message", (e) => e.data && e.data.frameKey && window.__frameKeys.push(e.data.frameKey), true); addEventListener("keydown", (e) => window.__keys.push([e.metaKey ? "cmd+" : "", e.ctrlKey ? "ctrl+" : "", e.shiftKey ? "shift+" : "", e.key, " ", e.code].join("")));</script>`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-frame-shortcuts."));
	fs.writeFileSync(path.join(dir, "page.html"), FILE);
	const server = new FrameServer();
	const entry = await server.serve({ root: dir, file: path.join(dir, "page.html"), text: () => FILE });
	const html = pageHtml({ css: (n) => n, title: "page.html", rows: htmlRows(FILE), frame: { url: entry.url, origin: new URL(entry.url).origin } })
		.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
		.replace("<head>", HEAD);
	const file = path.join(dir, "review.html");
	fs.writeFileSync(file, html);
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the HTML frame shortcut tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page, press, keyIn } = app;
		await open();
		await page(wait(`Object.keys(frameLines).length`));
		await page(`await new Promise((r) => setTimeout(r, 300));`);
		const at = await page(`const f = document.getElementById("frame").getBoundingClientRect(); return [Math.round(f.left), Math.round(f.top)];`);
		const keys = async (pressed) => {
			await page(`window.__keys = []; window.__frameKeys = [];`);
			await pressed();
			await page(`await new Promise((r) => setTimeout(r, 150));`);
			return page(`return window.__keys;`);
		};
		await press(at[0] + 60, at[1] + 110);
		check("a click on the page puts the keyboard in its frame", await page(`return document.activeElement && document.activeElement.id;`), "frame");
		check("Cmd+2 in the frame reaches the review page's window", await keys(() => keyIn("2", "Digit2", ["meta"])), ["cmd+2 Digit2"]);
		check("and the frame saw it first", await page(`return window.__frameKeys;`), ["2"]);
		check("Cmd+1 in the frame reaches it too", await keys(() => keyIn("1", "Digit1", ["meta"])), ["cmd+1 Digit1"]);
		check("Cmd+F in the frame reaches it, for the page's own find", await keys(() => keyIn("f", "KeyF", ["meta"])), ["cmd+f KeyF"]);
		check("Cmd+Shift+P in the frame reaches it with its Shift", await keys(() => keyIn("P", "KeyP", ["meta", "shift"])), ["cmd+shift+P KeyP"]);
		check("a plain letter typed in the frame stays there", await keys(() => keyIn("a", "KeyA")), []);
		check("Cmd+C in the frame stays there, for the frame's own copy", await keys(() => keyIn("c", "KeyC", ["meta"])), []);
		check("Cmd+Z in the frame stays there, for the frame's own undo", await keys(() => keyIn("z", "KeyZ", ["meta"])), []);
		check("a shortcut the frame's page handles itself stays there", await keys(() => keyIn("k", "KeyK", ["meta"])), []);
		await page(`document.getElementById("frame").blur(); document.body.focus();`);
		check("Cmd+2 on the review page itself reaches its window once", await keys(() => keyIn("2", "Digit2", ["meta"])), ["cmd+2 Digit2"]);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
