// The + to comment on an element of an HTML page, in a window: it sits on the
// corner of the element under the pointer, which is outlined, and stays with
// that element while the pointer is on it, however many other elements the
// pointer crossed on its way. Hide Comments shows the file alone, an HTML
// page and a Markdown page alike, and Show Comments brings everything back.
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
body { margin: 0; font: 16px sans-serif; }
.board { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; padding: 60px; }
.card { height: 80px; border: 1px solid #888; }
</style></head>
<body>
<div class="board">
<div class="card">First</div>
<div class="card">Second</div>
</div>
</body></html>`;

const HEAD = `<head><style>:root { --vscode-editorGutter-commentRangeForeground: #c5c5c5; --vscode-editorGutter-commentGlyphForeground: #1f1f1f; } body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const THREADS = (threads) => `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const BOX = `const box = (s) => { const e = document.querySelector(s); if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-add."));
	fs.writeFileSync(path.join(dir, "board.html"), FILE);
	const server = new FrameServer();
	const entry = await server.serve({ root: dir, file: path.join(dir, "board.html"), text: () => FILE });
	const html = pageHtml({ css: (n) => n, title: "board.html", rows: htmlRows(FILE), frame: { url: entry.url, origin: new URL(entry.url).origin } })
		.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
		.replace("<head>", HEAD);
	const file = path.join(dir, "page.html");
	fs.writeFileSync(file, html);
	const block = "<p>One paragraph.</p>";
	const markdown = pageHtml({ css: (n) => n, title: "a.md", rows: [{ kind: "same", inline: block, left: block, right: block, before: { start: 1, end: 1 }, after: { start: 1, end: 1 } }], layout: "inline" })
		.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
		.replace("<head>", HEAD);
	const markdownFile = path.join(dir, "markdown.html");
	fs.writeFileSync(markdownFile, markdown);
	const shots = process.env.ADD_SHOTS;
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the HTML + tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page, pointer, press, capture } = app;
		await open();
		const lines = FILE.split("\n");
		const second = lines.findIndex((l) => l.includes(">Second<")) + 1;
		const boardLine = lines.findIndex((l) => l.includes('class="board"')) + 1;
		const row = htmlRows(FILE).findIndex((r) => r.after.start === boardLine);
		await page(THREADS([{ row, side: "right", line: boardLine, html: '<div class="thread" data-id="B">on the board</div>' }]));
		await page(wait(`document.querySelector("#marks .outline")`));
		// Where the second card is in the window, once the column has taken its
		// width and the frame has said where its elements now are; a run beside
		// others can be slow to, so the pointer moves again until the + shows
		await page(wait(`frameLines[${second}]`));
		const where = `${BOX} const frame = box("#frame"); const r = frameLines[${second}]; return [frame[0] + r[0], frame[1] + r[1], r[2], r[3]];`;
		let card;
		for (let tries = 0; tries < 5; tries++) {
			await page(`await new Promise((r) => setTimeout(r, 300));`);
			card = await page(where);
			await pointer(card[0] + card[2] / 2 + tries, card[1] + card[3] / 2);
			await page(`for (let i = 0; i < 10 && document.getElementById("frame-add").hidden; i++) await new Promise((r) => setTimeout(r, 100));`);
			if (await page(`return !document.getElementById("frame-add").hidden;`)) break;
		}
		card = await page(where);
		const shown = await page(`${BOX} const add = document.getElementById("frame-add"); return { add: box("#frame-add"), target: box("#frame-target"), line: Number(add.dataset.line) };`);
		const middle = shown.add && [shown.add[0] + shown.add[2] / 2, shown.add[1] + shown.add[3] / 2];
		check(
			"the + sits on the top left corner of the element under the pointer",
			!!middle && Math.abs(middle[0] - card[0]) <= 2 && Math.abs(middle[1] - card[1]) <= 2,
			true,
		);
		check("the + is for that element's line", shown.line, second);
		check("the element the + is for is outlined", shown.target && shown.target.map((n, i) => Math.abs(n - card[i]) <= 1), [true, true, true, true]);
		if (shots) await page(`await new Promise((r) => setTimeout(r, 400));`), fs.writeFileSync(path.join(shots, "html-add-corner.png"), await capture());
		// The pointer goes onto the +, and the frame says it crossed another
		// element on the way
		await pointer(middle[0], middle[1]);
		await page(`window.postMessage({ reviewFrame: true, type: "hover", line: ${boardLine}, rect: [10, 10, 600, 300] }, "*"); await new Promise((r) => setTimeout(r, 600));`);
		const held = await page(`${BOX} const add = document.getElementById("frame-add"); return { add: box("#frame-add"), line: Number(add.dataset.line) };`);
		check("while the pointer is on the +, it stays with its element", [held.line, held.add && held.add[0], held.add && held.add[1]], [second, shown.add[0], shown.add[1]]);
		await press(middle[0], middle[1]);
		await page(wait(`document.querySelector("#column .new-comment")`));
		check(
			"clicking it opens a comment box on that element's line",
			await page(`const box = document.querySelector("#column .new-comment"); return box ? Number(box.closest(".part").dataset.line) : 0;`),
			second,
		);
		// Hide Comments: the page alone
		await page(`window.postMessage({ type: "hideComments", hidden: true }, "*"); await new Promise((r) => setTimeout(r, 200));`);
		const hidden = await page(`${BOX} return { column: box("#column"), marks: box("#marks"), frame: box("#frame"), width: innerWidth };`);
		check("Hide Comments hides the comment column and the marks on the page", [hidden.column, hidden.marks], [null, null]);
		check("and the page takes the whole width", hidden.frame && hidden.frame[2], hidden.width);
		await pointer(card[0] + card[2] / 2, card[1] + card[3] / 2 + 10);
		await page(`await new Promise((r) => setTimeout(r, 300));`);
		check("with comments hidden, no + shows", await page(`${BOX} return box("#frame-add");`), null);
		if (shots) await page(`await new Promise((r) => setTimeout(r, 400));`), fs.writeFileSync(path.join(shots, "html-hide-comments-on.png"), await capture());
		await page(`window.postMessage({ type: "hideComments", hidden: false }, "*"); await new Promise((r) => setTimeout(r, 200));`);
		const back = await page(`${BOX} return { column: box("#column"), marks: box("#marks") };`);
		check("Show Comments brings the column and the marks back", [!!back.column, !!back.marks], [true, true]);
		if (shots) await page(`await new Promise((r) => setTimeout(r, 400));`), fs.writeFileSync(path.join(shots, "html-hide-comments-off.png"), await capture());
		// A Markdown page: its + and grey bar, then the block alone
		await open(markdownFile);
		await page(THREADS([{ row: 0, side: "right", line: 1, html: '<div class="thread" data-id="M">on the paragraph</div>' }]));
		await page(wait(`document.querySelector('.thread[data-id="M"]')`));
		const para = await page(`${BOX} return box("#inline .part p");`);
		await pointer(para[0] + 20, para[1] + para[3] / 2);
		await page(`await new Promise((r) => setTimeout(r, 200));`);
		if (shots) await page(`await new Promise((r) => setTimeout(r, 400));`), fs.writeFileSync(path.join(shots, "markdown-add.png"), await capture());
		check("on a Markdown page, the + shows on the block under the pointer", !!(await page(`${BOX} return box("#inline .part .add");`)), true);
		await page(`window.postMessage({ type: "hideComments", hidden: true }, "*"); await new Promise((r) => setTimeout(r, 200));`);
		check(
			"Hide Comments on a Markdown page hides its threads, its + and its grey bar",
			await page(`${BOX} return [box('.thread[data-id="M"]'), box("#inline .part .add"), getComputedStyle(document.getElementById("inline"), "::before").display];`),
			[null, null, "none"],
		);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
