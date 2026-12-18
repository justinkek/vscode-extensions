// Checks that a rendered page opened at a comment's line scrolls to it the
// first time only: the same html loaded again, as VS Code does when the page
// comes back into view, keeps its place and the sections you opened. The page is in a hidden window of
// VS Code's own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { diffMarkdown } = require("../diff");
const { renderRows } = require("../render");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();
const text = Array.from({ length: 200 }, (_, i) => `Paragraph ${i}`).join("\n\n");

(async () => {
	const rows = await renderRows(diffMarkdown(text, text), async (t) => `<p>${t}</p>`);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reveal-once."));
	const file = path.join(dir, "page.html");
	let html = pageHtml({ css: (n) => n, title: "a.md", rows, layout: "inline", file: true, reveal: 301, threads: { type: "threads", enabled: true, canAdd: true, threads: [], pending: 0, filter: { resolved: true, unresolved: true } } });
	// The page with the state VS Code kept for it
	const write = (state) =>
		fs.writeFileSync(
			file,
			html
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", `<head><script>window.__state = ${JSON.stringify(state)}; acquireVsCodeApi = () => ({ postMessage(m) { (window.__sent = window.__sent || []).push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`),
		);
	write(undefined);
	let app;
	let timeout;
	try {
		app = await launch(file, {
			locked: () => {
				timeout = setTimeout(() => {
					console.log("  KO  the reveal-once tests finished within 60 seconds");
					(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
				}, 60000);
			},
		});
		const { open, page } = app;
		const at = async (state) => {
			write(state);
			await open();
			return page(`await new Promise((r) => setTimeout(r, 300)); return [Math.round(scrollY), window.__state];`);
		};
		const [first, state] = await at(undefined);
		check("the first showing scrolls to the line", first > 1000, true);
		check("the same html shown again keeps its place", [(await at({ ...state, scrollY: 400 }))[0], (await at({ ...state, scrollY: 0 }))[0]], [400, 0]);
		check("a page drawn anew for another line scrolls to it", (await at({ ...state, drawn: "another", scrollY: 400 }))[0], first);
		await at({ ...state, scrollY: 400 });
		const message = (msg) => page(`window.postMessage(${JSON.stringify(msg)}, "*"); await new Promise((r) => setTimeout(r, 200)); return Math.round(scrollY);`);
		const part = await page(`const p = document.querySelector('#inline .part[data-row]'); return { row: Number(p.dataset.row), side: p.dataset.commentSide };`);
		const threads = { type: "threads", enabled: true, canAdd: true, pending: 0, filter: { resolved: true, unresolved: true }, threads: [{ ...part, html: '<div class="thread" data-id="T1"><div style="height: 200px"></div></div>' }] };
		check("the threads it had, put back above its place, leave it there", await message({ ...threads, again: true }), 400);
		check("a comment clicked then scrolls to its line", (await message({ type: "reveal", line: 301, side: "right" })) > 1000, true);

		// A diff with folds
		const before = text.replace("Paragraph 5\n", "Old 5\n").replace("Paragraph 100\n", "Old 100\n");
		html = pageHtml({ css: (n) => n, title: "a.md", rows: await renderRows(diffMarkdown(before, text), async (t) => `<p>${t}</p>`), layout: "inline" });
		const folds = () => page(`return document.querySelectorAll("#inline .fold-bar").length;`);
		await at(undefined);
		const closed = await folds();
		await page(`document.querySelector("#inline .fold-bar").click(); document.querySelector("#inline .fold-bar").click(); return true;`);
		const [, kept] = [0, await page(`return window.__state;`)];
		const [place] = await at({ ...kept, scrollY: 1500 });
		check("sections opened stay open when the same html is shown again, and it keeps its place", [closed > 1, await folds(), place], [true, closed - 2, 1500]);
		const step = () => page(`const last = window.__sent.filter((m) => m.type === "change").pop(); return [last.current, last.total];`);
		await message({ type: "next" });
		const stepped = await step();
		await at(await page(`return window.__state;`));
		const back = await step();
		await message({ type: "previous" });
		check("the change stepped to is kept, and the next step goes from it", [stepped, back, await step()], [[2, 2], [2, 2], [1, 2]]);
		await at({ ...kept, step: undefined, scrollY: 1500 });
		await message({ type: "setLayout", value: "sides" });
		check("and none is said to be stepped to when the layout is put back", await step(), [null, 2]);
		await at({ ...kept, drawn: "another", opened: { ...kept.opened, drawn: "another" } });
		check("a page drawn anew starts with them closed", await folds(), closed);
		await at({ ...kept, scrollY: 1500 });
		check("the layout chosen since is put back with the place kept", await message({ type: "setLayout", value: "sides" }), 1500);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
