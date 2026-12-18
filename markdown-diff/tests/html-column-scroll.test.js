// An HTML file's page in a window, with more threads than fit beside a short
// page: the wheel over the comment column, once the page can't scroll any
// further, moves the threads up until the last one is in view, keeps each
// thread's line joined to it, and moves them back down when scrolled up.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { htmlRows, FrameServer } = require("../html-page");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();

const FILE = `<!doctype html>
<html><head><style>body { font: 16px sans-serif; }</style></head>
<body>
<h1>Plans</h1>
<p>One</p>
<p>Two</p>
<p>Three</p>
<p>Four</p>
</body></html>`;

const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-scroll."));
	fs.writeFileSync(path.join(dir, "plans.html"), FILE);
	const server = new FrameServer();
	const entry = await server.serve({ root: dir, file: path.join(dir, "plans.html"), text: () => FILE });
	const html = pageHtml({ css: (n) => n, title: "plans.html", rows: htmlRows(FILE), frame: { url: entry.url, origin: new URL(entry.url).origin } })
		.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
		.replace("<head>", HEAD);
	const file = path.join(dir, "page.html");
	fs.writeFileSync(file, html);
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the comment column scroll tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page, capture } = app;
		await open();
		const shot = async (name) => process.env.SCROLL_SHOT && fs.writeFileSync(process.env.SCROLL_SHOT.replace(/\.png$/, `-${name}.png`), await capture());
		const rows = htmlRows(FILE);
		const lines = FILE.split("\n").map((l, i) => (/^<(h1|p)>/.test(l) ? i + 1 : 0)).filter(Boolean);
		const threads = lines.map((line, i) => ({ row: rows.findIndex((r) => r.after.start === line), side: "right", line, html: `<div class="thread" data-id="T${i}"><div class="comment" style="height:260px">thread ${i + 1}</div></div>` }));
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*"); for (let i = 0; i < 50 && document.querySelectorAll("#marks .outline").length < ${threads.length}; i++) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 300));`);
		const last = `(() => { const t = document.querySelector('#column .thread[data-id="T${threads.length - 1}"]').getBoundingClientRect(); const col = document.getElementById("column").getBoundingClientRect(); const p = document.querySelectorAll("#links path"); const part = document.querySelector('#column .thread[data-id="T${threads.length - 1}"]').closest(".part"); return { bottom: Math.round(t.bottom), top: Math.round(t.top), foot: Math.round(col.bottom), joined: p.length ? Math.abs(Number(p[p.length - 1].getAttribute("d").split(" ").pop()) - (parseFloat(part.style.top) + 17)) < 1 : false }; })()`;
		const before = await page(`return ${last};`);
		check("with five tall threads the last one starts below the column's foot", before.bottom > before.foot, true);
		const wheel = (dy, times) => page(`const c = document.getElementById("column"); for (let i = 0; i < ${times}; i++) { c.dispatchEvent(new WheelEvent("wheel", { deltaY: ${dy}, bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 60)); } await new Promise((r) => setTimeout(r, 300));`);
		await wheel(200, 15);
		const down = await page(`return ${last};`);
		await shot("scrolled");
		check("the wheel over the column brings the last thread into view", down.bottom <= down.foot + 1, true);
		check("the last thread's line still ends at its thread", down.joined, true);
		await wheel(-200, 15);
		const up = await page(`return ${last};`);
		check("the wheel back up returns the threads to where they started", Math.abs(up.top - before.top) <= 2, true);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
