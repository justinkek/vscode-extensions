// Checks what a rendered page does with the answers to what the page before
// it sent: VS Code loads a page's html anew when it comes back into view. The
// page is in a hidden window of VS Code's own Electron.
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
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-comes-back."));
	const file = path.join(dir, "page.html");
	fs.writeFileSync(file, pageHtml({ css: (n) => n, title: "a.md", rows, layout: "inline" }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
	let app;
	let timeout;
	try {
		app = await launch(file, {
			locked: () => {
				timeout = setTimeout(() => {
					console.log("  KO  the page-comes-back tests finished within 60 seconds");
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
				{ id: "T1", resolved: false, comments: said.map((body, i) => ({ id: `C${i}`, author: "kim", mine: true, canEdit: true, body, at: "2026-11-01T00:00:00Z", reactions: [] })) },
				said.map((body) => `<p>${body}</p>`),
				Date.now(),
				{ login: "kim" },
			);
		const threads = (said) => message({ type: "threads", enabled: true, canAdd: true, threads: [{ ...at, html: thread(said) }], pending: 0, filter: { resolved: true, unresolved: true } });
		const sent = (type) => page(`return window.__sent.filter((m) => m.type === ${JSON.stringify(type)});`);
		await threads(["Count them"]);

		// Refused before this page was loaded: its answer names a send this page
		// never made
		const error = "GitHub didn't take it: down";
		const boxes = (selector) => page(`return [...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => el.value);`);
		const said = () => page(`return [...document.querySelectorAll("#inline .send-error, #file-comments .send-error")].map((el) => el.textContent);`);
		await message({ type: "refused", id: "q1", error, sent: { type: "reply", thread: "T1", body: "My reply" } });
		check("a refused reply's box opens again with its text and GitHub's message", [await boxes("#inline .reply-box textarea"), await said()], [["My reply"], [error]]);
		await message({ type: "refused", id: "q2", error, sent: { type: "reply", thread: "T1", body: "Another" } });
		check("one written in since has it after what's in it", await boxes("#inline .reply-box textarea"), ["My reply\n\nAnother"]);
		await message({ type: "refused", id: "q3", error, sent: { type: "comment", row: at.row, side: at.side, body: "My comment" } });
		await message({ type: "refused", id: "q4", error, sent: { type: "comment", file: true, body: "On the file" } });
		check("so do a new comment's and a file comment's", [await boxes("#inline .new-comment textarea"), await boxes("#file-comments .new-comment textarea")], [["My comment"], ["On the file"]]);
		await message({ type: "refused", id: "q5", error, sent: { type: "edit", comment: "C0", body: "My edit" } });
		check("and an edit's", await boxes("#inline .comment .body textarea"), ["My edit"]);
		await message({ type: "refused", id: "q6", error, sent: { type: "reply", thread: "T9", body: "Gone" } });
		await message({ type: "refused", id: "q7", error, sent: { type: "comment", side: at.side, body: "No block" } });
		await message({ type: "refused", id: "q7", error, sent: { type: "comment", side: at.side, body: "No block" } });
		check("one whose thread or block is gone goes in the Comment on file box, after what's written there, once", [await boxes("#file-comments .new-comment textarea"), (await said()).length], [["On the file\n\nGone\n\nNo block"], 7]);
		await message({ type: "threads", enabled: true, canAdd: true, threads: [{ ...at, html: thread(["Count them"]).replace('class="thread"', 'class="thread resolved"') }], pending: 0, filter: { resolved: false, unresolved: true } });
		await page(`document.querySelectorAll("#inline .thread textarea").forEach((a) => (a.value = "")); document.body.classList.add("hide-resolved"); document.querySelector("#inline .thread").classList.add("resolved"); return true;`);
		await message({ type: "refused", id: "q8", error, sent: { type: "reply", thread: "T1", body: "Hidden" } });
		check("so does one whose thread Filter Comments hides", (await boxes("#file-comments .new-comment textarea"))[0].endsWith("No block\n\nHidden"), true);
		await page(`document.body.classList.remove("can-add"); return true;`);
		await message({ type: "refused", id: "q9", error, sent: { type: "reply", thread: "T9", body: "Nowhere" } });
		check("each is told as taken, and one with nowhere to go as unplaced", [(await sent("taken")).map((m) => m.id), (await sent("unplaced")).map((m) => m.id)], [["q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8"], ["q9"]]);
		await page(`document.body.classList.add("can-add"); return true;`);

		// An upload's link, its box restored from before the page was loaded
		const holder = "![Uploading shot.png…]()";
		await page(`const a = document.querySelector("#inline .new-comment textarea"); a.value = "See ${holder}"; return true;`);
		await message({ type: "uploaded", id: "u1", name: "shot.png", markdown: "![shot.png](https://x/1)" });
		check("a link uploaded from the page before this one goes in place of its Uploading… text", [await boxes("#inline .new-comment textarea"), (await sent("taken")).pop().id], [["See ![shot.png](https://x/1)"], "u1"]);

		await page(`document.querySelector("#inline .new-comment .post").click(); return true;`);
		const [comment] = await sent("comment");
		check("a send isn't named as one of the page before could be", /^q\w+\.\d+$/.test(comment.request), true);
		const layout = () => page(`return chosen;`);
		await message({ type: "setLayout", value: "sides" });
		check("the layout chosen since is shown, and not sent back", [await layout(), (await sent("layout")).length], ["sides", 0]);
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
