// Checks that Escape in a changed edit of a comment or of the title and
// description asks before what was typed goes, that an unchanged one goes at
// once, and that editing a hidden comment shows it. The extension's question
// against a stand-in for VS Code, the page in a hidden window of VS Code's
// own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { Overviews, overviewPage, overviewBody } = require("../overview");
const media = path.join(__dirname, "..", "media");
const at = new Date().toISOString();
const comment = (id, more) => ({ kind: "comment", id, author: "me", body: `Text of ${id}`, bodyHtml: `<p>Text of ${id}</p>`, at, reactions: [], canEdit: true, ...more });
const overview = { id: "PR9", number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", head: "feature/cart", headOid: "abc1234567", author: "me", canEdit: true, body: "Old text", bodyHtml: "<p>Old text</p>", timeline: [comment("IC1"), comment("IC2", { minimized: "outdated" })], checks: [], reviewers: [], assignees: [], labels: [], issues: [], reactions: [], mergeState: "CLEAN" };

async function extensionSide() {
	const storage = fs.mkdtempSync(path.join(os.tmpdir(), "edit-escape-test-"));
	const context = { extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(storage), subscriptions: [] };
	const source = { repo: "owner/repo", overview: async () => ({ overview }) };
	const overviews = new Overviews(context, () => source, () => "main", {});
	await overviews.open(9, "Add cart");
	const panel = fake.panels.at(-1);
	const asked = [];
	const answers = ["Discard Changes", undefined];
	fake.vscode.window.showWarningMessage = async (question, options, ...buttons) => (asked.push([question, !!(options && options.modal), buttons]), answers.shift());
	const answer = () => panel.posted.filter((m) => m.type === "dropEdit").at(-1);
	panel.receive({ type: "dropEdit", what: "comment", id: "IC1" });
	await settle();
	check("Escape in a changed comment asks, in a dialog, before discarding", asked[0], ["Discard your changes to this comment?", true, ["Discard Changes"]]);
	check("and a yes tells the page to put the edit away", answer(), { type: "dropEdit", what: "comment", id: "IC1", drop: true });
	panel.receive({ type: "dropEdit", what: "description" });
	await settle();
	check("for the description it names the title and description, and a no keeps the edit", [asked[1][0], answer().drop], ["Discard your changes to the title and description?", false]);
	fs.rmSync(storage, { recursive: true, force: true });
}

async function pageSide() {
	if (!fs.existsSync(BINARY)) return console.log("  SKIP  VS Code isn't installed at " + APP);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "edit-escape-page-"));
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the page checks finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		const body = overviewBody(overview, Date.now(), "main", { login: "me" });
		const HEAD = `<head><script>window.__sent = []; acquireVsCodeApi = () => ({ postMessage(m) { window.__sent.push(m); }, setState() {}, getState() {} });</script>`;
		const out = path.join(root, "page.html");
		fs.writeFileSync(out, overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, body }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
		app = await launch(out);
		const { open, page } = app;
		await open(out);
		const wait = `await new Promise((r) => setTimeout(r, 100));`;
		const escape = (selector) => page(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); ${wait} return true;`);
		const asks = () => page(`return window.__sent.filter((m) => m.type === "dropEdit").map((m) => m.what + ":" + (m.id || ""));`);
		const editingIC1 = () => page(`return !!document.querySelector('.comment[data-id="IC1"] .comment-edit');`);
		const openEdit = (id) => page(`document.querySelector('.comment[data-id="${id}"] .edit-comment').click(); ${wait} return true;`);

		await openEdit("IC1");
		await escape('.comment[data-id="IC1"] .comment-edit textarea');
		check("Escape in an unchanged comment edit puts it away without asking", [await editingIC1(), await asks()], [false, []]);
		await openEdit("IC1");
		await page(`const t = document.querySelector('.comment[data-id="IC1"] .comment-edit textarea'); t.value += " more"; t.dispatchEvent(new Event("input", { bubbles: true })); return true;`);
		await escape('.comment[data-id="IC1"] .comment-edit textarea');
		check("in a changed one it asks the extension and keeps the edit meanwhile", [await editingIC1(), await asks()], [true, ["comment:IC1"]]);
		await page(`window.postMessage({ type: "dropEdit", what: "comment", id: "IC1", drop: false }, "*"); ${wait} return true;`);
		check("a no keeps the edit and its text", await page(`const t = document.querySelector('.comment[data-id="IC1"] .comment-edit textarea'); return t && t.value;`), "Text of IC1 more");
		await page(`window.postMessage({ type: "dropEdit", what: "comment", id: "IC1", drop: true }, "*"); ${wait} return true;`);
		check("a yes puts it away", await editingIC1(), false);
		await page(`document.querySelector('.comment[data-id="IC1"] .edit-comment').click(); ${wait} const t = document.querySelector('.comment[data-id="IC1"] .comment-edit textarea'); t.value += " again"; document.querySelector('.comment[data-id="IC1"] .cancel-comment').click(); ${wait} return true;`);
		check("Cancel still puts a changed edit away without asking", [await editingIC1(), (await asks()).length], [false, 1]);

		await page(`document.querySelector(".edit-title").click(); ${wait} return true;`);
		await escape("#editTitle");
		check("Escape in an unchanged title and description edit puts it away without asking", [await page(`return document.getElementById("editForm").hidden;`), (await asks()).length], [true, 1]);
		await page(`document.querySelector(".edit-title").click(); ${wait} document.getElementById("editBody").value = "New text"; return true;`);
		await escape("#editBody");
		check("in a changed one it asks", [await page(`return document.getElementById("editForm").hidden;`), (await asks()).at(-1)], [false, "description:"]);
		await page(`window.postMessage({ type: "dropEdit", what: "description", drop: true }, "*"); ${wait} return true;`);
		check("and a yes puts it away, the text as it was", [await page(`return document.getElementById("editForm").hidden;`), await page(`return document.getElementById("editBody").value;`)], [true, "Old text"]);

		check("a hidden comment starts folded", await page(`return document.querySelector('.comment[data-id="IC2"] details.minimized').open;`), false);
		await openEdit("IC2");
		check("editing it shows it, its edit in sight", await page(`const d = document.querySelector('.comment[data-id="IC2"] details.minimized'); const f = document.querySelector('.comment[data-id="IC2"] .comment-edit'); return [d.open, !!f && f.checkVisibility()];`), [true, true]);
	} catch (err) {
		check("the page checks ran", err.stack, undefined);
	}
	clearTimeout(timeout);
	if (app) await app.finish();
	fs.rmSync(root, { recursive: true, force: true });
}

(async () => {
	await extensionSide();
	await pageSide();
	check.done();
})();
