// Checks that on the rendered Markdown page text typed under a comment on the
// whole file, and in a new one's box, is kept as any other box's is: typing
// there raises no error, saves the other boxes too, and comes back when the
// page is drawn again. The page is in a hidden window of VS Code's own
// Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { diffMarkdown } = require("../diff");
const { renderRows } = require("../render");
const { pageHtml } = require("../page");
const { threadHtml } = require("../../shared/review/thread-html");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();

const HEAD = (state) =>
	`<head><script>window.__errors = []; addEventListener("error", (e) => window.__errors.push(e.message)); window.__state = ${JSON.stringify(state)}; acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;

(async () => {
	const rows = await renderRows(diffMarkdown("Intro.\n\nThe cart.", "Intro.\n\nThe cart, counted."), async (text) => `<p>${text}</p>`);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "file-comment-drafts."));
	const draw = (name, state) => {
		const file = path.join(dir, name);
		fs.writeFileSync(file, pageHtml({ css: (n) => n, title: "a.md", rows, layout: "inline" }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD(state)));
		return file;
	};
	const html = (id) => threadHtml({ id, resolved: false, comments: [{ id: `C-${id}`, author: "amy", body: "Hm", at: "2026-11-01T00:00:00Z", reactions: [] }] }, ["<p>Hm</p>"], Date.now(), { login: "kim" });
	let app;
	let timeout;
	// One page, its threads drawn, then `steps`
	const on = async (file, steps) => {
		app = await launch(file, {
			locked: () => {
				timeout = setTimeout(() => {
					console.log("  KO  the file comment draft tests finished within 60 seconds");
					(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
				}, 60000);
			},
		});
		try {
			await app.open();
			const at = await app.page(`const p = [...document.querySelectorAll("#inline .part[data-row]")].at(-1); return { row: Number(p.dataset.row), side: p.dataset.commentSide };`);
			const threads = [{ ...at, html: html("T1") }, { row: "file", html: html("F1") }];
			await app.page(`window.postMessage(${JSON.stringify({ type: "threads", enabled: true, canAdd: true, threads, pending: 0, filter: { resolved: true, unresolved: true } })}, "*"); await new Promise((r) => setTimeout(r, 200)); return true;`);
			return await steps(app.page);
		} finally {
			clearTimeout(timeout);
			await app.finish();
		}
	};
	const READ = `return [document.querySelector("#inline .thread .reply-box textarea").value, document.querySelector("#file-comments .thread .reply-box textarea").value, document.querySelector("#file-comments .new-comment textarea")?.value];`;
	try {
		const state = await on(draw("first.html", {}), async (page) => {
			await page(`
				const type = (selector, text) => { const a = document.querySelector(selector); a.focus(); a.value = text; a.dispatchEvent(new Event("input", { bubbles: true })); };
				type("#file-comments .thread .reply-box textarea", "On the file");
				type("#inline .thread .reply-box textarea", "On the line");
				document.querySelector("#file-comments .file-comment").click();
				type("#file-comments .new-comment textarea", "A new one");
				return true;
			`);
			check("typing under a comment on the file raises no error", await page(`return window.__errors;`), []);
			return page(`return window.__state;`);
		});
		const seen = await on(draw("again.html", state), (page) => page(READ));
		check("the page drawn again has the line's reply, the file's reply and the new comment on the file", seen, ["On the line", "On the file", "A new one"]);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
