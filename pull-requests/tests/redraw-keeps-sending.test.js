// Checks that the overview drawn again while GitHub is still answering a
// send keeps that send's buttons off: the comment box, a conversation's
// reply box and the review box each say they're working through the redraw,
// Cmd+Enter in them sends nothing a second time, and GitHub's answer gives
// the buttons back. The page is loaded in a hidden window of VS Code's own
// Electron, with its real script.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");
const { launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewOf } = require("../source-github");
const { overviewPage, overviewBody } = require("../overview");
const media = path.join(__dirname, "..", "media");

const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__posted = window.__posted || []).push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const file = (dir, name, html) => {
	const out = path.join(dir, name);
	fs.writeFileSync(out, html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
	return out;
};

const at = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString();
const user = (login) => ({ login, avatarUrl: "" });
const comment = { id: "C1", url: "https://github.com/owner/repo/pull/7#discussion_C1", path: "src/total.js", body: "Count the items too", bodyHTML: "<p>Count the items too</p>", createdAt: at(60), author: user("lee"), diffHunk: "@@ -1,2 +1,2 @@\n-a\n+b" };
const node = {
	id: "PR7",
	number: 7,
	title: "Cart",
	url: "https://github.com/owner/repo/pull/7",
	state: "OPEN",
	author: user("ana"),
	timelineItems: {
		pageInfo: { hasNextPage: false },
		nodes: [{ __typename: "PullRequestReview", id: "R1", url: "u", state: "COMMENTED", body: "", bodyHTML: "", submittedAt: comment.createdAt, createdAt: comment.createdAt, author: comment.author, reactionGroups: [], comments: { totalCount: 1, nodes: [comment] } },
			{ __typename: "IssueComment", id: "IC1", databaseId: 1, url: "u", body: "Mine", bodyHTML: "<p>Mine</p>", createdAt: at(30), author: user("bo"), viewerCanUpdate: true, viewerCanDelete: true, viewerCanReact: true, reactionGroups: [] },
		],
	},
	reviewThreads: {
		nodes: [{ id: "T1", isResolved: false, isOutdated: false, viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true, line: 2, startLine: null, diffSide: "RIGHT", resolvedBy: null, comments: { nodes: [{ id: "C1" }] } }],
	},
};
const body = overviewBody(overviewOf(node), Date.now(), "main", { login: "bo" });
const pageOf = (opts) => overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, ...opts });

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redraw-keeps-sending-test-"));
	let app;
	let timeout;
	const limit = () =>
		(timeout = setTimeout(() => {
			console.log("  KO  the redraw tests finished within 60 seconds");
			(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
		}, 60000));
	try {
		const shown = file(dir, "overview.html", pageOf({ body }));
		app = await launch(shown, { locked: limit });
		const { open, page, resize } = app;
		await resize(800, 900);
		await open(shown);
		const wait = (ms = 80) => page(`await new Promise((r) => setTimeout(r, ${ms})); return true;`);
		const answer = (msg) => page(`window.postMessage({ send: (window.__posted || []).map((m) => m.send).filter(Boolean).at(-1), ...${JSON.stringify(msg)} }, "*"); return true;`);
		const redraw = () => answer({ type: "render", html: body });
		const cmdEnter = (selector) => page(`const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })); return true;`);
		const state = (selector) => page(`const b = document.querySelector(${JSON.stringify(selector)}); return b ? [b.textContent, b.disabled] : null;`);
		const sent = (type) => page(`return (window.__posted || []).filter((m) => m.type === ${JSON.stringify(type)}).length;`);
		await wait();

		// The comment box at the foot of the page
		await page(`document.getElementById("text").value = "Looks good"; return true;`);
		await cmdEnter("#text");
		await wait();
		await redraw();
		await wait();
		check("a redraw while the comment is sending keeps Comment saying Posting… and off", await state("#post"), ["Posting…", true]);
		await cmdEnter("#text");
		await wait();
		check("and Cmd+Enter again sends no second comment", await sent("comment"), 1);
		await answer({ type: "posted" });
		await wait();
		check("GitHub's answer gives Comment back", await state("#post"), ["Comment", false]);

		// A conversation's reply box
		const reply = '.thread[data-thread="T1"] .reply-box';
		await page(`const area = document.querySelector(${JSON.stringify(reply + " textarea")}); area.value = "Done"; area.dispatchEvent(new Event("input", { bubbles: true })); return true;`);
		await cmdEnter(reply + " textarea");
		await wait();
		await redraw();
		await wait();
		check("a redraw while a reply is sending keeps Reply saying Replying… and off", await state(reply + " .reply-post"), ["Replying…", true]);
		await cmdEnter(reply + " textarea");
		await wait();
		check("and Cmd+Enter again sends no second reply", await sent("replyThread"), 1);
		await answer({ type: "threadActed", thread: "T1", kind: "replyThread" });
		await wait();
		check("GitHub's answer gives Reply back", await state(reply + " .reply-post"), ["Reply", false]);

		// The review box
		await page(`document.getElementById("reviewText").value = "Nice"; return true;`);
		await cmdEnter("#reviewText");
		await wait();
		await redraw();
		await wait();
		check("a redraw while a review is sending keeps Comment saying Commenting… and the others off", [await state('[data-review="COMMENT"]'), await state('[data-review="APPROVE"]')], [["Commenting…", true], ["Approve", true]]);
		await cmdEnter("#reviewText");
		await wait();
		check("and Cmd+Enter again sends no second review", await sent("review"), 1);
		await answer({ type: "acted", box: "review" });
		await wait();
		check("GitHub's answer gives the review buttons back", [await state('[data-review="COMMENT"]'), await state('[data-review="APPROVE"]')], [["Comment", false], ["Approve", false]]);

		// A comment's edit and a reaction to it, sent at once: each answer gives
		// back only its own send's buttons
		const mine = '.comment[data-id="IC1"]';
		await page(`document.querySelector(${JSON.stringify(mine + " .edit-comment")}).click(); return true;`);
		await wait();
		await page(`document.querySelector(${JSON.stringify(mine + " .comment-edit textarea")}).value = "Mine, changed"; document.querySelector(${JSON.stringify(mine + " .save-comment")}).click(); return true;`);
		await wait();
		await page(`document.querySelector(${JSON.stringify(mine + ' [data-react="HEART"]')}).click(); return true;`);
		await wait();
		const sendOf = (type) => page(`return (window.__posted || []).filter((m) => m.type === ${JSON.stringify(type)}).at(-1);`);
		const reacted = await sendOf("react");
		const saved = await sendOf("editComment");
		check("the edit and the reaction are each sent once, with sends of their own", [!!saved, !!reacted, saved && reacted && saved.send !== reacted.send], [true, true, true]);
		await answer({ type: "commentActed", subject: reacted.subject, kind: "react", send: reacted.send });
		await wait();
		check("the reaction's answer leaves Save saying Saving… and off", await state(mine + " .save-comment"), ["Saving…", true]);
		check("and gives the reactions back", await page(`return document.querySelector(${JSON.stringify(mine + ' [data-react="HEART"]')}).disabled;`), false);
		await answer({ type: "commentActed", id: "IC1", kind: "editComment", error: "GitHub said no", send: saved.send });
		await wait();
		check("the edit's own answer gives Save back", await state(mine + " .save-comment"), ["Save", false]);
	} catch (err) {
		check("the redraw tests ran", err.stack, undefined);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	await settle();
	check.done();
})();
