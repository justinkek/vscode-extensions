// Checks that text typed in the overview's comment, reply, edit and
// description boxes is kept for the next window, put back when the overview
// opens again, and dropped only by Cancel or once GitHub has taken it. The
// extension's side against a stand-in for VS Code, the page in a hidden
// window of VS Code's own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { Overviews, overviewPage, overviewBody } = require("../overview");
const { prune } = require("../prune");
const media = path.join(__dirname, "..", "media");
const KEY = "owner/repo#9";
const at = new Date().toISOString();

const mine = { kind: "comment", id: "IC1", author: "me", body: "Looks fine", bodyHtml: "<p>Looks fine</p>", at, reactions: [], canEdit: true, canDelete: true, canReact: true };
const review = { kind: "review", id: "R1", author: "lee", state: "COMMENTED", body: "", bodyHtml: "", at, reactions: [], comments: [{ id: "C1", author: "lee", path: "a.js", body: "Why", bodyHtml: "<p>Why</p>", at, reactions: [], hunk: "@@ -1 +1 @@\n-a\n+b", conversation: { id: "T1", canReply: true, canResolve: true, line: 1, start: 1 }, replies: [] }] };
const overview = () => ({ id: "PR9", number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", head: "feature/cart", headOid: "abc1234567", author: "ana", body: "Old text", bodyHtml: "<p>Old text</p>", canEdit: true, timeline: [mine, review], comments: [mine], checks: [], reviewers: [], assignees: [], labels: [], issues: [], reactions: [], mergeState: "CLEAN" });

async function extensionSide(root) {
	const context = Object.assign(fakeContext({ globalStorage: root }), { extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(root) });
	const answers = {};
	const source = {
		repo: "owner/repo",
		overview: async () => ({ overview: overview() }),
		addComment: async () => answers.next || {},
		replyToThread: async () => answers.next || {},
		resolveThread: async () => answers.resolve || {},
		editComment: async () => answers.next || {},
		deleteComment: async () => answers.next || {},
		edit: async () => answers.next || {},
	};
	const boxes = () => Object.keys((context.globalState.get("overviewDrafts") || {})[KEY] || {}).sort();
	const open = async () => {
		await new Overviews(context, () => source, () => "main", {}).open(9, "Add cart");
		await settle();
		return fake.panels.filter((p) => p.viewType === "pullRequests.overview").pop();
	};
	const panel = await open();
	const sends = [
		["text", { text: "A thought" }, { type: "comment", body: "A thought" }],
		["reply:T1", { text: "Because" }, { type: "replyThread", thread: "T1", body: "Because" }],
		["edit:IC1", { text: "Looks good" }, { type: "editComment", id: "IC1", body: "Looks good" }],
		["description", { text: "New text", title: "Add a cart" }, { type: "editPullRequest", title: "Add a cart", body: "New text" }],
	];
	for (const [box, draft] of sends) await panel.receive({ type: "boxDraft", box, ...draft });
	const again = await open();
	const all = ["description", "edit:IC1", "reply:T1", "text"];
	check("each box's text is kept, and drawn with the page when the overview opens again", [boxes(), all.filter((box) => again.webview.html.includes(`&quot;${box}&quot;`))], [all, all]);
	for (const [box, , msg] of sends) {
		answers.next = { error: "no network" };
		await panel.receive(msg);
		const refused = boxes().includes(box);
		answers.next = {};
		await panel.receive(msg);
		check(`${box}: kept when GitHub refuses it, dropped once GitHub takes it`, [refused, boxes().includes(box)], [true, false]);
	}
	await panel.receive({ type: "boxDraft", box: "reply:T1", text: "Because" });
	answers.resolve = { error: "no" };
	await panel.receive({ type: "replyThread", thread: "T1", body: "Because", resolve: true });
	const told = panel.posted.filter((m) => m.type === "threadActed").pop() || {};
	check("a reply GitHub took is dropped though its conversation wasn't resolved", [boxes(), told.replied, !!told.error], [[], true, true]);
	await panel.receive({ type: "boxDraft", box: "edit:IC1", text: "Half" });
	const kept = boxes();
	await panel.receive({ type: "deleteComment", id: "IC1" });
	check("a deleted comment's draft goes with it", [kept, boxes()], [["edit:IC1"], []]);
	await panel.receive({ type: "boxDraft", box: "text", text: "See ![Uploading shot.png…]() here" });
	const uploading = (await open()).webview.html;
	check("a file that was still uploading isn't put back, and the text around it is", [uploading.includes("Uploading shot.png"), uploading.includes("See  here")], [false, true]);
	await overwrites(panel, source, answers, boxes, () => (context.globalState.get("overviewDrafts") || {})[KEY] || {});
	const day = 24 * 60 * 60 * 1000;
	const last = (days) => ({ [KEY.toLowerCase()]: new Date(Date.now() - days * day).toISOString() });
	await context.globalState.update("pullRequests.lastUsed", last(2));
	await prune(context.globalState, root, { merged: [KEY] });
	const merged = boxes();
	await context.globalState.update("pullRequests.lastUsed", last(40));
	await prune(context.globalState, root, { merged: [KEY] });
	check("a merged pull request's draft stays, and goes once it's 30 days unused", [merged, boxes()], [["text"], []]);
}

// An edit saved over text GitHub changed meanwhile is asked about first
async function overwrites(panel, source, answers, boxes, drafts) {
	const saved = [];
	const asks = [];
	const now = { title: "Add cart", body: "Old text" };
	const comment = { body: "Looks fine" };
	source.currentText = async (id) => (answers.unread ? { error: "no network" } : id === "PR9" ? { ...now } : { ...comment });
	source.edit = async (id, values) => (saved.push(values), {});
	source.editComment = async (id, body) => (saved.push(body), {});
	const base = { title: "Add cart", body: "Old text" };
	const warn = fake.vscode.window.showWarningMessage;
	fake.vscode.window.showWarningMessage = async (question) => (asks.push(question), answers.pick);
	const send = async (msg, pick) => {
		const before = asks.length;
		saved.length = 0;
		answers.pick = pick;
		await panel.receive({ ...msg, send: "s1" });
		await settle();
		const told = panel.posted.filter((m) => m.send === "s1").pop() || {};
		return [asks.length - before, [...saved], (told.error || "").slice(0, 9)];
	};
	const save = (title, body, pick) => send({ type: "editPullRequest", title, body, base }, pick);
	check("an edit of text GitHub hasn't changed is saved without asking", await save("Add cart", "Mine"), [0, [{ title: "Add cart", body: "Mine" }], ""]);
	now.body = "Old\r\ntext";
	base.body = "Old\ntext";
	check("line endings alone aren't a change", await save("Add cart", "Mine"), [0, [{ title: "Add cart", body: "Mine" }], ""]);
	base.body = "Old text";
	now.body = "Theirs";
	await panel.receive({ type: "boxDraft", box: "description", text: "Mine", title: "Add cart", base });
	check("a description GitHub changed meanwhile isn't saved over when the question is put away", await save("Add cart", "Mine"), [1, [], "Not saved"]);
	check("and what's typed, and what it began from, stay", [boxes().includes("description"), drafts().description], [true, { text: "Mine", title: "Add cart", base }]);
	check("Overwrite saves it", await save("Add cart", "Mine", "Overwrite"), [1, [{ title: "Add cart", body: "Mine" }], ""]);
	check("the question names what changed", asks, ["Overwrite the description on GitHub?", "Overwrite the description on GitHub?"]);
	check("a part you didn't change is left as GitHub has it, without asking", await save("Cart", "Old text"), [0, [{ title: "Cart", body: "Theirs" }], ""]);
	check("the same text as GitHub has now asks and saves nothing", await save("Add cart", "Theirs"), [0, [], ""]);
	answers.unread = true;
	check("nothing is saved when GitHub can't be asked", await save("Add cart", "Mine"), [0, [], "GitHub co"]);
	answers.unread = false;
	const edit = (body, pick) => send({ type: "editComment", id: "IC1", body, base: { body: "Looks fine" } }, pick);
	check("a comment GitHub hasn't changed is saved without asking", await edit("Mine"), [0, ["Mine"], ""]);
	comment.body = "Theirs";
	check("a comment changed meanwhile is asked about, and kept or overwritten", [await edit("Mine"), await edit("Mine", "Overwrite")], [[1, [], "Not saved"], [1, ["Mine"], ""]]);
	fake.vscode.window.showWarningMessage = warn;
	delete source.currentText;
}

async function pageSide(root) {
	const body = overviewBody(overview(), Date.now(), "main", { login: "me", draft: "Overall" });
	const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__posted = window.__posted || []).push(m) }, setState() {}, getState() {} });</script>`;
	const write = (name, options) => {
		const out = path.join(root, name);
		const html = overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, ...options });
		fs.writeFileSync(out, html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
		return out;
	};
	const drafts = { text: { text: 'A "thought"' }, "reply:T1": { text: "Because" }, "edit:IC1": { text: "Looks good" }, "edit:GONE": { text: "Lost" }, description: { text: "New text", title: "Add a cart", base: { title: "Before", body: "Before text" } } };
	const typedPage = write("typed.html", { body });
	const keptPage = write("kept.html", { body: "", drafts });
	const app = await launch(typedPage);
	const timeout = setTimeout(() => {
		console.log("  KO  the page checks finished within 60 seconds");
		app.finish().then(() => process.exit(1));
	}, 60000);
	try {
		const { open, page } = app;
		const wait = () => page("await new Promise((r) => setTimeout(r, 100)); return true;");
		const last = (box) => page(`const m = (window.__posted || []).filter((m) => m.type === "boxDraft" && m.box === ${JSON.stringify(box)}).pop(); return m ? [m.text, m.title || ""] : null;`);
		const type = (selector, text) => page(`const a = document.querySelector(${JSON.stringify(selector)}); a.value = ${JSON.stringify(text)}; a.dispatchEvent(new Event("input", { bubbles: true })); return true;`);
		await open(typedPage);
		await wait();
		await type("#text", "A thought");
		await type(".reply-box textarea", "Because");
		await page(`document.querySelector('.comment[data-id="IC1"] .edit-comment').click(); return true;`);
		await wait();
		await type('.comment[data-id="IC1"] .comment-edit textarea', "Looks good");
		await page(`document.querySelector(".edit-title").click(); return true;`);
		await type("#editBody", "New text");
		check("typing in each box tells the extension its text", [await last("text"), await last("reply:T1"), await last("edit:IC1"), await last("description")], [["A thought", ""], ["Because", ""], ["Looks good", ""], ["New text", "Add cart"]]);
		const bases = (box) => page(`return ((window.__posted || []).filter((m) => m.type === "boxDraft" && m.box === ${JSON.stringify(box)}).pop() || {}).base || null;`);
		check("an edit's kept text comes with what the edit began from", [await bases("edit:IC1"), await bases("description")], [{ body: "Looks fine" }, { title: "Add cart", body: "Old text" }]);
		const theirs = overviewBody({ ...overview(), title: "Theirs", body: "Their text", timeline: [{ ...mine, body: "Their comment" }, review] }, Date.now(), "main", { login: "me" });
		await page(`window.postMessage({ type: "render", html: ${JSON.stringify(theirs)} }, "*"); return true;`);
		await wait();
		await page(`document.querySelector(".save-comment").click(); document.getElementById("saveEdit").click(); return true;`);
		const sentBase = (type) => page(`const m = (window.__posted || []).filter((m) => m.type === ${JSON.stringify(type)}).pop(); return m && m.base ? m.base : null;`);
		check("and is still sent with it once the page is drawn again with GitHub's change", [await sentBase("editComment"), await sentBase("editPullRequest")], [{ body: "Looks fine" }, { title: "Add cart", body: "Old text" }]);
		check("the buttons are off while it's checked", await page(`return [document.querySelector(".save-comment").disabled, document.getElementById("saveEdit").disabled];`), [true, true]);
		await page(`for (const m of window.__posted.filter((m) => m.send)) window.postMessage({ type: m.type === "editComment" ? "commentActed" : "edited", kind: m.type, id: m.id, send: m.send, error: "Not saved" }, "*"); return true;`);
		await wait();
		check("a save turned down keeps both edits open, with their buttons on", await page(`return [document.querySelector(".comment-edit textarea").value, document.getElementById("editBody").value, document.querySelector(".save-comment").disabled, document.getElementById("saveEdit").disabled];`), ["Looks good", "New text", false, false]);
		await page(`window.postMessage({ type: "render", html: ${JSON.stringify(body)} }, "*"); return true;`);
		await wait();
		await page(`document.querySelector(".cancel-comment").click(); document.querySelector(".cancel-edit").click(); return true;`);
		check("Cancel drops a comment's edit and the description's", [await last("edit:IC1"), await last("description")], [["", ""], ["", ""]]);
		await page(`window.postMessage({ type: "acted" }, "*"); return true;`);
		await wait();
		check("marking ready or another act that isn't the review leaves the review box's text", await page(`return document.getElementById("reviewText").value;`), "Overall");
		await open(keptPage);
		await wait();
		const shown = () =>
			page(`const v = (s) => (document.querySelector(s) || {}).value || ""; return [v("#text"), v(".reply-box textarea"), document.querySelector(".reply-box").classList.contains("has-text"), v(".comment-edit textarea"), document.getElementById("editForm").hidden, v("#editTitle"), v("#editBody"), document.activeElement === document.body];`);
		const draw = async () => {
			await page(`window.postMessage({ type: "render", html: ${JSON.stringify(body)} }, "*"); return true;`);
			await wait();
		};
		await draw();
		check("each kept text is back in its box once the page is drawn, without taking the focus", await shown(), ['A "thought"', "Because", true, "Looks good", false, "Add a cart", "New text", true]);
		await page(`document.getElementById("saveEdit").click(); return true;`);
		check("a restored edit is sent with what it began from in the window before", await page(`return (window.__posted.filter((m) => m.type === "editPullRequest").pop() || {}).base || null;`), { title: "Before", body: "Before text" });
		await page(`window.postMessage({ type: "posted" }, "*"); const c = document.querySelector(".cancel-comment"); if (c) c.click(); return true;`);
		await wait();
		await draw();
		const after = await shown();
		check("a box sent or cancelled stays empty when the page is drawn again, and the others keep theirs", [after[0], after[3], after[1]], ["", "", "Because"]);
	} finally {
		clearTimeout(timeout);
		await app.finish();
	}
}

(async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "overview-drafts-"));
	try {
		await extensionSide(root);
		if (fs.existsSync(BINARY)) await pageSide(root);
		else console.log("  SKIP  VS Code isn't installed at " + APP);
	} catch (err) {
		check("the draft tests ran", err.stack, undefined);
	}
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
