// Checks that a comment box's send buttons are off while a file pasted into
// it uploads, as github.com turns its Comment button off: greyed, never
// hidden, Cmd+Enter sending nothing, through the page being drawn again and
// through a send's own answer, and back once every upload in the box has its
// answer. The page is loaded in a hidden window of VS Code's own Electron,
// with its real script, each paste made from a file in the page, never the
// clipboard.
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
		nodes: [{ __typename: "PullRequestReview", id: "R1", url: "u", state: "COMMENTED", body: "", bodyHTML: "", submittedAt: comment.createdAt, createdAt: comment.createdAt, author: comment.author, reactionGroups: [], comments: { totalCount: 1, nodes: [comment] } }],
	},
	reviewThreads: {
		nodes: [{ id: "T1", isResolved: false, isOutdated: false, viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true, line: 2, startLine: null, diffSide: "RIGHT", resolvedBy: null, comments: { nodes: [{ id: "C1" }] } }],
	},
};
const body = overviewBody(overviewOf(node), Date.now(), "main", { login: "bo" });
const pageOf = (opts) => overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, ...opts });

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upload-holds-send-test-"));
	let app;
	let timeout;
	const limit = () =>
		(timeout = setTimeout(() => {
			console.log("  KO  the upload hold tests finished within 60 seconds");
			(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
		}, 60000));
	try {
		const shown = file(dir, "overview.html", pageOf({ body }));
		app = await launch(shown, { locked: limit });
		const { open, page, resize } = app;
		await resize(800, 900);
		await open(shown);
		const wait = (ms = 80) => page(`await new Promise((r) => setTimeout(r, ${ms})); return true;`);
		const post = (msg) => page(`window.postMessage(${JSON.stringify(msg)}, "*"); return true;`);
		const lastSend = () => page(`return (window.__posted || []).map((m) => m.send).filter(Boolean).at(-1);`);
		const redraw = () => post({ type: "render", html: body });
		const cmdEnter = (selector) => page(`const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })); return true;`);
		const off = (selector) => page(`const b = document.querySelector(${JSON.stringify(selector)}); return b ? [b.disabled, getComputedStyle(b).display !== "none" && !b.hidden] : null;`);
		const sent = (type) => page(`return (window.__posted || []).filter((m) => m.type === ${JSON.stringify(type)}).length;`);
		const paste = async (selector, name) => {
			const before = await sent("upload");
			await page(`
				const area = document.querySelector(${JSON.stringify(selector)});
				area.focus();
				area.setSelectionRange(area.value.length, area.value.length);
				const files = new DataTransfer();
				files.items.add(new File([new Uint8Array([1, 2, 3])], ${JSON.stringify(name)}, { type: "image/png" }));
				area.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true, cancelable: true }));
				for (let n = 0; n < 50 && (window.__posted || []).filter((m) => m.type === "upload").length <= ${before}; n++) await new Promise((r) => setTimeout(r, 20));
				return true;
			`);
			return page(`return (window.__posted || []).filter((m) => m.type === "upload").at(-1).id;`);
		};
		const uploaded = async (id, name) => {
			await post({ type: "uploaded", id, markdown: `![${name}](https://github.com/user-attachments/assets/${name})` });
			await wait();
		};
		await wait();

		// The comment box at the foot of the page, two files at once
		await page(`document.getElementById("text").value = "See "; return true;`);
		const first = await paste("#text", "one.png");
		await wait();
		check("a file uploading into the comment box turns Comment off, greyed and still shown", await off("#post"), [true, true]);
		check("while the review box's buttons, with no upload, stay on", await off('[data-review="COMMENT"]'), [false, true]);
		await cmdEnter("#text");
		await wait();
		check("Cmd+Enter while it uploads sends no comment", await sent("comment"), 0);
		const second = await paste("#text", "two.png");
		await redraw();
		await wait();
		check("the page drawn again while it uploads keeps Comment off", await off("#post"), [true, true]);
		await uploaded(first, "one.png");
		check("one upload answered, with another still going, keeps Comment off", await off("#post"), [true, true]);
		await uploaded(second, "two.png");
		check("every upload answered gives Comment back", await off("#post"), [false, true]);
		check("with both links in place of Uploading…", await page(`return document.getElementById("text").value;`), "See ![one.png](https://github.com/user-attachments/assets/one.png)![two.png](https://github.com/user-attachments/assets/two.png)");
		await cmdEnter("#text");
		await wait();
		check("and Cmd+Enter then sends the comment once", await sent("comment"), 1);
		await post({ type: "posted", send: await lastSend() });
		await wait();

		// A conversation's reply box, its upload failing
		const reply = '.thread[data-thread="T1"] .reply-box';
		await page(`const area = document.querySelector(${JSON.stringify(reply + " textarea")}); area.value = "Done "; area.dispatchEvent(new Event("input", { bubbles: true })); return true;`);
		const shot = await paste(reply + " textarea", "shot.png");
		await wait();
		check("a file uploading into a reply box turns Reply and Reply and Resolve off", [await off(reply + " .reply-post"), await off(reply + " .reply-resolve")], [[true, true], [true, true]]);
		await cmdEnter(reply + " textarea");
		await wait();
		check("Cmd+Enter in the reply box while it uploads sends no reply", await sent("replyThread"), 0);
		await post({ type: "uploaded", id: shot, markdown: "", error: "GitHub said no" });
		await wait();
		check("a failed upload gives Reply back too", [await off(reply + " .reply-post"), await off(reply + " .reply-resolve")], [[false, true], [false, true]]);

		// The review box sending, then a file pasted into it: the send's answer
		// leaves its buttons off until the upload is answered too
		await page(`document.getElementById("reviewText").value = "Nice "; return true;`);
		await cmdEnter("#reviewText");
		await wait();
		const review = await lastSend();
		const late = await paste("#reviewText", "late.png");
		await wait();
		await post({ type: "acted", box: "review", keep: true, send: review });
		await wait();
		check("a review's answer while a file still uploads into its box leaves the review buttons off", [await off('[data-review="COMMENT"]'), await off('[data-review="APPROVE"]')], [[true, true], [true, true]]);
		await uploaded(late, "late.png");
		check("the upload's answer then gives them back", [await off('[data-review="COMMENT"]'), await off('[data-review="APPROVE"]')], [[false, true], [false, true]]);
	} catch (err) {
		check("the upload hold tests ran", err.stack, undefined);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	await settle();
	check.done();
})();
