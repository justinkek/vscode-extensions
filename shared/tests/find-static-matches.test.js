// Checks that a page's find box keeps its matches as ranges the browser
// doesn't keep up to date as the page changes, so thousands of matches don't
// slow every change to the page, and that counting, stepping and finding again
// after the page changes still work; a page with the box loaded in a hidden
// window of VS Code's own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("../../markdown-diff/tests/page-window");
const { FIND_CSS, findBoxHtml, findScript } = require("../find-box");

const check = checker();
const PARAGRAPHS = 2000;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "find-static-matches-"));
	const file = path.join(dir, "page.html");
	const text = Array.from({ length: PARAGRAPHS }, (_, i) => `<p>needle ${i} needle needle needle needle needle needle needle needle needle</p>`).join("");
	fs.writeFileSync(
		file,
		`<!DOCTYPE html><html><head><meta charset="utf-8"><style>${FIND_CSS}</style></head><body>${findBoxHtml()}<main>${text}</main>
<script>const vscode = { setState() {}, getState() {} }; const findHooks = { root: () => document.querySelector("main"), pinned: () => 0, unfold() {} };
${findScript({ listen: true })}</script></body></html>`,
	);
	let app;
	try {
		app = await launch(file);
		await app.open();
		const { page } = app;
		await page(`window.postMessage({ type: "find", action: "open" }, "*"); await new Promise((r) => setTimeout(r, 50)); findInput.value = "needle"; findInput.dispatchEvent(new Event("input")); return true;`);
		const matches = PARAGRAPHS * 10;
		check("every match is found and counted", await page(`return [found.length, findCount.textContent];`), [matches, `1 of ${matches}`]);
		check("the matches are ranges the browser doesn't keep up to date as the page changes", await page(`return found.every((r) => r instanceof StaticRange);`), true);
		const timing = await page(`const t = performance.now(); const main = document.querySelector("main"); for (let i = 0; i < 300; i++) { const p = document.createElement("div"); p.innerHTML = "<span>added " + i + "</span>"; main.prepend(p); p.remove(); main.prepend(p); } return performance.now() - t;`);
		console.log(`  ..  300 elements added, removed and added again in ${Math.round(timing)} ms with ${matches} matches found`);
		await page(`findRedraw(); return true;`);
		check("found again after the page changed, the count is the same", await page(`return findCount.textContent;`), `1 of ${matches}`);
		await page(`window.postMessage({ type: "find", action: "next" }, "*"); await new Promise((r) => setTimeout(r, 50)); return true;`);
		check("stepping to the next match counts on", await page(`return findCount.textContent;`), `2 of ${matches}`);
		check("the current match is highlighted", await page(`return CSS.highlights.get("find-current").size;`), 1);
	} finally {
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
