// Checks that switching a rendered diff between side by side and inline keeps
// the text you were reading at the top of the screen, rather than jumping to
// a change, and that a page at its very top stays there. The page is in a
// hidden window of VS Code's own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { diffMarkdown } = require("../diff");
const { renderRows } = require("../render");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();
const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__sent = window.__sent || []).push(m) }, setState() {}, getState() {} });</script>`;

(async () => {
	const lines = Array.from({ length: 200 }, (_, i) => `Paragraph ${i} about stores.`);
	const after = lines.map((l, i) => (i % 3 === 0 ? l.replace("stores", "shops") : l));
	const rows = await renderRows(diffMarkdown(lines.join("\n\n"), after.join("\n\n")), async (text) => `<p>${text}</p>`);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "layout-keeps-place."));
	const file = path.join(dir, "page.html");
	fs.writeFileSync(file, pageHtml({ css: (n) => n, title: "a.md", rows, layout: "sides" }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
	let app;
	let timeout;
	try {
		app = await launch(file, {
			locked: () => {
				timeout = setTimeout(() => {
					console.log("  KO  the layout tests finished within 60 seconds");
					(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
				}, 60000);
			},
		});
		await app.open();
		const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
		// The first block starting on the screen, and how far down it starts
		const atTop = () =>
			app.page(`
				const box = document.getElementById(document.body.classList.contains("inline") ? "inline" : "sides");
				for (const part of box.querySelectorAll(".part[data-row]:not(.empty)")) {
					const r = part.getBoundingClientRect();
					if (r.height && r.top >= 0) return { text: part.dataset.row, top: Math.round(r.top), y: Math.round(scrollY) };
				}
				return null;
			`);
		await app.page(`scrollTo(0, 0); const p = [...document.querySelectorAll("#sides .part[data-row]")].find((el) => el.textContent.includes("Paragraph 120 ")); scrollBy(0, p.getBoundingClientRect().top - 30); return true;`);
		await sleep(100);
		const before = await atTop();
		await app.page(`window.postMessage({ type: "toggleLayout" }, "*"); return true;`);
		await sleep(200);
		const inline = await atTop();
		check("switching to inline keeps the paragraph you were reading at the top", [inline.text, Math.abs(inline.top - before.top) <= 2], [before.text, true]);
		await app.page(`window.postMessage({ type: "toggleLayout" }, "*"); return true;`);
		await sleep(200);
		const back = await atTop();
		check("switching back to side by side keeps it there too", [back.text, Math.abs(back.top - before.top) <= 2], [before.text, true]);
		await app.page(`scrollTo(0, 0); window.postMessage({ type: "toggleLayout" }, "*"); return true;`);
		await sleep(200);
		check("a page at its top stays at the top", (await atTop()).y, 0);
		const told = await app.page(`const sent = window.__sent || []; return sent.slice(sent.findIndex((m) => m.type === "layout")).filter((m) => m.type === "change").length`);
		check("switching layout steps to no change", told, 0);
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
