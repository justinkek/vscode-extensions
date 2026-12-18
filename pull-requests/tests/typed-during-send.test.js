// Checks that what's typed in an overview box while its send is on its way is
// kept: the answer takes out of the box, and drops from what's kept for the
// next window, only what was sent.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { Overviews, overviewPage, overviewBody } = require("../overview");
const media = path.join(__dirname, "..", "media");
const KEY = "owner/repo#9";
const at = new Date().toISOString();

const mine = { kind: "comment", id: "IC1", author: "me", body: "Looks fine", bodyHtml: "<p>Looks fine</p>", at, reactions: [], canEdit: true, canDelete: true };
const review = { kind: "review", id: "R1", author: "lee", state: "COMMENTED", body: "", bodyHtml: "", at, reactions: [], comments: [{ id: "C1", author: "lee", path: "a.js", body: "Why", bodyHtml: "<p>Why</p>", at, reactions: [], hunk: "@@ -1 +1 @@\n-a\n+b", conversation: { id: "T1", canReply: true, canResolve: true, line: 1, start: 1 }, replies: [] }] };
const overview = () => ({ id: "PR9", number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", head: "feature/cart", headOid: "abc1234567", author: "ana", body: "Old text", bodyHtml: "<p>Old text</p>", canEdit: true, timeline: [mine, review], comments: [mine], checks: [], reviewers: [], assignees: [], labels: [], issues: [], reactions: [], mergeState: "CLEAN" });

async function extensionSide(root) {
	const context = Object.assign(fakeContext({ globalStorage: root }), { extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(root) });
	let answer;
	const slow = () => new Promise((resolve) => (answer = resolve));
	const source = { repo: "owner/repo", overview: async () => ({ overview: overview() }), addComment: slow, replyToThread: slow, editComment: slow, edit: slow, submitReview: slow };
	let draft = "";
	await new Overviews(context, () => source, () => "main", { draft: () => draft, draftChanged: (n, text) => (draft = text) }).open(9, "Add cart");
	await settle();
	const panel = fake.panels.filter((p) => p.viewType === "pullRequests.overview").pop();
	const kept = (box) => (((context.globalState.get("overviewDrafts") || {})[KEY] || {})[box] || {}).text;
	const cases = [
		["text", { type: "comment", body: "First" }, {}],
		["reply:T1", { type: "replyThread", thread: "T1", body: "First" }, {}],
		["edit:IC1", { type: "editComment", id: "IC1", body: "First" }, {}],
		["description", { type: "editPullRequest", title: "Add cart", body: "First" }, { title: "Add cart" }],
	];
	for (const [box, msg, more] of cases) {
		await panel.receive({ type: "boxDraft", box, text: "First", ...more });
		const sent = panel.receive(msg);
		await settle();
		await panel.receive({ type: "boxDraft", box, text: "First and more", ...more });
		answer({});
		await sent;
		check(`${box}: what was typed while it was sent is still kept once GitHub takes it`, kept(box), box === "text" || box.startsWith("reply:") ? "and more" : "First and more");
	}
	await panel.receive({ type: "boxDraft", box: "text", text: "Another window's" });
	const other = panel.receive({ type: "comment", body: "Mine" });
	await settle();
	answer({});
	await other;
	check("another window's text kept for the same box stays when this one's is sent", kept("text"), "Another window's");
	await panel.receive({ type: "reviewDraft", text: "First" });
	const sent = panel.receive({ type: "review", event: "COMMENT", body: "First" });
	await settle();
	await panel.receive({ type: "reviewDraft", text: "First and more" });
	answer({});
	await sent;
	check("the review box: what was typed while it was sent is still kept", draft, "and more");
}

async function pageSide(root) {
	const body = overviewBody(overview(), Date.now(), "main", { login: "me" });
	const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__posted = window.__posted || []).push(m) }, setState() {}, getState() {} });</script>`;
	const out = path.join(root, "page.html");
	const html = overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, body });
	fs.writeFileSync(out, html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
	const app = await launch(out);
	const timeout = setTimeout(() => {
		console.log("  KO  the page checks finished within 60 seconds");
		app.finish().then(() => process.exit(1));
	}, 60000);
	try {
		const { open, page } = app;
		const js = JSON.stringify;
		const wait = () => page("await new Promise((r) => setTimeout(r, 100)); return true;");
		const type = (selector, text) => page(`const a = document.querySelector(${js(selector)}); a.value = ${js(text)}; a.dispatchEvent(new Event("input", { bubbles: true })); return true;`);
		const click = (selector) => page(`document.querySelector(${js(selector)}).click(); return true;`);
		const send = (message) => page(`window.postMessage(${message}, "*"); await new Promise((r) => setTimeout(r, 100)); return true;`);
		const answered = (kind, message) => send(`{ ...${js(message)}, send: window.__posted.filter((m) => m.type === ${js(kind)}).pop().send }`);
		// The box's text, or null once it's put away
		const left = (box) => page(`const a = document.querySelector(${js(box)}); const f = a && a.closest("form"); return a && !(f && f.hidden) ? a.value : null;`);
		const EDIT = ".comment-edit textarea";
		const cases = [
			["the comment box", "#text", "#post", "comment", { type: "posted" }, "", "and more"],
			["a reply box", ".reply-box textarea", ".reply-post", "replyThread", { type: "threadActed", thread: "T1", kind: "replyThread" }, "", "and more"],
			["the review box", "#reviewText", "[data-review=COMMENT]", "review", { type: "acted", box: "review" }, "", "and more"],
			["a comment's edit", EDIT, ".save-comment", "editComment", { type: "commentActed", id: "IC1", kind: "editComment" }, null, "First and more"],
			["the description", "#editBody", "#saveEdit", "editPullRequest", { type: "edited" }, null, "First and more"],
		];
		for (const [what, box, button, kind, answer, done, more] of cases) {
			for (const text of ["First", "First and more"]) {
				await open(out);
				await wait();
				if (box === EDIT) await click('.comment[data-id="IC1"] .edit-comment');
				if (box === "#editBody") await click(".edit-title");
				await wait();
				await type(box, "First");
				await click(button);
				if (text !== "First") await type(box, text);
				// The review's draft is drawn in by the extension
				if (box !== "#reviewText") await send(js({ type: "render", html: body }));
				await answered(kind, answer);
				if (text === "First") check(`${what} with nothing more typed is done with once GitHub takes it`, await left(box), done);
				else check(`${what} keeps what was typed while it was sent`, await left(box), more);
			}
		}
		check("and an edit kept open begins from what was sent", await page(`document.getElementById("saveEdit").click(); return (window.__posted.filter((m) => m.type === "editPullRequest").pop() || {}).base;`), { title: "Add cart", body: "First" });
	} finally {
		clearTimeout(timeout);
		await app.finish();
	}
}

(async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "typed-during-send-"));
	try {
		await extensionSide(root);
		if (fs.existsSync(BINARY)) await pageSide(root);
		else console.log("  SKIP  VS Code isn't installed at " + APP);
	} catch (err) {
		check("the checks ran", err.stack, undefined);
	}
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
