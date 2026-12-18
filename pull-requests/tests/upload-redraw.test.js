// Checks that a file pasted into the overview's comment box while the page is
// drawn again still has its link put in place of "Uploading…": the page in a
// hidden window of VS Code's own Electron, with its real scripts, the paste
// made from a file in the page, never the clipboard.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");
const { launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewPage, overviewBody } = require("../overview");
const media = path.join(__dirname, "..", "media");

const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__posted = window.__posted || []).push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upload-redraw-test-"));
	const overview = { number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", headOid: "abc1234567", author: "ana", body: "", bodyHtml: "<p>The cart.</p>", timeline: [], checks: [], reviewers: [], assignees: [], labels: [], issues: [] };
	const file = path.join(dir, "overview.html");
	const html = overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, body: overviewBody(overview, Date.now(), "main", {}) });
	fs.writeFileSync(file, html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));

	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the upload test finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file);
		const { open, page } = app;
		await open(file);
		await page(`await new Promise((r) => setTimeout(r, 60));`);
		const paste = `
			const text = document.getElementById("text");
			text.focus();
			text.value = "See ";
			text.setSelectionRange(4, 4);
			const files = new DataTransfer();
			files.items.add(new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" }));
			text.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true, cancelable: true }));
			for (let n = 0; n < 50 && !(window.__posted || []).some((m) => m.type === "upload"); n++) await new Promise((r) => setTimeout(r, 20));
			return (window.__posted || []).filter((m) => m.type === "upload").map((m) => m.id);
		`;
		const [id] = await page(paste);
		check("pasting a file asks the extension to upload it, with Uploading… in its place", [!!id, await page(`return document.getElementById("text").value;`)], [true, "See ![Uploading shot.png…]()"]);
		await page(`window.postMessage({ type: "render", html: document.getElementById("page").innerHTML }, "*"); await new Promise((r) => setTimeout(r, 60));`);
		await page(`window.postMessage({ type: "uploaded", id: ${JSON.stringify(id)}, markdown: "![shot.png](https://github.com/user-attachments/assets/1)" }, "*"); await new Promise((r) => setTimeout(r, 60));`);
		check(
			"the page drawn again while it uploads still gets the link in place of Uploading…",
			await page(`return document.getElementById("text").value;`),
			"See ![shot.png](https://github.com/user-attachments/assets/1)",
		);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
