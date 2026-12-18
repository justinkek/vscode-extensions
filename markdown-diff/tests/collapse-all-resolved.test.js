// Collapse All folds every thread on the page, a resolved one that was opened
// from its resolved line included, which goes back to that one line.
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
body { margin: 0; font: 14px sans-serif; padding: 40px; }
p { margin: 0 0 20px; height: 40px; }
</style></head>
<body>
<p>The first paragraph.</p>
<p>The second paragraph.</p>
</body></html>`;

const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const THREADS = (threads) => `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const SETTLE = `await new Promise((r) => setTimeout(r, 300));`;
const THREAD = (id, resolved) =>
	`<div class="thread${resolved ? " resolved" : ""}" data-id="${id}"><div class="resolved-line">Resolved: someone - thread ${id} <button class="unresolve">Unresolve</button></div><div class="thread-head"><button class="collapse">fold</button></div><div class="comment">the comment of ${id}</div></div>`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "collapse-all-resolved."));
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
		console.log("  KO  the Collapse All tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page } = app;
		await open();
		const lines = FILE.split("\n");
		const first = lines.findIndex((l) => l.includes("first paragraph")) + 1;
		const second = lines.findIndex((l) => l.includes("second paragraph")) + 1;
		const rows = htmlRows(FILE);
		const rowOf = (line) => rows.findIndex((r) => r.after.start === line);
		await page(
			THREADS([
				{ row: rowOf(first), side: "right", line: first, html: THREAD("R", true) },
				{ row: rowOf(second), side: "right", line: second, html: THREAD("U", false) },
			]),
		);
		await page(wait(`document.querySelector('.thread[data-id="R"]') && document.querySelector('.thread[data-id="U"]')`));
		const shown = (id) => page(`return document.querySelector('.thread[data-id="${id}"] .comment').getClientRects().length > 0;`);
		await page(`document.querySelector('.thread[data-id="R"] .resolved-line').click(); ${SETTLE}`);
		check("the resolved thread opens from its resolved line", await shown("R"), true);
		await page(`collapseAll(); ${SETTLE}`);
		check("Collapse All folds the opened resolved thread", await shown("R"), false);
		check("and keeps its resolved line", await page(`return document.querySelector('.thread[data-id="R"] .resolved-line').getClientRects().length > 0;`), true);
		check("and folds the unresolved thread", await shown("U"), false);
		await page(`document.querySelector('.thread[data-id="R"] .resolved-line').click(); ${SETTLE}`);
		check("its resolved line still opens it afterwards", await shown("R"), true);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		entry.dispose();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
