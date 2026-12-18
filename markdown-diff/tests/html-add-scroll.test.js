// The + and outline on an HTML page while it scrolls under a still pointer:
// the hover moves to the element now under the pointer, and the wheel over
// the + itself scrolls the page and moves the + off the element it left.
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
p { margin: 0; height: 300px; border: 1px solid #888; }
.tail { height: 2000px; }
</style></head>
<body>
<h1>The title</h1>
<p>The first paragraph.</p>
<p>The second paragraph.</p>
<div class="tail"></div>
</body></html>`;

const HEAD = `<head><style>:root { --vscode-editorGutter-commentRangeForeground: #c5c5c5; --vscode-editorGutter-commentGlyphForeground: #1f1f1f; } body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const THREADS = (threads) => `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const BOX = `const box = (s) => { const e = document.querySelector(s); if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };`;
const SETTLE = `await new Promise((r) => setTimeout(r, 500));`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-add-scroll."));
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
		console.log("  KO  the HTML + scroll tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page, pointer, wheel } = app;
		await open();
		const lines = FILE.split("\n");
		const title = lines.findIndex((l) => l.includes("<h1>")) + 1;
		const first = lines.findIndex((l) => l.includes("first paragraph")) + 1;
		const row = htmlRows(FILE).findIndex((r) => r.after.start === first);
		await page(THREADS([{ row, side: "right", line: first, html: '<div class="thread" data-id="A">on the paragraph</div>' }]));
		await page(wait(`frameLines[${title}]`));
		const where = (line) => `${BOX} const frame = box("#frame"); const r = frameLines[${line}]; return r ? [frame[0] + r[0], frame[1] + r[1], r[2], r[3]] : null;`;
		const shown = () => page(`${BOX} const add = document.getElementById("frame-add"); return { add: box("#frame-add"), target: box("#frame-target"), line: Number(add.dataset.line) };`);
		const point = async (line, dx = 0.5) => {
			let el;
			for (let tries = 0; tries < 5; tries++) {
				await page(`await new Promise((r) => setTimeout(r, 300));`);
				el = await page(where(line));
				await pointer(el[0] + el[2] * dx + tries, el[1] + el[3] / 2);
				await page(`for (let i = 0; i < 10 && document.getElementById("frame-add").hidden; i++) await new Promise((r) => setTimeout(r, 100));`);
				if ((await shown()).line === line) break;
			}
			return [el[0] + el[2] * dx, el[1] + el[3] / 2];
		};
		const inside = (rect, [x, y]) => !!rect && x >= rect[0] - 2 && x <= rect[0] + rect[2] + 2 && y >= rect[1] - 2 && y <= rect[1] + rect[3] + 2;

		// The pointer on the title, inside the page, then the page scrolled
		// under it by the wheel
		const at = await point(title);
		check("the + starts on the title", (await shown()).line, title);
		await wheel(at[0], at[1], 120);
		await page(SETTLE);
		const after = await shown();
		check("after a scroll under a still pointer, the + is on the element now under it, not the title", after.line !== title && after.line > 0, true);
		check("and the outline is on the element under the pointer", inside(after.target, at), true);

		// Back to the top, the pointer onto the + itself, then the wheel turned
		// there
		await page(`frame.contentWindow.postMessage({ reviewPage: true, type: "scrollBy", x: 0, y: -10000 }, "*"); ${SETTLE}`);
		await point(title);
		const add = (await shown()).add;
		const onAdd = [add[0] + add[2] / 2, add[1] + add[3] / 2];
		await pointer(onAdd[0], onAdd[1]);
		await page(SETTLE);
		const before = await page(`return (window.__state || {}).frameY || 0;`);
		await wheel(onAdd[0], onAdd[1], 200);
		await page(SETTLE);
		check("the wheel over the + scrolls the page", (await page(`return (window.__state || {}).frameY || 0;`)) > (before || 0) + 50, true);
		const moved = await shown();
		check("and the + no longer sits on the title's old place", !moved.add || moved.line !== title, true);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
