// An HTML file's page as it lays out in a window: with no comments the page
// takes the whole width and the comment column is hidden; Comment on file,
// from the tab's toolbar, opens its box at the top of the column, which then
// shows; the comments on the whole file sit at the top of the column, and a
// thread on the page's first element sits under them. The file's own styles
// lay out a grid, so a page that let them reach its own parts would show it.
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
* { box-sizing: border-box; margin: 0; }
html, body { height: 100%; }
body { display: grid; grid-template-columns: 1fr 360px; max-width: 1000px; margin: auto; font: 16px sans-serif; }
button { position: fixed; bottom: 0; right: 0; }
</style></head>
<body>
<h1>Garden</h1>
<p>Each bed gets its own row.</p>
</body></html>`;

const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-layout."));
	fs.writeFileSync(path.join(dir, "plans.html"), FILE);
	const server = new FrameServer();
	const entry = await server.serve({ root: dir, file: path.join(dir, "plans.html"), text: () => FILE });
	const html = pageHtml({ css: (n) => n, title: "plans.html", rows: htmlRows(FILE), frame: { url: entry.url, origin: new URL(entry.url).origin } })
		.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
		.replace("<head>", HEAD);
	const file = path.join(dir, "page.html");
	fs.writeFileSync(file, html);
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the HTML page layout tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page, capture } = app;
		await open();
		const box = (s) => `(() => { const e = document.querySelector(${JSON.stringify(s)}); if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width), shown: getComputedStyle(e).display !== "none" && b.width > 0 }; })()`;
		const shot = async (name) => process.env.LAYOUT_SHOT && fs.writeFileSync(process.env.LAYOUT_SHOT.replace(/\.png$/, `-${name}.png`), await capture());
		// The pull request's comments have come, and none is on this file
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: [], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await page(`for (let i = 0; i < 50 && !document.querySelector("#marks .outline"); i++) await new Promise((r) => setTimeout(r, 100));`);
		const empty = await page(`return { column: ${box("#column")}, frame: ${box("#frame-box")}, files: ${box("#file-comments")}, width: innerWidth };`);
		await shot("empty");
		check("with no comments the comment column is hidden", empty.column.shown, false);
		check("with no comments the page takes the whole width", empty.frame.width >= empty.width - 2, true);
		check("with no comments the comments on the whole file take no room", empty.files.shown, false);
		// Comment on File from the tab's toolbar
		await page(`window.postMessage({ type: "commentOnFile" }, "*"); await new Promise((r) => setTimeout(r, 300));`);
		const writing = await page(`return { column: ${box("#column")}, frame: ${box("#frame-box")}, box: ${box("#file-comments .new-comment")}, focused: document.activeElement && document.activeElement.tagName, width: innerWidth };`);
		await shot("writing");
		check("Comment on File from the toolbar opens its box", !!writing.box && writing.box.shown, true);
		check("the box opening shows the comment column", writing.column.shown, true);
		check("the box sits in the comment column", !!writing.box && writing.box.left >= writing.column.left && writing.box.right <= writing.column.right + 1, true);
		check("the box sits at the top of the column", !!writing.box && writing.box.top < 80, true);
		check("the box's text area has the focus", writing.focused, "TEXTAREA");
		check("the page gives the column its room", writing.frame.width < writing.width - 300, true);
		const writingHead = await page(`return { head: ${box("#column-head")}, count: document.querySelector("#column-head .count")?.textContent, hint: ${box("#column-head .hint")}, title: document.querySelector("#column-head .title")?.textContent };`);
		check("the comment column has a heading at its top", !!writingHead.head && writingHead.head.shown && writingHead.head.top === 0, true);
		check("the heading names the column", writingHead.title, "Comments");
		check("with no comment yet the heading says how to start one", !!writingHead.hint && writingHead.hint.shown, true);
		check("the box sits under the heading", !!writing.box && !!writingHead.head && writing.box.top >= writingHead.head.bottom, true);
		await page(`document.querySelector("#file-comments .new-comment .cancel")?.click(); await new Promise((r) => setTimeout(r, 300));`);
		const closed = await page(`return { column: ${box("#column")} };`);
		check("the box closed with nothing in the column hides the column again", closed.column.shown, false);
		const line = FILE.split("\n").findIndex((l) => l.startsWith("<h1")) + 1;
		const row = htmlRows(FILE).findIndex((r) => r.after.start === line);
		const threads = [
			{ row: "file", side: "right", html: '<div class="thread" data-id="F">on the file</div>' },
			{ row, side: "right", line, html: '<div class="thread" data-id="H">on the heading</div>' },
		];
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*"); await new Promise((r) => setTimeout(r, 300));`);
		const at = await page(`return { column: ${box("#column")}, button: ${box("#file-comments .file-comment")}, files: ${box("#file-comments")}, thread: ${box('#column .thread[data-id="H"]')} };`);
		await shot("threads");
		check("with comments the comment column shows", at.column.shown, true);
		check("the page's own Comment on file button gives way to the toolbar's", at.button.shown, false);
		check("the comment on the whole file sits at the top of the column", at.files.top < 80, true);
		check("a thread on the page's first element sits under the comments on the whole file", at.thread.top >= at.files.bottom, true);
		const head = await page(`return { head: ${box("#column-head")}, count: document.querySelector("#column-head .count")?.textContent, hint: ${box("#column-head .hint")} };`);
		check("the heading counts the comments shown", head.count, "2");
		check("with comments the heading drops the hint", !!head.hint && head.hint.shown, false);
		check("the comments on the whole file sit under the heading", !!head.head && at.files.top >= head.head.bottom, true);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
