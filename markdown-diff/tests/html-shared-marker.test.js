// An HTML page's threads drawn beside the same element: the element takes one
// number holding every thread's number in order, with a line from it to each
// thread, so no number covers another, and hovering either thread lights the
// shared number.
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
p { margin: 0 0 20px; height: 60px; }
</style></head>
<body>
<p>The first paragraph.</p>
<span style="display:none">Never drawn.</span>
<p>The second paragraph.</p>
</body></html>`;

const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const THREADS = (threads) => `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const SETTLE = `await new Promise((r) => setTimeout(r, 600));`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-shared-marker."));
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
		console.log("  KO  the HTML shared number tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page } = app;
		await open();
		const lines = FILE.split("\n");
		const first = lines.findIndex((l) => l.includes("first paragraph")) + 1;
		const hidden = lines.findIndex((l) => l.includes("Never drawn")) + 1;
		const second = lines.findIndex((l) => l.includes("second paragraph")) + 1;
		const rows = htmlRows(FILE);
		const rowOf = (line) => rows.findIndex((r) => r.after.start === line);
		check("the hidden element has a row of its own", rowOf(hidden) > 0, true);
		await page(
			THREADS([
				{ row: rowOf(first), side: "right", line: first, html: '<div class="thread" data-id="A">on the first paragraph</div>' },
				{ row: rowOf(hidden), side: "right", line: hidden, html: '<div class="thread" data-id="B">on the hidden element</div>' },
				{ row: rowOf(second), side: "right", line: second, html: '<div class="thread" data-id="C">on the second paragraph</div>' },
			]),
		);
		await page(wait(`frameLines[${first}] && frameLines[${second}]`));
		await page(SETTLE);
		const state = await page(
			`return { markers: [...document.querySelectorAll("#marks .marker")].map((m) => m.textContent), outlines: document.querySelectorAll("#marks .outline").length, lines: [${first}, ${hidden}, ${second}].map((l) => !!document.querySelector('#links path[data-line="' + l + '"]')), numbers: [...document.querySelectorAll("#column .part > .number")].map((n) => n.textContent) };`,
		);
		check("the two threads on the first paragraph share one number", JSON.stringify(state.markers), JSON.stringify(["1, 2", "3"]));
		check("and one outline", state.outlines, 2);
		check("every thread keeps its own number in the column", JSON.stringify(state.numbers), JSON.stringify(["1", "2", "3"]));
		check("every thread has a line to the page", JSON.stringify(state.lines), JSON.stringify([true, true, true]));
		const lit = (line) => page(`lightUp("${line}"); return { marker: (document.querySelector("#marks .marker.hot") || {}).textContent || null, outline: !!document.querySelector("#marks .outline.hot"), line: !!document.querySelector('#links path.hot[data-line="${line}"]') };`);
		const litHidden = await lit(hidden);
		check("hovering the second thread lights the shared number", litHidden.marker, "1, 2");
		check("and the shared outline", litHidden.outline, true);
		check("and its own line", litHidden.line, true);
		const litFirst = await lit(first);
		check("hovering the first thread lights the shared number too", litFirst.marker, "1, 2");
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
