// An HTML page's comment column resized from its left edge: dragging the edge
// left widens the column and narrows the page, the width stays between 220
// pixels and 60% of the window, the thread moves with the column, the width is
// sent to be kept, a double-click puts the default back, and a page opened with
// a kept width opens at it.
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
body { margin: 0; font: 16px sans-serif; padding: 40px 60px; }
h1 { margin: 0 0 20px; }
</style></head>
<body>
<h1>The title</h1>
<p>A paragraph.</p>
</body></html>`;

const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>window.__sent = []; acquireVsCodeApi = () => ({ postMessage(m) { window.__sent.push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const THREADS = (threads) => `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const SETTLE = `await new Promise((r) => setTimeout(r, 400));`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-resize."));
	fs.writeFileSync(path.join(dir, "page.html"), FILE);
	const server = new FrameServer();
	const entry = await server.serve({ root: dir, file: path.join(dir, "page.html"), text: () => FILE });
	const build = (columnWidth) =>
		pageHtml({ css: (n) => n, title: "page.html", rows: htmlRows(FILE), frame: { url: entry.url, origin: new URL(entry.url).origin }, columnWidth })
			.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
			.replace("<head>", HEAD);
	const file = path.join(dir, "view.html");
	const kept = path.join(dir, "kept.html");
	fs.writeFileSync(file, build());
	fs.writeFileSync(kept, build(300));
	check("a kept width is written into the page", build(300).includes("--column-width: 300px"), true);
	check("no kept width writes none", build().includes("--column-width: "), false);
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the column resize tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page, drag, doubleClick, capture } = app;
		await open();
		const line = FILE.split("\n").findIndex((l) => l.startsWith("<h1")) + 1;
		const row = htmlRows(FILE).findIndex((r) => r.after.start === line);
		await page(THREADS([{ row, side: "right", line, html: '<div class="thread" data-id="H">on the title</div>' }]));
		await page(wait(`document.querySelector("#marks .outline")`));
		await page(SETTLE);
		const state = () =>
			page(
				`const c = document.getElementById("column").getBoundingClientRect(); const h = document.getElementById("column-resize"); const hb = h ? h.getBoundingClientRect() : null; const t = document.querySelector('#column .thread[data-id="H"]').getBoundingClientRect(); const f = document.getElementById("frame-box").getBoundingClientRect(); return { column: Math.round(c.width), left: Math.round(c.left), handle: hb && getComputedStyle(h).display !== "none" ? { left: Math.round(hb.left), right: Math.round(hb.right), cursor: getComputedStyle(h).cursor } : null, thread: Math.round(t.left), frame: Math.round(f.width), width: innerWidth, sent: window.__sent.filter((m) => m.type === "columnWidth"), kept: (window.__state || {}).columnWidth };`,
			);
		const start = await state();
		check("the column starts at its default width", start.column, 360);
		check("the column has a handle on its left edge", !!start.handle && start.handle.left <= start.left && start.handle.right >= start.left, true);
		check("the handle shows the resize pointer", start.handle && start.handle.cursor, "col-resize");
		const y = 400;
		await drag(start.left, y, start.left - 140, y);
		await page(SETTLE);
		const wider = await state();
		check("dragging the edge left widens the column", wider.column, 500);
		check("the page gives up the room", wider.frame, wider.width - 500);
		check("the thread moves with the column", wider.thread >= wider.left, true);
		check("the width is sent to be kept", JSON.stringify(wider.sent.at(-1)), JSON.stringify({ type: "columnWidth", width: 500 }));
		check("the width is kept in the page's state", wider.kept, 500);
		await drag(wider.left, y, 20, y);
		await page(SETTLE);
		const widest = await state();
		check("the column grows no wider than 60% of the window", widest.column, Math.round(widest.width * 0.6));
		await drag(widest.left, y, widest.width - 10, y);
		await page(SETTLE);
		const narrowest = await state();
		check("the column shrinks no narrower than 220 pixels", narrowest.column, 220);
		await doubleClick(narrowest.left, y);
		await page(SETTLE);
		const reset = await state();
		check("a double-click puts the default width back", reset.column, 360);
		check("the reset is sent, so the default is kept", JSON.stringify(reset.sent.at(-1)), JSON.stringify({ type: "columnWidth", width: null }));
		if (process.env.RESIZE_SHOT) {
			await drag(reset.left, y, reset.left - 140, y);
			await page(SETTLE);
			fs.writeFileSync(process.env.RESIZE_SHOT, await capture());
		}
		await open(kept);
		await page(THREADS([{ row, side: "right", line, html: '<div class="thread" data-id="H">on the title</div>' }]));
		await page(wait(`document.querySelector("#marks .outline")`));
		await page(SETTLE);
		const reopened = await state();
		check("a page opened with a kept width opens at it", reopened.column, 300);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
