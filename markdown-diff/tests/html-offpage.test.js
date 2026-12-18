// An HTML page's threads whose elements are scrolled off the page: such a
// thread takes no line to the page, its number points up or down to its
// element, and clicking that number scrolls the page to the element, which
// gets its line back.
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
h1 { margin: 0 0 20px; height: 40px; }
.gap { height: 3000px; }
p { margin: 0; height: 60px; }
.tail { height: 3000px; }
</style></head>
<body>
<h1>The title</h1>
<div class="gap"></div>
<p>The far paragraph.</p>
<div class="tail"></div>
</body></html>`;

const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const THREADS = (threads) => `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const SETTLE = `await new Promise((r) => setTimeout(r, 600));`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-offpage."));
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
		console.log("  KO  the HTML off-page thread tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page, capture } = app;
		await open();
		const shot = async (name) => process.env.OFFPAGE_SHOT && fs.writeFileSync(process.env.OFFPAGE_SHOT.replace(/\.png$/, `-${name}.png`), await capture());
		const lines = FILE.split("\n");
		const title = lines.findIndex((l) => l.includes("<h1>")) + 1;
		const far = lines.findIndex((l) => l.includes("far paragraph")) + 1;
		const rows = htmlRows(FILE);
		const rowOf = (line) => rows.findIndex((r) => r.after.start === line);
		await page(
			THREADS([
				{ row: rowOf(title), side: "right", line: title, html: '<div class="thread" data-id="T">on the title</div>' },
				{ row: rowOf(far), side: "right", line: far, html: '<div class="thread" data-id="F">on the far paragraph</div>' },
			]),
		);
		await page(wait(`frameLines[${title}] && frameLines[${far}]`));
		await page(SETTLE);
		const state = () =>
			page(
				`const of = (line) => { const part = document.querySelector('#column .part[data-line="' + line + '"]'); const number = part && part.querySelector(":scope > .number"); return { number: number ? number.textContent : null, line: !!document.querySelector('#links path[data-line="' + line + '"]'), marker: !!document.querySelector('#marks .marker[data-line="' + line + '"]') }; }; return { title: of(${title}), far: of(${far}), y: (window.__state || {}).frameY || 0 };`,
			);

		// At the top: the title on the page, the far paragraph below it
		const top = await state();
		await shot("top");
		check("an element on the page keeps its line", top.title.line, true);
		check("and its thread's number is plain", top.title.number, "1");
		check("an element below the page takes no line", top.far.line, false);
		check("nor a number on the page", top.far.marker, false);
		check("its thread's number points down to it", top.far.number, "↓ 2");

		// Scrolled past the title to the far paragraph
		await page(`frame.contentWindow.postMessage({ reviewPage: true, type: "reveal", line: ${far} }, "*"); ${SETTLE}`);
		const down = await state();
		await shot("down");
		check("an element above the page takes no line", down.title.line, false);
		check("its thread's number points up to it", down.title.number, "↑ 1");
		check("the far paragraph, now on the page, has its line", down.far.line, true);
		check("and its thread's number is plain again", down.far.number, "2");

		// The number pointing up, clicked
		await page(`document.querySelector('#column .part[data-line="${title}"] > .number').click(); ${SETTLE}`);
		const back = await state();
		await shot("back");
		check("clicking the number pointing up scrolls the page up to its element", back.y < down.y - 1000, true);
		check("the element has its line again", back.title.line, true);
		check("and its outline is lit a moment", await page(`return !!document.querySelector('#marks .outline.hot[data-line="${title}"]');`), true);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
