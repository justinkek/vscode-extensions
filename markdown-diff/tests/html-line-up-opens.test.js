// An HTML page's number clicked, on the page or in the column, opens its
// thread first, a resolved one and one folded by Collapse All alike, lines it
// up with its element at its open height, and moves the keyboard into it.
// Every other thread stays as it was.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { htmlRows, FrameServer } = require("../html-page");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();

const COUNT = 30;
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
const RESOLVED = (id) =>
	`<div class="thread resolved" data-id="${id}"><div class="resolved-line">Resolved: someone - thread ${id} <button class="unresolve">Unresolve</button></div><div class="thread-head"><button class="collapse">fold</button></div><div class="comment" style="height: 200px">the comment of ${id}</div></div>`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-line-up-opens."));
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
		console.log("  KO  the HTML line-up opening tests finished within 60 seconds");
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
		await page(THREADS(Array.from({ length: COUNT }, (_, i) => ({ row: rowOf(at(i + 1)), side: "right", line: at(i + 1), html: RESOLVED(`T${i + 1}`) }))));
		await page(wait(`frameLines[${at(1)}] && frameLines[${at(COUNT)}]`));
		await page(SETTLE);
		const state = (n) =>
			page(
				`const line = ${at(n)}; const rect = frameRect(line); const frameTop = document.getElementById("frame-box").getBoundingClientRect(); const part = document.querySelector('#column .part[data-line="' + line + '"]'); const thread = part.querySelector(".thread"); const box = part.getBoundingClientRect(); return { open: thread.querySelector(".comment").getClientRects().length > 0, resolved: thread.classList.contains("resolved"), focused: document.activeElement === thread || thread.contains(document.activeElement), element: Math.round(frameTop.top + rect[1] + rect[3] / 2), thread: Math.round(box.top + box.height / 2), others: [...document.querySelectorAll("#column .thread")].filter((t) => t !== thread && t.querySelector(".comment").getClientRects().length).length };`,
			);
		const before = await state(9);
		check("a resolved thread starts folded to its resolved line", before.open, false);

		// The number on the page clicked
		await page(`document.querySelector('#marks .marker[data-lines~="${at(9)}"]').click(); ${SETTLE}`);
		const marker = await state(9);
		check("clicking a number on the page opens its resolved thread", marker.open, true);
		check("and leaves it resolved", marker.resolved, true);
		check("and lines it up with its element at its open height", Math.abs(marker.thread - marker.element) <= 2, true);
		check("and moves the keyboard into it", marker.focused, true);
		check("and leaves every other thread folded", marker.others, 0);

		// Collapse All, then a thread's number in the column clicked
		await page(`collapseAll(); ${SETTLE}`);
		await page(`document.querySelector('#column .part[data-line="${at(6)}"] > .number').click(); ${SETTLE}`);
		const number = await state(6);
		check("clicking a thread's number opens it after Collapse All", number.open, true);
		check("and lines it up with its element at its open height", Math.abs(number.thread - number.element) <= 2, true);
		check("and moves the keyboard into it", number.focused, true);
		check("and leaves every other thread folded", number.others, 0);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
