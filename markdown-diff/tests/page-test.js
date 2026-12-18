// A rendered page in the hidden window for a test of its script
const fs = require("fs");
const os = require("os");
const path = require("path");
const { diffMarkdown } = require("../diff");
const { renderRows } = require("../render");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const HEAD = (state) =>
	`<head><script>window.__errors = []; addEventListener("error", (e) => window.__errors.push(e.message)); window.__sent = []; window.__state = ${JSON.stringify(state)}; acquireVsCodeApi = () => ({ postMessage(m) { window.__sent.push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;

// The page of a diff from `before` to `after`, with the page's saved state,
// driven by `steps(page, app)`. render stands in for VS Code's Markdown
// renderer, each block a paragraph unless it says otherwise
const paragraph = async (text) => `<p class="code-line" data-line="0">${text}</p>`;
async function onPage({ before, after, state = {}, options = {}, render = paragraph }, steps) {
	const rows = await renderRows(diffMarkdown(before, after), render);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "on-page."));
	const file = path.join(dir, "page.html");
	fs.writeFileSync(file, pageHtml({ css: (n) => n, title: "a.md", rows, layout: "inline", ...options }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD(state)));
	let app;
	let timeout;
	try {
		app = await launch(file, {
			locked: () => {
				timeout = setTimeout(() => {
					console.log("  KO  the page test finished within 60 seconds");
					(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
				}, 60000);
			},
		});
		await app.open();
		return await steps(app.page, app);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

// Runs the test, saying a thrown error as a failed check
const run = (test) => {
	const check = checker();
	test(check)
		.then(() => check.done())
		.catch((err) => {
			console.log(`  KO  ${err.stack}`);
			process.exit(1);
		});
};

module.exports = { onPage, run };
