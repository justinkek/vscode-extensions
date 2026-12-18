// Checks that on the rendered Markdown page the threads drawn again while
// something is still being sent, as another action's answer draws them, leave
// its text and its turned-off buttons alone: refused after that, the text is
// still there to send again. The page is in a hidden window of VS Code's own
// Electron.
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

const HEAD = `<head><script>window.__sent = []; acquireVsCodeApi = () => ({ postMessage(m) { window.__sent.push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;

(async () => {
	const rows = await renderRows(diffMarkdown("Intro.\n\nThe cart.", "Intro.\n\nThe cart, counted."), async (text) => `<p>${text}</p>`);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redraw-keeps-sent-text."));
	const file = path.join(dir, "page.html");
	fs.writeFileSync(file, pageHtml({ css: (n) => n, title: "a.md", rows, layout: "inline" }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
	let app;
	let timeout;
	try {
		app = await launch(file, {
			locked: () => {
				timeout = setTimeout(() => {
					console.log("  KO  the sent text tests finished within 60 seconds");
					(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
				}, 60000);
			},
		});
		const { open, page } = app;
		await open();
		const wait = (ms = 150) => page(`await new Promise((r) => setTimeout(r, ${ms})); return true;`);
		const message = async (msg) => {
			await page(`window.postMessage(${JSON.stringify(msg)}, "*"); return true;`);
			return wait();
		};
		const at = await page(`const p = [...document.querySelectorAll("#inline .part[data-row]")].at(-1); return { row: Number(p.dataset.row), side: p.dataset.commentSide };`);
		const thread = (said) =>
			threadHtml(
				{ id: "T1", resolved: false, comments: said.map((body, i) => ({ id: `C${i}`, author: "kim", mine: true, body, at: "2026-11-01T00:00:00Z", reactions: [] })) },
				said.map((body) => `<p>${body}</p>`),
				Date.now(),
				{ login: "kim" },
			);
		const threads = (said) => message({ type: "threads", enabled: true, canAdd: true, threads: [{ ...at, html: thread(said) }], pending: 0, filter: { resolved: true, unresolved: true } });
		const sent = (type) => page(`return window.__sent.filter((m) => m.type === ${JSON.stringify(type)});`);
		await threads(["Count them"]);

		// A new comment
		await page(`document.querySelector('#inline .part[data-row="${at.row}"] .add').click(); return true;`);
		await page(`const a = document.querySelector("#inline .new-comment textarea"); a.value = "A new one"; a.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("#inline .new-comment .post").click(); return true;`);
		const [comment] = await sent("comment");
		check("Add Comment is sent", comment && comment.body, "A new one");
		await threads(["Count them", "Another"]);
		const box = () => page(`const b = document.querySelector("#inline .new-comment"); return b && [b.querySelector("textarea").value, b.querySelector(".post").disabled];`);
		check("threads drawn again while a new comment is being sent keep its box and its button off", await box(), ["A new one", true]);
		await message({ type: "done", request: comment.request, error: "GitHub didn't take the comment: down" });
		check("refused after that, its text is there to send again", await box(), ["A new one", false]);
		await page(`document.querySelector("#inline .new-comment .post").click(); return true;`);
		await message({ type: "done", request: (await sent("comment"))[1].request });
		await threads(["Count them", "Another"]);
		check("taken by GitHub, its box goes with the threads drawn after it", await box(), null);

		// A reply
		const REPLY = "#inline .thread .reply-box";
		await page(`const a = document.querySelector("${REPLY} textarea"); a.focus(); a.value = "A reply"; a.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("${REPLY} .reply").click(); a.blur(); return true;`);
		const [reply] = await sent("reply");
		await threads(["Count them", "Another", "A third"]);
		const replyBox = () => page(`return [document.querySelector("${REPLY} textarea").value, document.querySelector("${REPLY} .reply").disabled];`);
		check("threads drawn again while a reply is being sent keep its text and Reply off", await replyBox(), ["A reply", true]);
		await page(`document.querySelector("${REPLY} .reply").click(); return true;`);
		check("so it can't be sent twice", (await sent("reply")).length, 1);
		await message({ type: "done", request: reply.request, error: "GitHub didn't take the reply: down" });
		check("refused after that, its text is there to send again", await replyBox(), ["A reply", false]);
		await page(`document.querySelector("${REPLY} .reply").click(); return true;`);
		await message({ type: "done", request: (await sent("reply"))[1].request });
		await threads(["Count them", "Another", "A third", "A reply"]);
		check("taken by GitHub, the thread is drawn with it and the box empty", [await replyBox(), await page(`return document.querySelectorAll("#inline .thread .comment").length;`)], [["", false], 4]);

		// Resolve, which has no text
		await page(`document.querySelector("#inline .thread .resolve").click(); return true;`);
		await threads(["Count them", "Another", "A third", "A reply", "A fifth"]);
		await page(`document.querySelector("#inline .thread .resolve").click(); return true;`);
		check("Resolve still being sent stays off when the threads are drawn again", (await sent("resolve")).length, 1);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
