// An HTML file's page in a window, driven with the real wheel: threads moved
// up past the page's end drop back to their elements once the page itself
// scrolls up; a page that scrolls in its body is scrolled by the wheel over
// the column; a box in a thread that can't scroll passes the wheel on; and
// an element's number sits outside it, joined to its thread by a line that
// runs down the page's right edge instead of across the page.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { htmlRows, FrameServer } = require("../html-page");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();
const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const paras = Array.from({ length: 40 }, (_, i) => `<p>Para ${i + 1}</p>`).join("\n");
const page = (style) => `<!doctype html>\n<html><head><style>${style}</style></head>\n<body>\n<h1>Plans</h1>\n<div style="width: 200px">Narrow box</div>\n${paras}\n</body></html>`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withPage(style, threadsOn, run) {
	const FILE = page(style);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-follows."));
	fs.writeFileSync(path.join(dir, "plans.html"), FILE);
	const server = new FrameServer();
	const entry = await server.serve({ root: dir, file: path.join(dir, "plans.html"), text: () => FILE });
	const html = pageHtml({ css: (n) => n, title: "plans.html", rows: htmlRows(FILE), frame: { url: entry.url, origin: new URL(entry.url).origin } })
		.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
		.replace("<head>", HEAD);
	const file = path.join(dir, "page.html");
	fs.writeFileSync(file, html);
	const app = await launch(file);
	try {
		await app.open();
		const rows = htmlRows(FILE);
		const lines = FILE.split("\n").map((l, i) => (threadsOn.test(l) ? i + 1 : 0)).filter(Boolean);
		const threads = lines.map((line, i) => ({
			row: rows.findIndex((r) => r.after.start === line),
			side: "right",
			line,
			html: `<div class="thread" data-id="T${i}"><div class="comment" style="height:300px">thread ${i + 1}</div><textarea style="height:60px;width:200px">reply</textarea></div>`,
		}));
		await app.page(
			`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*"); for (let i = 0; i < 50 && document.querySelectorAll("#column .thread").length < ${threads.length}; i++) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 500));`,
		);
		await run(app);
	} finally {
		await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

const firstTop = (app) => app.page(`return Math.round(document.querySelector('#column .thread[data-id="T0"]').getBoundingClientRect().top);`);
const columnX = (app) => app.page(`const c = document.getElementById("column").getBoundingClientRect(); return Math.round(c.left + c.width / 2);`);
const wheelAt = async (app, x, y, dy, times) => {
	for (let i = 0; i < times; i++) await app.wheel(x, y, dy), await sleep(60);
	await sleep(400);
};

(async () => {
	const timeout = setTimeout(() => {
		console.log("  KO  the column follow tests finished within 120 seconds");
		process.exit(1);
	}, 120000);
	await withPage("body { font: 16px sans-serif; }", /^<h1>|Para (2|3|20)<\/p>/, async (app) => {
		const x = await columnX(app);
		const start = await firstTop(app);
		await wheelAt(app, x, 200, 200, 25);
		check("the wheel over the column past the page's end moves the threads up", (await firstTop(app)) < start - 100, true);
		await wheelAt(app, 200, 300, -200, 6);
		check("once the page is scrolled up from the page itself, the first thread is back at its place", Math.abs((await firstTop(app)) - start) <= 2, true);
		const box = await app.page(`const t = document.querySelector('#column .thread[data-id="T0"] textarea').getBoundingClientRect(); return [Math.round(t.left + 20), Math.round(t.top + 20)];`);
		const before = await app.page(`return frameScrollY + columnShift;`);
		await wheelAt(app, box[0], box[1], 200, 3);
		check("the wheel over a box in a thread that can't scroll still moves the threads or the page", (await app.page(`return frameScrollY + columnShift;`)) > before, true);
	});
	await withPage("html { height: 100%; overflow: hidden; } body { height: 100%; margin: 0; overflow: auto; font: 16px sans-serif; }", /^<h1>/, async (app) => {
		const x = await columnX(app);
		await wheelAt(app, x, 200, 200, 3);
		check("a page that scrolls in its body is scrolled by the wheel over the column", (await app.page(`return frameScrollY;`)) > 100, true);
		const head = await app.page(`return Math.round(document.getElementById("column-head").getBoundingClientRect().bottom);`);
		check("and the first thread stays whole under the heading while the page has room", (await firstTop(app)) >= head, true);
	});
	await withPage("body { font: 16px sans-serif; }", /^<div style="width: 200px">/, async (app) => {
		const shown = await app.page(`
			const outline = document.querySelector("#marks .outline").getBoundingClientRect();
			const marker = document.querySelector("#marks .marker").getBoundingClientRect();
			const frame = document.getElementById("frame-box").getBoundingClientRect();
			const d = document.querySelector("#links path").getAttribute("d");
			return { overlaps: !(marker.left >= outline.right || marker.right <= outline.left || marker.top >= outline.bottom || marker.bottom <= outline.top), d, frameWidth: Math.round(frame.width) };`);
		check("an element's number sits outside the element", shown.overlaps, false);
		check("its line has no curve across the page", /C/.test(shown.d), false);
		const turns = [...shown.d.matchAll(/[LQ](-?[\d.]+) /g)].map((m) => Number(m[1])).slice(0, -1);
		check("its line turns down at the page's right edge", turns.length > 0 && turns.every((x) => x >= shown.frameWidth - 20), true);
		if (process.env.FOLLOW_SHOT) fs.writeFileSync(process.env.FOLLOW_SHOT, await app.capture());
	});
	clearTimeout(timeout);
	check.done();
})();
