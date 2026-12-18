// An HTML page's number clicked, on the page or in the column, picks out its
// thread: every other number, outline, line and thread is dimmed, never
// hidden, until a click on empty space, Escape, or another number.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { htmlRows, FrameServer } = require("../html-page");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();

const COUNT = 8;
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
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-pick-out."));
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
		console.log("  KO  the HTML pick-out tests finished within 60 seconds");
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
		await page(THREADS(Array.from({ length: COUNT }, (_, i) => ({ row: rowOf(at(i + 1)), side: "right", line: at(i + 1), html: `<div class="thread" data-id="T${i + 1}"><div class="comment">the comment of T${i + 1}</div></div>` }))));
		await page(wait(`frameLines[${at(1)}] && frameLines[${at(COUNT)}]`));
		await page(SETTLE);
		// The opacity of row n's number on the page, outline, line and thread
		const look = (n) =>
			page(
				`const line = ${at(n)}; const o = (el) => el ? Number(getComputedStyle(el).opacity) : -1; return { marker: o(document.querySelector('#marks .marker[data-lines~="' + line + '"]')), outline: o(document.querySelector('#marks .outline[data-lines~="' + line + '"]')), link: o(document.querySelector('#links path[data-line="' + line + '"]')), thread: o(document.querySelector('#column .part[data-line="' + line + '"]')), shown: document.querySelector('#column .part[data-line="' + line + '"]').getClientRects().length > 0 };`,
			);
		const unhover = `lightUp(0); await new Promise((r) => setTimeout(r, 1700)); lightUp(0);`;
		const plain = await look(5);

		await page(`document.querySelector('#marks .marker[data-lines~="${at(3)}"]').click(); ${SETTLE} ${unhover}`);
		const picked = await look(3);
		const other = await look(5);
		check("a clicked number's own number stays fully drawn", picked.marker, 1);
		check("and its outline", picked.outline, 1);
		check("and its line", picked.link, 1);
		check("and its thread", picked.thread, 1);
		check("every other number is dimmed", other.marker < plain.marker, true);
		check("every other outline is dimmed", other.outline < plain.outline, true);
		check("every other line is dimmed", other.link < plain.link, true);
		check("every other thread is dimmed", other.thread < 1, true);
		check("and still shown", other.shown && other.thread > 0, true);

		await page(`lightUp(String(${at(5)}));`);
		check("hovering a dimmed thread lights it", (await look(5)).thread, 1);
		await page(`lightUp(0);`);

		await page(`document.querySelector('#column .part[data-line="${at(5)}"] > .number').click(); ${SETTLE} ${unhover}`);
		check("clicking another number picks out that one", (await look(5)).thread, 1);
		check("and dims the one picked before", (await look(3)).thread < 1, true);

		await page(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await new Promise((r) => setTimeout(r, 100));`);
		const escaped = await look(3);
		check("Escape undims every thread", escaped.thread, 1);
		check("and every number", escaped.marker, plain.marker);

		await page(`document.querySelector('#marks .marker[data-lines~="${at(2)}"]').click(); ${SETTLE} ${unhover}`);
		await page(`document.getElementById("column").click(); await new Promise((r) => setTimeout(r, 100));`);
		check("a click on the column's empty space undims every thread", (await look(5)).thread, 1);

		await page(`document.querySelector('#marks .marker[data-lines~="${at(2)}"]').click(); ${SETTLE} ${unhover}`);
		await page(`frameMessage({ reviewFrame: true, type: "press" }); await new Promise((r) => setTimeout(r, 100));`);
		check("a press on the page undims every thread", (await look(5)).thread, 1);
		check("and the page says when it is pressed", /pointerdown[^\n]*type: "press"/.test(require("../html-page").FRAME_SCRIPT || fs.readFileSync(path.join(__dirname, "../html-page.js"), "utf8")), true);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
