// Checks that numbering a long rendered page's lines lays the page out a few
// times in all, not once or more a block, which took seconds on a page of a
// thousand blocks. The page is in a hidden window of VS Code's own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { diffMarkdown } = require("../diff");
const { renderRows } = require("../render");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();

const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage() {}, setState() {}, getState() {} });</script>`;

(async () => {
	const lines = Array.from({ length: 200 }, (_, i) => `Paragraph ${i} about stores.`);
	const rows = await renderRows(diffMarkdown(lines.join("\n\n"), lines.map((l, i) => (i % 3 ? l : l.replace("stores", "shops"))).join("\n\n")), async (text) => `<p class="code-line" data-line="0">${text}</p>`);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "numbers-layouts."));
	const file = path.join(dir, "page.html");
	fs.writeFileSync(file, pageHtml({ css: (n) => n, title: "a.md", rows, layout: "sides" }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
	let app;
	let timeout;
	try {
		app = await launch(file, {
			locked: () => {
				timeout = setTimeout(() => {
					console.log("  KO  the numbering tests finished within 60 seconds");
					(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
				}, 60000);
			},
		});
		await app.open();
		// Each time the page is measured after it was changed lays it out again
		const layouts = await app.page(`
			let count = 0;
			let dirty = false;
			const before = CharacterData.prototype.before;
			const remove = Element.prototype.remove;
			const append = Element.prototype.append;
			const measure = Element.prototype.getBoundingClientRect;
			CharacterData.prototype.before = function (...a) { dirty = true; return before.apply(this, a); };
			Element.prototype.remove = function (...a) { dirty = true; return remove.apply(this, a); };
			Element.prototype.append = function (...a) { dirty = true; return append.apply(this, a); };
			Element.prototype.getBoundingClientRect = function () { if (dirty) count++; dirty = false; return measure.call(this); };
			numberLines();
			CharacterData.prototype.before = before;
			Element.prototype.remove = remove;
			Element.prototype.append = append;
			Element.prototype.getBoundingClientRect = measure;
			return count;
		`);
		check(`200 blocks numbered with at most 10 layouts (${layouts})`, layouts <= 10, true);
		const off = await app.page(`
			return [...document.querySelectorAll("#sides .part > .lines")].filter((el) => !el.hidden && el.textContent).filter((el) => {
				const text = el.parentElement.querySelector("p").getBoundingClientRect();
				const number = el.getBoundingClientRect();
				return number.top > text.bottom || number.bottom < text.top;
			}).length;
		`);
		check("each block's number is level with its text", off, 0);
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
