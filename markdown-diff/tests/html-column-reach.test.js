// An HTML file's long page in a window with five threads, the first three on
// elements scrolled above the page: the wheel over the column reaches the
// fifth thread while the page can still scroll, and so does dragging the
// column's scrollbar.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { htmlRows, FrameServer } = require("../html-page");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();
const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const paras = Array.from({ length: 160 }, (_, i) => `<p>Para ${i + 1}</p>`).join("\n");
const FILE = `<!doctype html>\n<html><head><style>body { font: 16px sans-serif; }</style></head>\n<body>\n<h1>Plans</h1>\n${paras}\n</body></html>`;
const ON = /^<h1>|Para (2|3|40|41)<\/p>/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withPage(run) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-reach."));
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
		const lines = FILE.split("\n").map((l, i) => (ON.test(l) ? i + 1 : 0)).filter(Boolean);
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

const wheelAt = async (app, x, y, dy, times) => {
	for (let i = 0; i < times; i++) await app.wheel(x, y, dy), await sleep(60);
	await sleep(400);
};
const state = (app) =>
	app.page(`
		const column = document.getElementById("column").getBoundingClientRect();
		const last = document.querySelector('#column .thread[data-id="T4"]').getBoundingClientRect();
		const barBox = document.getElementById("column-scroll"); const bar = barBox ? barBox.getBoundingClientRect() : { left: 0, width: 0, top: 0, bottom: 0 };
		const above = [...document.querySelectorAll("#column .part > .number.above")].length;
		return { foot: Math.round(column.bottom), lastTop: Math.round(last.top), lastBottom: Math.round(last.bottom), x: Math.round(column.left + column.width / 2), barX: Math.round(bar.left + bar.width / 2), barTop: Math.round(bar.top), barBottom: Math.round(bar.bottom), above, y: frameScrollY, room: frameRoom };`);
const scrollPageTo = async (app) => {
	for (let i = 0; i < 40; i++) {
		const s = await state(app);
		if (s.above >= 3 && s.y >= 900) return s;
		await wheelAt(app, 200, 300, 200, 1);
	}
	return state(app);
};

(async () => {
	const timeout = setTimeout(() => {
		console.log("  KO  the column reach tests finished within 120 seconds");
		process.exit(1);
	}, 120000);
	await withPage(async (app) => {
		const before = await scrollPageTo(app);
		check("the first three threads' elements are above the page", before.above, 3);
		check("the fifth thread starts below the column's foot", before.lastTop > before.foot, true);
		check("the page can still scroll down", before.room > 100, true);
		await wheelAt(app, before.x, 400, 200, 8);
		const after = await state(app);
		check("the wheel over the column brings the fifth thread inside the column", after.lastTop < after.foot && after.lastBottom <= after.foot + 1, true);
		if (process.env.REACH_SHOT) fs.writeFileSync(process.env.REACH_SHOT, await app.capture());
	});
	await withPage(async (app) => {
		const before = await scrollPageTo(app);
		check("the column has a scrollbar while threads are below its foot", await app.page(`const b = document.getElementById("column-scroll"); return !!b && b.scrollHeight > b.clientHeight + 100;`), true);
		await app.drag(before.barX, before.barTop + 10, before.barX, before.barBottom + 25, 10);
		await sleep(400);
		const dragged = await state(app);
		check("dragging the column's scrollbar to its end brings the fifth thread inside the column", dragged.lastTop < dragged.foot && dragged.lastBottom <= dragged.foot + 1, true);
		check("dragging the scrollbar leaves the page where it was", Math.abs(dragged.y - before.y) <= 1, true);
		await app.page(`const b = document.getElementById("column-scroll"); if (b) b.scrollTop = 0; await new Promise((r) => setTimeout(r, 300));`);
		const back = await state(app);
		check("the scrollbar at its top puts the fifth thread back below the foot", back.lastTop > back.foot, true);
		await app.page(`const b = document.getElementById("column-scroll"); if (b) b.scrollTop = b.scrollHeight; await new Promise((r) => setTimeout(r, 300));`);
		const set = await state(app);
		check("the scrollbar set to its end brings the fifth thread inside the column", set.lastTop < set.foot && set.lastBottom <= set.foot + 1, true);
	});
	clearTimeout(timeout);
	check.done();
})();
