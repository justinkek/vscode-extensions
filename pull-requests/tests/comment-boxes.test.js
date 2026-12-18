// Checks that the overview's comment boxes list, nest, undo and colour as the
// rendered Markdown page's do, and that each box that sends closes or empties
// once it's sent, by mouse or Cmd+Enter: the overview's page is loaded in the hidden
// window the Markdown page tests use (see markdown-diff/tests/page-window.js)
// and typed into with real key events. Skipped when VS Code isn't installed.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewPage, overviewBody, timelineHtml } = require("../overview");
const { overviewOf } = require("../source-github");

// A pull request's overview as overviewOf() gives it, with your comment
// and sam's, for the boxes that send
const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000).toISOString();
const said = (id, author, body, mine) => ({ kind: "comment", id, author, body, bodyHtml: `<p>${body}</p>`, at: iso(1), reactions: [], canEdit: mine, canDelete: mine, canReact: true });
const pr = (changes = {}) => {
	const timeline = changes.timeline || [said("IC1", "me", "Looks fine", true), said("IC2", "sam", "Ship it", false)];
	return {
		id: "PR7", number: 7, title: "Checkout total", url: "https://github.com/owner/repo/pull/7", state: "OPEN", conflict: false, created: iso(48),
		checksState: "SUCCESS", reviewDecision: "", mergeState: "CLEAN", methods: ["SQUASH"], headRefId: "REF7", author: "ana", base: "main", head: "feature/cart",
		body: "Totals the cart", bodyHtml: "<p>Totals the cart</p>", canEdit: true, canReact: true, reactions: [], labels: [], reviewers: [], assignees: [], linkedIssues: [], checks: [],
		...changes, timeline, comments: timeline,
	};
};
const drawn = (changes, draft = "") => overviewBody(pr(changes), Date.now(), "feature/cart", { login: "me", draft });

// A review comment's conversation as GitHub sends it, for its reply box
const reviewer = { login: "lee", avatarUrl: "https://avatars/lee" };
const threaded = timelineHtml(
	overviewOf({
		id: "PR7",
		number: 7,
		title: "Cart",
		url: "https://github.com/owner/repo/pull/7",
		state: "OPEN",
		author: { login: "ana", avatarUrl: "https://avatars/ana" },
		timelineItems: {
			pageInfo: { hasNextPage: false },
			nodes: [
				{
					__typename: "PullRequestReview", id: "R1", url: "u", state: "COMMENTED", body: "", bodyHTML: "", submittedAt: iso(1), createdAt: iso(1), author: reviewer, reactionGroups: [],
					comments: { totalCount: 1, nodes: [{ id: "C1", url: "https://github.com/owner/repo/pull/7#discussion_C1", path: "src/total.js", body: "Count the items too", bodyHTML: "<p>Count the items too</p>", createdAt: iso(1), author: reviewer, diffHunk: "@@ -1,2 +1,2 @@\n-a\n+b" }] },
				},
			],
		},
		reviewThreads: { nodes: [{ id: "T1", isResolved: false, isOutdated: false, viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true, line: 1, startLine: null, diffSide: "RIGHT", resolvedBy: null, comments: { nodes: [{ id: "C1" }] } }] },
	}),
	Date.now(),
);

const media = path.join(__dirname, "..", "media");
const html = overviewPage({
	cspSource: "file:",
	nonce: "test",
	style: `file://${media}/overview.css`,
	script: `file://${media}/overview.js`,
	colours: { list: { color: "#ff8800" } },
	body: '<form id="add"><textarea id="text" placeholder="Leave a comment"></textarea><div class="actions"><button type="submit" id="post">Comment</button></div></form>',
})
	.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
	// The page's own script talks to the extension through this
	.replace("<head>", '<head><script>window.acquireVsCodeApi = () => ({ postMessage: (m) => (window.__posted = window.__posted || []).push(m), getState: () => undefined, setState: () => {} });</script>');

check("the overview's page carries the comment boxes' script, for its five kinds of box", /const commentBoxes = "#text, #reviewText, #editBody, .comment-edit textarea, .reply-box textarea"/.test(html), true);
check("and their colours from your theme", html.includes(".md-input .t-list { color: #ff8800 }"), true);

if (!fs.existsSync(BINARY)) {
	console.log("  SKIP  VS Code isn't installed at " + APP);
	check.done();
} else {
	(async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pr-boxes."));
		const file = path.join(dir, "overview.html");
		fs.writeFileSync(file, html);
		let app;
		let timeout;
		const limit = () =>
			(timeout = setTimeout(() => {
				console.log("  KO  the comment box checks finished within 60 seconds");
				(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
			}, 60000));
		try {
			app = await launch(file, { locked: limit });
			const { open, page, type, key, pointer, press } = app;
			await open();
			const value = () => page("return document.getElementById('text').value;");
			const set = (text, at) => page(`const a = document.getElementById("text"); a.focus(); a.value = ${JSON.stringify(text)}; a.setSelectionRange(${at}, ${at});`);
			await page('document.getElementById("text").focus();');
			await type("1. one");
			await key("Enter");
			check("Enter after a numbered item in the overview's box starts the next number", await value(), "1. one\n2. ");
			await type("two");
			await key("Tab");
			check("Tab nests it under the item above, starting at 1", await value(), "1. one\n   1. two");
			await key("Tab", ["shift"]);
			check("Shift+Tab moves it back out, numbered on", await value(), "1. one\n2. two");
			await key("Z", ["meta"]);
			check("and Cmd+Z takes the Shift+Tab back in one step", await value(), "1. one\n   1. two");
			await set("1. one\n   1. two", 16);
			await key("Enter");
			await key("Enter");
			check("Enter on an empty nested item moves it out a level", await value(), "1. one\n   1. two\n2. ");
			await set("plain text", 5);
			await key("Tab");
			check("Tab off a list leaves the text alone", await value(), "plain text");
			{
				// @ suggests the people the extension sent, by login or name,
				// as on the rendered Markdown page: Enter puts in the login
				const listed = () => page(`const m = document.getElementById("mentions"); return !m || m.hidden ? [] : [...m.querySelectorAll("[data-login]")].map((r) => r.dataset.login);`);
				// The list once the box holds `text`, waited for up to 2 seconds
				// rather than read once: under load a read has come back empty
				// (got [] for "and @amy"). If it stays wrong, what the page held
				// is printed, to tell a late keystroke from a lost focus
				const listedOnce = async (text) => {
					const until = Date.now() + 2000;
					let shown = [];
					while (Date.now() < until) {
						if ((await value()) === text && (shown = await listed()).length) return shown;
						await new Promise((r) => setTimeout(r, 25));
					}
					console.log("  the page held " + JSON.stringify(await page(`const a = document.getElementById("text"); const m = document.getElementById("mentions"); return { value: a.value, cursor: a.selectionStart, listHidden: !m || m.hidden, focused: document.activeElement && document.activeElement.id, pageFocused: document.hasFocus() };`)));
					return shown;
				};
				await page(`window.postMessage({ type: "people", people: [{ login: "octo-reviewer", name: "Mona Lovelace" }, { login: "amy", name: "Amy Pond" }] }, "*"); await new Promise((r) => setTimeout(r, 50));`);
				await set("", 0);
				await type("hi @lovel");
				const byName = await listedOnce("hi @lovel");
				await key("Enter");
				const put = await value();
				await type("and @amy");
				const byLogin = await listedOnce("hi @octo-reviewer and @amy");
				await key("Escape");
				check("in the overview, @ suggests people by name, Enter puts in their login, and by login", [byName, put, byLogin, await listed()], [["octo-reviewer"], "hi @octo-reviewer ", ["amy"], []]);
				// The box losing focus closes the list 150ms later. Focus that
				// comes back before then, with a new @ typed, keeps the list open
				await set("", 0);
				await page('const a = document.getElementById("text"); a.blur(); a.focus();');
				await type("@amy");
				await page("await new Promise((r) => setTimeout(r, 250));");
				check("in the overview, a list opened just after the box got its focus back stays open", await listed(), ["amy"]);
				// A word that matches no one sent is asked of the extension, and
				// the people it answers with open the list, each with an avatar
				await key("Escape");
				await set("", 0);
				await type("@octo");
				const askedFor = await page("return (window.__posted || []).filter((m) => m.type === 'mentionQuery').map((m) => m.q);");
				await page(`window.postMessage({ type: "morePeople", q: "octo", people: [{ login: "octo-reviewer", name: "Octo Reviewer", avatar: "https://avatars.githubusercontent.com/u/1" }] }, "*"); await new Promise((r) => setTimeout(r, 50));`);
				const answered = await listedOnce("@octo");
				const avatars = await page(`return [...document.querySelectorAll("#mentions [data-login] img")].map((i) => i.getAttribute("src"));`);
				await key("Enter");
				check("in the overview, a word after @ that matches no one is asked of the repository, and its answer is listed with avatars and put in", [askedFor.includes("octo"), answered, avatars, await value()], [true, ["octo-reviewer"], ["https://avatars.githubusercontent.com/u/1"], "@octo-reviewer "]);
			}
			check(
				"the box gets its coloured copy, with the list number in the theme's colour",
				await page(`const a = document.getElementById("text"); a.focus(); a.value = "1. x"; a.dispatchEvent(new Event("input")); const n = document.querySelector(".md-input .mirror .t-list"); return n && [n.textContent, getComputedStyle(n).color];`),
				["1.", "rgb(255, 136, 0)"],
			);
			{
				// Every box that sends, sent both ways a person does: the mouse
				// on its button, which takes the focus, and Cmd+Enter, which
				// leaves the cursor in the box. The extension answers as it does:
				// its answer, then the page drawn again with what was sent. The
				// box then closes or empties and what was sent shows.
				const sendsFile = path.join(dir, "sends.html");
				const firstBody = '<form id="add"><textarea id="text" placeholder="Leave a comment"></textarea><div class="actions"><button type="submit" id="post">Comment</button></div></form>';
				fs.writeFileSync(sendsFile, html.split(`<div id="page">${firstBody}</div>`).join(`<div id="page">${drawn()}</div>`));
				const lastPosted = () => page("return (window.__posted || []).filter((m) => m.type !== 'reviewDraft' && m.type !== 'boxDraft').pop();");
				const click = async (selector) => {
					const b = await page(`const el = ${selector}; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };`);
					await pointer(b.x - 1, b.y);
					await pointer(b.x, b.y);
					await press(b.x, b.y);
					await page("await new Promise((r) => setTimeout(r, 60));");
				};
				const answer = (reply, body) => page(`window.postMessage({ send: (window.__posted || []).map((m) => m.send).filter(Boolean).at(-1), ...${JSON.stringify(reply)} }, "*"); window.postMessage({ type: "render", html: ${JSON.stringify(body)} }, "*"); await new Promise((r) => setTimeout(r, 100));`);
				const send = async (how, button) => {
					if (how === "Cmd+Enter") await key("Enter", ["meta"]);
					else await click(`document.querySelector(${JSON.stringify(button)})`);
					return lastPosted();
				};
				// While it sends, the button pressed shows it's working and the
				// buttons beside it are off, whether clicked or pressed with
				// Cmd+Enter
				const sending = (button, group) =>
					page(`const b = document.querySelector(${JSON.stringify(button)}); const g = b && b.closest(${JSON.stringify(group)}); return b ? [b.disabled, b.getAttribute("aria-busy") === "true", /…/.test(b.textContent), [...g.querySelectorAll("button[type=submit], .primary, [data-review]")].every((o) => o.disabled)] : "no button";`);
				const conversation = () => page(`return [...document.querySelectorAll(".comment .body")].map((b) => b.textContent.trim());`);
				for (const how of ["Comment clicked", "Cmd+Enter"]) {
					await open(sendsFile);
					await page('document.getElementById("text").focus();');
					await type("New by " + how);
					const sent = await send(how, "#post");
					check(`in the overview, a comment posted with ${how} shows it's sending`, await sending("#post", "form"), [true, true, true, true]);
					await answer({ type: "posted" }, drawn({ timeline: [said("IC1", "me", "Looks fine", true), said("IC2", "sam", "Ship it", false), said("IC3", "me", "New by " + how, true)] }));
					check(
						`in the overview, a comment posted with ${how} empties its box and shows in the conversation`,
						[sent && sent.type, await page('return document.getElementById("text").value;'), (await conversation()).at(-1)],
						["comment", "", "New by " + how],
					);
				}
				for (const how of ["Comment clicked", "Cmd+Enter"]) {
					await open(sendsFile);
					await page('document.getElementById("reviewText").focus();');
					await type("Review by " + how);
					const sent = await send(how, '[data-review="COMMENT"]');
					check(`in the overview, a review sent with ${how} shows it's sending`, await sending('[data-review="COMMENT"]', "section.review"), [true, true, true, true]);
					await answer({ type: "acted" }, drawn({}, ""));
					check(
						`in the overview, a review sent with ${how} empties the review box`,
						[sent && [sent.type, sent.event], await page('return document.getElementById("reviewText").value;')],
						[["review", "COMMENT"], ""],
					);
				}
				for (const how of ["Save clicked", "Cmd+Enter"]) {
					await open(sendsFile);
					await page('document.querySelector(\'.comment[data-id="IC1"] .edit-comment\').click();');
					await page('const a = document.querySelector(".comment-edit textarea"); a.focus(); a.select();');
					await type("Edited by " + how);
					const sent = await send(how, ".save-comment");
					check(`in the overview, a comment edit saved with ${how} shows it's sending`, await sending(".save-comment", ".comment-edit"), [true, true, true, true]);
					await answer({ type: "commentActed", id: "IC1", kind: "editComment" }, drawn({ timeline: [said("IC1", "me", "Edited by " + how, true), said("IC2", "sam", "Ship it", false)] }));
					check(
						`in the overview, a comment edit saved with ${how} closes its box and shows the saved text`,
						[sent && sent.type, await page('return document.querySelectorAll(".comment.editing, .comment-edit").length;'), (await conversation())[0]],
						["editComment", 0, "Edited by " + how],
					);
				}
				{
					// Every box grows with its text, as GitHub's does, whether
					// typed into or filled by the page
					const growsFile = path.join(dir, "grows.html");
					fs.writeFileSync(growsFile, html.split(`<div id="page">${firstBody}</div>`).join(`<div id="page">${drawn()}${threaded}</div>`));
					const fits = (selector) => page(`const a = document.querySelector(${JSON.stringify(selector)}); return [a.scrollHeight <= a.clientHeight + 1, a.offsetHeight > 150];`);
					const lines = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten";
					for (const [name, selector] of [["a conversation's reply box", ".reply-box textarea"], ["the comment box", "#text"], ["the review box", "#reviewText"]]) {
						await open(growsFile);
						await page(`document.querySelector(${JSON.stringify(selector)}).focus();`);
						await type(lines);
						check(`in the overview, ${name} grows to show all ten typed lines`, await fits(selector), [true, true]);
					}
					await open(growsFile);
					await page('document.querySelector(\'.comment[data-id="IC1"] .edit-comment\').click(); await new Promise((r) => setTimeout(r, 60));');
					await page('const a = document.querySelector(".comment-edit textarea"); a.focus(); a.select();');
					await type(lines);
					check("in the overview, a comment's edit box grows to show all ten typed lines", await fits(".comment-edit textarea"), [true, true]);
					await open(growsFile);
					await page(`const a = document.querySelector(".reply-box textarea"); a.focus(); a.value = ${JSON.stringify(lines)}; a.blur(); window.postMessage({ type: "render", html: ${JSON.stringify(drawn() + threaded)} }, "*"); await new Promise((r) => setTimeout(r, 150));`);
					check("in the overview, a reply kept through a redraw is drawn at its full height", await fits(".reply-box textarea"), [true, true]);
				}
				{
					// An open conversation's box offers Resolve Conversation while
					// it is empty, and Reply and Resolve once it has text, as the
					// rendered Markdown page's does
					const resolveFile = path.join(dir, "resolve.html");
					fs.writeFileSync(resolveFile, html.split(`<div id="page">${firstBody}</div>`).join(`<div id="page">${threaded}</div>`));
					const shown = () => page(`return [".resolve-thread", ".reply-resolve"].map((s) => { const b = document.querySelector(".reply-box " + s); return !!b && b.offsetParent !== null; });`);
					await open(resolveFile);
					const empty = await shown();
					await page('document.querySelector(".reply-box textarea").focus();');
					await type("Fixed it");
					const typed = await shown();
					await page(`window.postMessage({ type: "render", html: ${JSON.stringify(threaded)} }, "*"); await new Promise((r) => setTimeout(r, 100));`);
					const redrawn = await shown();
					await click('document.querySelector(".reply-box .reply-resolve")');
					const sent = await lastPosted();
					check(
						"in the overview, a conversation's empty box shows Resolve Conversation, one with text shows Reply and Resolve, also after a redraw, and it sends the reply to be resolved",
						[empty, typed, redrawn, sent && [sent.type, sent.thread, sent.body, sent.resolve]],
						[[true, false], [false, true], [false, true], ["replyThread", "T1", "Fixed it", true]],
					);
				}
				{
					const repliesFile = path.join(dir, "replies.html");
					fs.writeFileSync(repliesFile, html.split(`<div id="page">${firstBody}</div>`).join(`<div id="page">${threaded}</div>`));
					for (const how of ["Reply clicked", "Cmd+Enter"]) {
						await open(repliesFile);
						await page('document.querySelector(".reply-box textarea").focus();');
						await type("Reply by " + how);
						const sent = await send(how, ".reply-box .reply-post");
						check(`in the overview, a reply sent with ${how} shows it's sending`, await sending(".reply-box .reply-post", ".reply-box"), [true, true, true, true]);
						await page(`window.postMessage({ type: "threadActed", send: (window.__posted || []).map((m) => m.send).filter(Boolean).at(-1), thread: ${JSON.stringify(sent && sent.thread)}, kind: "replyThread", error: "GitHub said no" }, "*"); await new Promise((r) => setTimeout(r, 60));`);
						check(
							`in the overview, a reply sent with ${how} and refused gives its buttons back, with the text kept`,
							[sent && sent.type, await page('const b = document.querySelector(".reply-box .reply-post"); return [b.disabled, b.hasAttribute("aria-busy"), b.textContent, document.querySelector(".reply-box textarea").value];')],
							["replyThread", [false, false, "Reply", "Reply by " + how]],
						);
					}
				}
				for (const how of ["Save clicked", "Cmd+Enter"]) {
					await open(sendsFile);
					await page('document.querySelector(".edit-title").click();');
					await page('const a = document.getElementById("editBody"); a.focus(); a.select();');
					await type("Described by " + how);
					const sent = await send(how, "#saveEdit");
					check(`in the overview, a title and description edit saved with ${how} shows it's sending`, await sending("#saveEdit", "#editForm"), [true, true, true, true]);
					await answer({ type: "edited" }, drawn({ body: "Described by " + how, bodyHtml: `<p>Described by ${how}</p>` }));
					check(
						`in the overview, a title and description edit saved with ${how} closes its form and shows the saved description`,
						[sent && sent.type, await page('return [document.getElementById("editForm").hidden, document.querySelector("h1").hidden, document.querySelector(".description .markdown").textContent.trim()];')],
						["editPullRequest", [true, false, "Described by " + how]],
					);
				}
			}
		} catch (err) {
			check("the comment box checks ran", String(err), "");
		} finally {
			clearTimeout(timeout);
			if (app) await app.finish();
			fs.rmSync(dir, { recursive: true, force: true });
		}
		check.done();
	})();
}
