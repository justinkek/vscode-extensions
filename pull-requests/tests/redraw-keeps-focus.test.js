// Checks that the overview drawn again leaves the focus where it was: in the
// find box or nowhere while a comment is being edited, rather than in the
// edit. The page in a hidden window of VS Code's own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewPage, overviewBody } = require("../overview");
const media = path.join(__dirname, "..", "media");
const at = new Date().toISOString();

const comment = (id, more) => ({ kind: "comment", id, author: "me", body: "Looks fine", bodyHtml: "<p>Looks fine</p>", at, reactions: [], canEdit: true, ...more });
const overview = { id: "PR9", number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", head: "feature/cart", headOid: "abc1234567", author: "ana", body: "Old text", bodyHtml: "<p>Old text</p>", timeline: [comment("IC1"), comment("IC2", { minimized: "outdated" })], checks: [], reviewers: [], assignees: [], labels: [], issues: [], reactions: [], mergeState: "CLEAN", deployments: [{ environment: "preview", state: "SUCCESS", at, url: "https://example.com" }] };

(async () => {
	if (!fs.existsSync(BINARY)) {
		console.log("  SKIP  VS Code isn't installed at " + APP);
		return check.done();
	}
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "redraw-keeps-focus-"));
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the page checks finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		const body = overviewBody(overview, Date.now(), "main", { login: "me" });
		const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage() {}, setState() {}, getState() {} });</script>`;
		const out = path.join(root, "page.html");
		fs.writeFileSync(out, overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, body }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
		app = await launch(out);
		const { open, page } = app;
		await open(out);
		const render = () => page(`window.postMessage({ type: "render", html: ${JSON.stringify(body)} }, "*"); await new Promise((r) => setTimeout(r, 150)); return true;`);
		const focused = () => page(`const a = document.activeElement; return a.closest("#find") ? "find" : a.closest(".comment-edit") ? "edit" : a.tagName;`);
		await page(`document.querySelector('.comment[data-id="IC1"] .edit-comment').click(); await new Promise((r) => setTimeout(r, 150)); return true;`);
		check("Edit puts the cursor in the comment", await focused(), "edit");
		await render();
		check("a redraw while you type in it leaves the cursor there", await focused(), "edit");
		await page(`const t = document.getElementById("text"); t.value = "A thought"; t.dispatchEvent(new Event("input", { bubbles: true })); window.postMessage({ type: "find", action: "open" }, "*"); await new Promise((r) => setTimeout(r, 150)); document.querySelector("#find input").focus(); return true;`);
		await render();
		check("a redraw while you type in the find box leaves the cursor in the find box", await focused(), "find");
		await page(`document.activeElement.blur(); return true;`);
		await render();
		check("a redraw while you read doesn't move the focus into the edit, which stays open", [await focused(), await page(`return !!document.querySelector(".comment-edit");`)], ["BODY", true]);
		check("the edit is coloured as it was", await page(`return !!document.querySelector(".comment-edit .md-input");`), true);
	} catch (err) {
		check("the checks ran", err.stack, undefined);
	}
	clearTimeout(timeout);
	if (app) await app.finish();
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
