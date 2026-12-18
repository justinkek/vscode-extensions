// An HTML file's page in a window with two threads, one of them resolved:
// while Filter Comments hides resolved threads, the resolved one takes no
// row, number, outline or line in the comment column, and the other is
// numbered 1; shown again, both are drawn. A collapsed thread keeps its one
// line header beside its number. A resolved thread's line is one line, cut
// short, with Unresolve at its end; Unresolve unresolves without opening the
// thread, and the rest of the line opens it.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { htmlRows, FrameServer } = require("../html-page");
const { pageHtml } = require("../page");
const { threadHtml } = require("../../shared/review/thread-html");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();

const FILE = `<!doctype html>
<html><head><style>body { font: 16px sans-serif; }</style></head>
<body>
<h1>Garden</h1>
<p>Each bed gets its own row.</p>
</body></html>`;

const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>window.__posted = []; acquireVsCodeApi = () => ({ postMessage(m) { window.__posted.push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-hidden."));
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
		console.log("  KO  the hidden thread tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page, capture } = app;
		await open();
		const shot = async (name) => process.env.HIDDEN_SHOT && fs.writeFileSync(process.env.HIDDEN_SHOT.replace(/\.png$/, `-${name}.png`), await capture());
		const rows = htmlRows(FILE);
		const lineOf = (start) => FILE.split("\n").findIndex((l) => l.startsWith(start)) + 1;
		const heading = lineOf("<h1");
		const paragraph = lineOf("<p");
		const thread = (line, id, extra, body) => ({ row: rows.findIndex((r) => r.after.start === line), side: "right", line, html: `<div class="thread${extra}" data-id="${id}"><div class="thread-head"><span>amy: ${body}</span><button class="collapse">^</button></div><div class="resolved-line">Resolved</div><div class="comment">${body} in full</div></div>` });
		const long = "Could the beds be named after the flowers in them rather than numbered, so that someone walking past the garden can tell which is which without a map of the rows";
		const resolved = { row: rows.findIndex((r) => r.after.start === paragraph), side: "right", line: paragraph, html: threadHtml({ id: "P", resolved: true, comments: [{ id: "C1", author: "amy", body: long, reactions: [] }] }, [`<p>${long}</p>`]) };
		const threads = [thread(heading, "H", "", "the heading needs a date"), resolved];
		const state = `(() => {
			const parts = [...document.querySelectorAll("#column .part")].filter((p) => getComputedStyle(p).display !== "none");
			return {
				parts: parts.map((p) => ({ line: Number(p.dataset.line), number: p.querySelector(":scope > .number")?.textContent || "", height: Math.round(p.getBoundingClientRect().height) })),
				markers: [...document.querySelectorAll("#marks .marker")].map((m) => ({ line: Number(m.dataset.line), number: m.textContent })),
				outlines: document.querySelectorAll("#marks .outline").length,
				links: document.querySelectorAll("#links path").length,
				head: (() => { const h = document.querySelector('#column .thread[data-id="H"] .thread-head'); return h ? Math.round(h.getBoundingClientRect().height) : 0; })(),
			};
		})()`;
		const send = (filter) => page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: ${JSON.stringify(filter)} }, "*"); for (let i = 0; i < 50 && !document.querySelector("#marks .outline"); i++) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 300));`);
		await send({ resolved: false, unresolved: true });
		const hidden = await page(`return ${state};`);
		await shot("resolved-hidden");
		check("with resolved threads hidden, only the open thread's row shows", hidden.parts.map((p) => p.line), [heading]);
		check("the open thread is numbered 1", hidden.parts.map((p) => p.number), ["1"]);
		check("the resolved thread's element has no number on it", hidden.markers, [{ line: heading, number: "1" }]);
		check("the resolved thread's element has no outline", hidden.outlines, 1);
		check("the resolved thread has no line to the column", hidden.links, 1);
		await page(`window.postMessage({ type: "filter", resolved: true, unresolved: true }, "*"); await new Promise((r) => setTimeout(r, 300));`);
		const shown = await page(`return ${state};`);
		await shot("resolved-shown");
		check("shown again, both threads have a row", shown.parts.map((p) => p.line), [heading, paragraph]);
		check("shown again, both are numbered in order", shown.markers.map((m) => m.number), ["1", "2"]);
		check("shown again, both have a line to the column", shown.links, 2);
		const line = await page(`const l = document.querySelector('#column .thread[data-id="P"] .resolved-line'); const t = l.querySelector(".resolved-text"); const b = l.querySelector(".unresolve"); const tb = t.getBoundingClientRect(), bb = b.getBoundingClientRect(); return { lines: Math.round(tb.height / parseFloat(getComputedStyle(t).lineHeight || "18")), cut: t.scrollWidth > t.clientWidth, after: bb.left >= tb.right - 1, level: Math.abs((bb.top + bb.bottom) / 2 - (tb.top + tb.bottom) / 2) < 6 };`);
		await shot("resolved-line");
		check("a resolved thread's text is one line", line.lines <= 1, true);
		check("its text is cut short rather than wrapped", line.cut, true);
		check("its Unresolve sits after the text, on the same line", [line.after, line.level], [true, true]);
		await page(`window.__posted.length = 0; document.querySelector('#column .thread[data-id="P"] .unresolve').click(); await new Promise((r) => setTimeout(r, 200));`);
		const unresolving = await page(`return { posted: window.__posted.filter((m) => m.type === "resolve"), open: document.querySelector('#column .thread[data-id="P"]').classList.contains("open") };`);
		check("Unresolve asks to unresolve the thread", unresolving.posted.map((m) => [m.thread, m.resolved]), [["P", false]]);
		check("Unresolve doesn't open the thread", unresolving.open, false);
		await page(`window.__posted.length = 0; document.querySelector('#column .thread[data-id="P"] .resolved-text').click(); await new Promise((r) => setTimeout(r, 200));`);
		const opening = await page(`return { posted: window.__posted.filter((m) => m.type === "resolve").length, open: document.querySelector('#column .thread[data-id="P"]').classList.contains("open") };`);
		check("clicking the rest of the line opens the thread", opening.open, true);
		check("clicking the rest of the line sends nothing", opening.posted, 0);
		await page(`document.querySelector('#column .thread[data-id="H"] .collapse').click(); await new Promise((r) => setTimeout(r, 300));`);
		const folded = await page(`return ${state};`);
		await shot("collapsed");
		check("a collapsed thread keeps its row", folded.parts.map((p) => p.line), [heading, paragraph]);
		check("a collapsed thread keeps its one line header", folded.head > 10, true);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
