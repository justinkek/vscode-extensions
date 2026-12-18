// An HTML page's numbers on different elements that would be drawn over each
// other, such as a table's header cell and its row: they become one number
// holding each of them in order, with a line to each thread, and each element
// keeps its outline. Numbers that would only touch are moved apart, so no
// number covers another.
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
body { margin: 0; font: 14px sans-serif; }
table { width: 100%; border-collapse: collapse; margin-bottom: 40px; }
th, td { height: 30px; border: 1px solid #555; }
.close { width: 200px; height: 19px; margin: 0; overflow: hidden; }
</style></head>
<body>
<table>
<tr>
<th>left</th>
<th>unit tests</th>
</tr>
<tr><td>a</td><td>b</td></tr>
</table>
<p class="close">One.</p>
<p class="close">Two.</p>
</body></html>`;

const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const THREADS = (threads) => `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const SETTLE = `await new Promise((r) => setTimeout(r, 600));`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-overlapping-markers."));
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
		console.log("  KO  the HTML overlapping number tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page } = app;
		await open();
		const lines = FILE.split("\n");
		const at = (text) => lines.findIndex((l) => l.includes(text)) + 1;
		const row = at("<tr>");
		const cell = at("unit tests");
		const one = at("One.");
		const two = at("Two.");
		const rows = htmlRows(FILE);
		const rowOf = (line) => rows.findIndex((r) => r.after.start === line);
		await page(
			THREADS([
				{ row: rowOf(row), side: "right", line: row, html: '<div class="thread" data-id="R">on the row</div>' },
				{ row: rowOf(cell), side: "right", line: cell, html: '<div class="thread" data-id="C">on the header cell</div>' },
				{ row: rowOf(one), side: "right", line: one, html: '<div class="thread" data-id="O">on one</div>' },
				{ row: rowOf(two), side: "right", line: two, html: '<div class="thread" data-id="T">on two</div>' },
			]),
		);
		await page(wait(`frameLines[${row}] && frameLines[${cell}] && frameLines[${one}] && frameLines[${two}]`));
		await page(SETTLE);
		const state = await page(
			`const markers = [...document.querySelectorAll("#marks .marker")]; return { markers: markers.map((m) => m.textContent), boxes: markers.map((m) => { const r = m.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }), outlines: document.querySelectorAll("#marks .outline").length, lines: [${row}, ${cell}, ${one}, ${two}].map((l) => !!document.querySelector('#links path[data-line="' + l + '"]')) };`,
		);
		check("the row's and its header cell's numbers become one", state.markers.includes("1, 2"), true);
		check("the numbers on the page are", JSON.stringify(state.markers), JSON.stringify(["1, 2", "3", "4"]));
		check("each element keeps its outline", state.outlines, 4);
		check("every thread has a line to the page", JSON.stringify(state.lines), JSON.stringify([true, true, true, true]));
		const touching = state.boxes.some((a, i) => state.boxes.some((b, j) => i < j && a[0] < b[2] + 2 && b[0] < a[2] + 2 && a[1] < b[3] + 2 && b[1] < a[3] + 2));
		check("no number touches another", touching, false);
		const [three, four] = [state.markers.indexOf("3"), state.markers.indexOf("4")].map((i) => state.boxes[i]);
		check("the number on the paragraph just below is moved down clear of the one above", !!three && !!four && four[1] >= three[3] + 2, true);
		const lit = await page(`lightUp("${cell}"); return { marker: (document.querySelector("#marks .marker.hot") || {}).textContent || null, line: !!document.querySelector('#links path.hot[data-line="${cell}"]') };`);
		check("hovering the header cell's thread lights the shared number", lit.marker, "1, 2");
		check("and its own line", lit.line, true);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
