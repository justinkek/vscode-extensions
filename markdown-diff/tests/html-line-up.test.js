// An HTML page with more threads than the column shows beside their elements:
// clicking a number on the page scrolls the page so its element sits in the
// middle of the frame and moves the threads so its thread's middle is at the
// element's middle, and lights the thread. Clicking a thread's number in the
// column does the same, and each stops at the end of what it can scroll.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { htmlRows, FrameServer } = require("../html-page");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();

const COUNT = 15;
const FILE = `<!doctype html>
<html><head><style>
body { margin: 0; font: 14px sans-serif; padding: 40px; }
p { margin: 0 0 20px; height: 40px; width: 300px; }
.tail { height: 3000px; }
</style></head>
<body>
${Array.from({ length: COUNT }, (_, i) => `<p>Paragraph ${i + 1}.</p>`).join("\n")}
<div class="tail"></div>
</body></html>`;

const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const THREADS = (threads) => `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const SETTLE = `await new Promise((r) => setTimeout(r, 900));`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-line-up."));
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
		console.log("  KO  the HTML line-up tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page } = app;
		await open();
		const lines = FILE.split("\n");
		const at = (n) => lines.findIndex((l) => l.includes(`Paragraph ${n}.`)) + 1;
		const rows = htmlRows(FILE);
		const rowOf = (line) => rows.findIndex((r) => r.after.start === line);
		await page(
			THREADS(
				Array.from({ length: COUNT }, (_, i) => ({
					row: rowOf(at(i + 1)),
					side: "right",
					line: at(i + 1),
					html: `<div class="thread" data-id="T${i + 1}" style="height: 150px">thread ${i + 1}</div>`,
				})),
			),
		);
		await page(wait(`frameLines[${at(1)}] && frameLines[${at(COUNT)}]`));
		await page(SETTLE);
		// Where an element's middle and its thread's middle are, against the
		// middle of the frame
		const where = (n) =>
			page(
				`const line = ${at(n)}; const rect = frameRect(line); const frameTop = document.getElementById("frame-box").getBoundingClientRect(); const part = document.querySelector('#column .part[data-line="' + line + '"]').getBoundingClientRect(); return { element: Math.round(frameTop.top + rect[1] + rect[3] / 2), middle: Math.round(frameTop.top + frameTop.height / 2), thread: Math.round(part.top + part.height / 2), hot: document.querySelector('#column .part[data-line="' + line + '"]').classList.contains("hot") };`,
			);
		const before = await where(11);
		check("thread 11 starts far below its element", before.thread - before.element > 200, true);

		// The number on the page clicked
		await page(`document.querySelector('#marks .marker[data-lines~="${at(11)}"]').click(); ${SETTLE}`);
		const marker = await where(11);
		check("clicking a number on the page puts its element in the middle of the frame", Math.abs(marker.element - marker.middle) <= 2, true);
		check("and its thread's middle at the element's middle", Math.abs(marker.thread - marker.element) <= 2, true);
		check("and lights the thread", marker.hot, true);

		// A thread's number in the column clicked
		await page(`document.querySelector('#column .part[data-line="${at(9)}"] > .number').click(); ${SETTLE}`);
		const number = await where(9);
		check("clicking a thread's number puts its element in the middle of the frame", Math.abs(number.element - number.middle) <= 2, true);
		check("and the thread's middle at the element's middle", Math.abs(number.thread - number.element) <= 2, true);
		check("and lights the thread", number.hot, true);

		// The first thread, whose element can't come down to the middle
		await page(`document.querySelector('#column .part[data-line="${at(1)}"] > .number').click(); ${SETTLE}`);
		const first = await where(1);
		check("the page stops at its top", await page(`return (window.__state || {}).frameY || 0;`), 0);
		check("while its thread still lines up with it", Math.abs(first.thread - first.element) <= 2, true);
		check("and is lit", first.hot, true);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
