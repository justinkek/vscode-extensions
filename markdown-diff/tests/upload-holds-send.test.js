// Checks that on the rendered Markdown page a thread's reply buttons are off
// while a file pasted into its reply box uploads: greyed, never hidden,
// Cmd+Enter sending nothing, through the threads being drawn again with the
// box's text kept, and back once the upload has its answer. The page is in a
// hidden window of VS Code's own Electron, the paste made from a file in the
// page, never the clipboard.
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

const BEFORE = "Intro.\n\nThe cart.";
const AFTER = "Intro.\n\nThe cart, counted.";
const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>window.__sent = []; acquireVsCodeApi = () => ({ postMessage(m) { window.__sent.push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;

(async () => {
	const rows = await renderRows(diffMarkdown(BEFORE, AFTER), async (text) => `<p>${text}</p>`);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upload-holds-send."));
	const file = path.join(dir, "page.html");
	fs.writeFileSync(file, pageHtml({ css: (n) => n, title: "a.md", rows, layout: "inline" }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the upload hold tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page } = app;
		await open();
		const wait = (ms = 150) => page(`await new Promise((r) => setTimeout(r, ${ms})); return true;`);
		const at = await page(`const p = [...document.querySelectorAll("#inline .part[data-row]")].at(-1); return { row: Number(p.dataset.row), side: p.dataset.commentSide };`);
		const html = threadHtml({ id: "T1", resolved: false, comments: [{ id: "C1", author: "amy", body: "Count them", at: new Date().toISOString(), reactions: [] }] }, ["<p>Count them</p>"], Date.now(), { login: "kim" });
		const threads = () => page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify([{ ...at, html }])}, pending: 0, filter: { resolved: true, unresolved: true } }, "*"); return true;`);
		await threads();
		await page(`for (let i = 0; i < 50 && !document.querySelector("#inline .thread .reply-box textarea"); i++) await new Promise((r) => setTimeout(r, 100)); return true;`);
		const BOX = "#inline .thread .reply-box";
		const off = (selector) => page(`const b = document.querySelector(${JSON.stringify(BOX + " " + selector)}); return [b.disabled, getComputedStyle(b).display !== "none"];`);
		const replies = () => page(`return window.__sent.filter((m) => m.type === "reply").length;`);
		const value = () => page(`return document.querySelector(${JSON.stringify(BOX + " textarea")}).value;`);
		await page(`
			const area = document.querySelector(${JSON.stringify(BOX + " textarea")});
			area.focus();
			area.value = "Done ";
			area.setSelectionRange(5, 5);
			area.dispatchEvent(new Event("input", { bubbles: true }));
			const files = new DataTransfer();
			files.items.add(new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" }));
			area.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true, cancelable: true }));
			for (let n = 0; n < 50 && !window.__sent.some((m) => m.type === "upload"); n++) await new Promise((r) => setTimeout(r, 20));
			return true;
		`);
		const id = await page(`return window.__sent.find((m) => m.type === "upload").id;`);
		await wait();
		check("a file uploading into a reply box turns Reply off, greyed and still shown", await off(".reply"), [true, true]);
		check("and Reply and Resolve", await off(".reply-resolve"), [true, true]);
		await page(`const area = document.querySelector(${JSON.stringify(BOX + " textarea")}); area.focus(); area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })); return true;`);
		await wait();
		check("Cmd+Enter while it uploads sends no reply", await replies(), 0);
		await threads();
		await wait();
		check("the threads drawn again while it uploads keep the box's text and Reply off", [await value(), await off(".reply")], ["Done ![Uploading shot.png…]()", [true, true]]);
		await page(`window.postMessage({ type: "uploaded", id: ${JSON.stringify(id)}, markdown: "![shot.png](https://github.com/user-attachments/assets/1)" }, "*"); return true;`);
		await wait();
		check("the upload's answer gives Reply back, with the link in place of Uploading…", [await off(".reply"), await value()], [[false, true], "Done ![shot.png](https://github.com/user-attachments/assets/1)"]);
	} catch (err) {
		check("the upload hold tests ran", err.stack, undefined);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
