// Checks that each open Ready or Draft group with none in it shows a drop
// row, which lights up while a pull request is dragged, takes the drop, and
// moves nothing in the list, in a hidden window of VS Code's own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
const { listHtml, pageHtml } = load(path.join(__dirname, ".."), fake.vscode);
const media = path.join(__dirname, "..", "media");
const at = new Date().toISOString();

(async () => {
	if (!fs.existsSync(BINARY)) {
		console.log("  SKIP  VS Code isn't installed at " + APP);
		return check.done();
	}
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "empty-group-drop-"));
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the page checks finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		const pr = (number, extra = {}) => ({ number, title: "Add cart", branch: "b" + number, author: "ana", url: "https://github.com/owner/repo/pull/" + number, created: at, updated: at, ...extra });
		const list = listHtml(
			[
				{ id: "ready", label: "Ready", prs: [pr(1)] },
				{ id: "ready-later", label: "Ready · Later", prs: [] },
				{ id: "draft", label: "Draft", prs: [pr(2, { isDraft: true })] },
				{ id: "draft-later", label: "Draft · Later", prs: [] },
			],
			{ collapsed: ["draft-later"], branch: "b9", login: "me", now: Date.now(), overview: true },
		);
		const html = pageHtml({ cspSource: "", nonce: "n", style: `file://${media}/page.css`, script: `file://${media}/page.js`, keys: `file://${media}/list-keys.js`, list });
		const out = path.join(root, "page.html");
		fs.writeFileSync(out, html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", `<head><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__posted = window.__posted || []).push(m) }, setState() {}, getState() {} });</script>`));
		app = await launch(out);
		const { open, page } = app;
		await open(out);
		// The drop rows shown, with the group each is in and its words
		const rows = () => page(`return [...document.querySelectorAll(".drop-here")].filter((r) => r.getBoundingClientRect().height > 0).map((r) => [r.dataset.group, r.textContent]);`);
		// Where every row of the list sits, to tell whether anything moved
		const layout = () => page(`return [...document.querySelectorAll(".header, .pr, .drop-here")].map((el) => { const r = el.getBoundingClientRect(); return [r.top, r.height]; });`);
		const placeholder = [["ready-later", "No pull requests"]];
		check("with nothing dragged, an open empty Ready or Draft group shows its drop row as a placeholder, and a closed one shows none", await rows(), placeholder);
		const quiet = await page(`return getComputedStyle(document.querySelector(".drop-here")).opacity;`);
		const before = await layout();
		await page(
			`window.__transfer = new DataTransfer(); document.querySelector('.pr[data-number="2"]').dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); document.querySelector('.pr[data-number="2"]').dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: window.__transfer })); await new Promise((r) => setTimeout(r, 20)); return true;`,
		);
		const lit = await page(`return getComputedStyle(document.querySelector(".drop-here")).opacity;`);
		check("starting a drag moves nothing in the list, lights the drop row up, and says what a drop there does: a draft into Ready · Later is marked ready and moved to Later", [await layout(), await rows(), lit !== quiet], [before, [["ready-later", "Drop to mark ready for review and move to Later"]], true]);
		const over = await page(
			`const row = document.querySelector('.drop-here'); const e = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: window.__transfer }); row.dispatchEvent(e); return [e.defaultPrevented, row.classList.contains("drop-into"), [...document.querySelectorAll(".drop-group")].map((g) => g.dataset.group)];`,
		);
		check("the row takes the drop, and it and its whole group are marked while the pointer is over it, with nothing moving", [over, await layout()], [[true, true, ["ready-later"]], before]);
		const overRow = await page(
			`document.querySelector('.pr[data-number="1"] .title').dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: window.__transfer })); return [...document.querySelectorAll(".drop-group")].map((g) => g.dataset.group);`,
		);
		check("over a pull request of another group, that whole group is marked instead", overRow, ["ready"]);
		const dropped = await page(
			`window.__posted = []; const row = document.querySelector('.drop-here'); row.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: window.__transfer })); document.querySelector('.pr[data-number="2"]').dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: window.__transfer })); return window.__posted.filter((m) => m.type === "reorder").map((m) => [m.numbers, m.before, m.group]);`,
		);
		check("dropping on it moves the pull request to the end of that group, as a drop on its heading does", dropped, [[[2], null, "ready-later"]]);
		const after = await page(`return getComputedStyle(document.querySelector(".drop-here")).opacity;`);
		check("once the drag ends the row stays where it was, quiet again, and no group is marked", [await layout(), await rows(), after, await page(`return document.querySelectorAll(".drop-group").length;`)], [before, placeholder, quiet, 0]);
		await page(
			`const b = document.querySelector('.pr[data-number="1"]'); b.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); b.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })); return true;`,
		);
		const readyText = await rows();
		await page(`document.querySelector('.pr[data-number="1"]').dispatchEvent(new DragEvent("dragend", { bubbles: true })); return true;`);
		check("a ready pull request dragged toward Ready · Later only moves to Later", [readyText, await layout()], [[["ready-later", "Drop to move to Later"]], before]);
		// A redraw during the drag takes the dragged block out of the list; its
		// dragend then reaches only the block
		await page(
			`window.__source = document.querySelector('.pr[data-number="2"]'); window.__source.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); window.__source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })); window.__source.remove(); window.__source.dispatchEvent(new DragEvent("dragend", { bubbles: true })); return document.getElementById("list").classList.contains("dragging");`,
		).then((still) => check("a drag whose block a redraw took out of the list still ends when the block's drag does", still, false));
		await open(out);
		// A drag made with the mouse, as Chromium starts one, which drops a drag
		// whose source moves while it starts
		const [from, to] = await page(
			`const centre = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; }; window.__posted = []; return [centre(document.querySelector('.pr[data-number="1"] .title')), centre(document.querySelector('.header[data-group="ready-later"]'))];`,
		);
		const started = await app.dragItem(from[0], from[1], to[0], to[1]);
		const moved = await page(`return window.__posted.filter((m) => m.type === "reorder").map((m) => [m.numbers, m.group]);`);
		check("a pull request dragged with the mouse onto another group's heading starts a drag and lands there", [started, moved, await rows()], [true, [[[1], "ready-later"]], placeholder]);
		// A pull request below an empty group
		const [from2, to2] = await page(
			`const centre = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; }; window.__posted = []; return [centre(document.querySelector('.pr[data-number="2"] .title')), centre(document.querySelector('.header[data-group="ready"]'))];`,
		);
		const started2 = await app.dragItem(from2[0], from2[1], to2[0], to2[1]);
		const moved2 = await page(`return window.__posted.filter((m) => m.type === "reorder").map((m) => [m.numbers, m.group]);`);
		check("a pull request below an empty group drags with the mouse and lands where it's dropped", [started2, moved2, await rows()], [true, [[[2], "ready"]], placeholder]);
	} catch (err) {
		check("the checks ran", err.stack, undefined);
	}
	clearTimeout(timeout);
	if (app) await app.finish();
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
