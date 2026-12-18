// Runs Markdown Diff's command against a stand-in for VS Code: it reads both
// sides of the diff in front, renders each block with VS Code's Markdown
// renderer and shows them on one page, marked by what changed.
const path = require("path");
// A home of the test's own with no Downloads folder, so an export asks where
// to save and never writes to the real Downloads
process.env.HOME = require("fs").mkdtempSync(path.join(require("os").tmpdir(), "markdown-diff-home."));
const { fakeVscode, fakeContext, textDocument, load, manifest, settle, until, checker } = require("../../test-support/fake-vscode");

const check = checker();
// What's asked of the background jobs, which a test runs in its own process
const { Jobs } = require("../../shared/background-jobs");
const jobsAsked = new Set();
const runJob = Jobs.prototype.run;
Jobs.prototype.run = function (job) {
	if (job.params.op) jobsAsked.add(job.params.op);
	return runJob.call(this, job);
};
const pkg = manifest(path.join(__dirname, ".."));

// gh answers from these: the pull request's number and head, its repository,
// its review threads, and every call made
const gh = { calls: [], threads: [], pending: undefined, refuse: undefined, made: 0, resetAt: Math.floor(Date.now() / 60000) * 60000 + 25 * 60000 };
// The limit's shared count, cleared as when it resets
const githubLimit = require("../../shared/github-limit");
const { at } = require("../../shared/ago");
const child_process = {
	execFile: (file, args, options, answer) => {
		gh.calls.push(args);
		// How many of gh's calls GitHub has answered, for a test to say what
		// had come back when something showed
		gh.waiting = (gh.waiting || 0) + 1;
		const done = (...result) => {
			gh.waiting--;
			if (file !== "git") gh.answered = (gh.answered || 0) + 1;
			answer(...result);
		};
		// A GitHub refusal, for the next GraphQL change asked for
		if (gh.refuse && args[1] === "graphql" && !args[3].startsWith("query=query")) {
			const message = gh.refuse;
			gh.refuse = undefined;
			return setImmediate(() => done(new Error("failed"), "", message));
		}
		// GitHub's rate limit used up: every GraphQL call refused, and its count
		// saying it resets at gh.resetAt
		if (gh.rateLimited && args[1] === "graphql")
			return setImmediate(() => done(new Error("failed"), "", "GraphQL: API rate limit already exceeded for user ID 1."));
		if (args[0] === "api" && args[1] === "rate_limit") return setImmediate(() => done(null, `${Math.floor(gh.resetAt / 1000)}\n`, ""));
		let out = "";
		// The pull request's base commit is in this clone, unless it has no base at all
		if (file === "git" && args[0] === "cat-file" && args[2] === "base9^{commit}" && !gh.noBase) return setImmediate(() => done(null, "", ""));
		// docs/a.md is new on the branch, docs/b.md isn't in the pull request
		if (file === "git" && args[0] === "cat-file") return setImmediate(() => done(new Error("missing"), "", ""));
		if (file === "git" && args[0] === "diff-tree") return setImmediate(() => done(null, gh.renames || "", ""));
		// GitHub not answering when the threads are loaded again
		if (gh.failLoad && args[1] === "graphql" && args[3].startsWith("query=query"))
			return setImmediate(() => done(new Error("failed"), "", "rate limited"));
		// A clone with no origin/<base>
		if (file === "git" && args[0] === "merge-base" && gh.noBase) return setImmediate(() => done(new Error("no base"), "", ""));
		// A clone whose origin/<base> shares no commit with the branch, as
		// after its base was rewritten, while the pull request's base commit
		// does, or doesn't either
		if (file === "git" && args[0] === "merge-base" && gh.unrelatedBase && (args[1].startsWith("origin/") || gh.unrelatedBase === "both"))
			return setImmediate(() => done(new Error(""), "", ""));
		// The file at the pull request's head, which a test gives as atHead,
		// else one git can't read
		if (file === "git" && args[0] === "show" && args[1].startsWith(`${gh.head || "abc123"}:`)) {
			if (gh.atHead === undefined) return setImmediate(() => done(new Error("missing"), "", ""));
			out = gh.atHead;
		}
		// A file at an old commit, for Markdown Diff's own addresses
		else if (file === "git" && args[0] === "show") out = gh.show !== undefined ? gh.show : "# Old\n\nOld text";
		else if (file === "git" && args[0] === "diff") out = gh.diff || "";
		else if (file === "git")
			out = {
				// The branch's upstream: where this worktree last pushed or fetched it
				"rev-parse": args[1] === "--abbrev-ref" ? "feature\n" : args.includes("@{upstream}") ? `${gh.upstream || gh.head || "abc123"}\n` : "/repo\n",
				"merge-base": "base1\n",
				remote: "git@github.com:o/r.git\n",
			}[args[0]];
		// The head a comment is posted at
		else if (args[0] === "pr") out = JSON.stringify({ number: 241, headRefOid: "abc123" });
		else if (args[1] === "graphql" && args[3].startsWith("query=query")) {
			const pull = {
				id: "PR1",
				headRefOid: gh.head || "abc123",
				// Your pending review, once started, as GitHub keeps it
				reviews: { nodes: gh.pending ? [{ id: gh.pending, viewerDidAuthor: true }] : [] },
				reviewThreads: { nodes: gh.threads },
			};
			// The pull request with its base and files, asked for along with its review
			const whole = { number: 241, baseRefName: "main", baseRefOid: "base9", files: { nodes: (gh.files || ["docs/a.md"]).map((p) => ({ path: p })) }, ...pull };
			const repository = args[3].includes("baseRefName")
				? args[3].includes("headRefName")
					? { open: { nodes: [whole] }, latest: { nodes: [{ number: 241 }] } }
					: { pullRequest: whole }
				: { pullRequest: pull };
			out = JSON.stringify({ data: { repository, ...(gh.viewer ? { viewer: { login: gh.viewer } } : {}) } });
		}
		else if (args[1] === "graphql") {
			if (args[3].includes("addPullRequestReview(") && !args.some((a) => a.startsWith("event="))) gh.pending = "R1";
			if (args[3].includes("addPullRequestReviewThread(") && args.some((a) => a.startsWith("pull="))) gh.pending = "R1";
			if (args[3].includes("submitPullRequestReview")) gh.pending = undefined;
			if (args[3].includes("deletePullRequestReview(")) gh.pending = undefined;
			const started = { nodes: [{ pullRequestReview: { id: "R1" } }] };
			const data = { addPullRequestReview: { pullRequestReview: { id: "R1" } }, addPullRequestReviewThread: { thread: { started } } };
			// What GitHub gives back for a change, as it does
			if (gh.answers) {
				const body = (args.find((a) => a.startsWith("body=")) || "body=").slice(5);
				const made = { id: "C" + ++gh.made, body, state: args[3].includes("addPullRequestReviewThread(") ? "PENDING" : "SUBMITTED", author: { login: "me" }, createdAt: "2026-11-05T10:00:00Z", viewerCanUpdate: true, viewerCanDelete: true };
				const line = Number((args.find((a) => a.startsWith("line=")) || "line=1").slice(5));
				data.addPullRequestReviewThread = { thread: { id: "T" + gh.made, path: "docs/a.md", line, diffSide: "RIGHT", isResolved: false, isOutdated: false, comments: { nodes: [made] }, started } };
				data.addPullRequestReviewThreadReply = { comment: made };
				const editing = (args.find((a) => a.startsWith("id=")) || "id=").slice(3);
				data.updatePullRequestReviewComment = { pullRequestReviewComment: { ...made, id: editing } };
			}
			if (gh.refuseResolve && args[3].includes("resolveReviewThread(")) return setTimeout(() => done(new Error("no resolving"), "", "no resolving"), gh.delay || 0);
			out = JSON.stringify({ data });
		}
		// A comment posted at once: refused at a commit that isn't the pull
		// request's head, and given back as GitHub's REST API does
		else if (args[0] === "api" && args.includes("POST")) {
			const commit = (args.find((a) => a.startsWith("commit_id=")) || "").slice(10);
			// Your review pending: GitHub's REST API refuses a comment on its
			// own, its reason in the answer gh prints and gh's own line after
			if (gh.refuseOnOwn && args.some((a) => /\/pulls\/\d+\/comments$/.test(a)))
				return setTimeout(
					() =>
						done(
							new Error("failed"),
							JSON.stringify({
								message: "Validation Failed",
								errors: [{ resource: "PullRequestReviewComment", code: "custom", field: "pull_request_review_id", message: "pull_request_review_id has already been taken" }],
								documentation_url: "https://docs.github.com/rest/pulls/comments#create-a-review-comment-for-a-pull-request",
								status: "422",
							}),
							"gh: Validation Failed (HTTP 422)",
						),
					gh.delay || 0,
				);
			if (gh.headNow && commit !== gh.headNow)
				return setTimeout(() => done(new Error("failed"), "", "commit_id is not part of the pull request (HTTP 422)"), gh.delay || 0);
			// GitHub keeping the comment, for the threads loaded after
			if (gh.onPost) gh.onPost((args.find((a) => a.startsWith("body=")) || "").slice(5));
			if (gh.answers)
				out = JSON.stringify({
					node_id: "PRRC_" + ++gh.made,
					body: (args.find((a) => a.startsWith("body=")) || "").slice(5),
					body_html: "<p>posted</p>",
					path: "docs/a.md",
					line: Number((args.find((a) => a.startsWith("line=")) || "line=1").slice(5)),
					side: "RIGHT",
					commit_id: commit,
					created_at: "2026-11-05T10:00:00Z",
					user: { login: "me", avatar_url: "https://avatars.example/me" },
				});
		}
		if (args[0] === "pr" && gh.headNow) out = JSON.stringify({ number: 241, headRefOid: gh.headNow });
		// Each load of the threads taking the time given, in turn, with the
		// threads GitHub had when it was asked
		if (gh.loadDelays && gh.loadDelays.length && args[1] === "graphql" && args[3].startsWith("query=query"))
			return setTimeout(() => done(null, out, ""), gh.loadDelays.shift());
		// GitHub slow to answer the ask for a branch's pull request
		if (gh.slowPullRequest && args[1] === "graphql" && args[3].includes("headRefName"))
			return setTimeout(() => done(null, out, ""), 50);
		// GitHub taking a while over every call
		if (gh.delay && file !== "git") return setTimeout(() => done(null, out, ""), gh.delay);
		setImmediate(() => done(null, out, ""));
	},
};
// The threads a page drew with itself, as GitHub last said, before asking
const firstThreads = (panel) => {
	const m = panel.webview.html.match(/const firstThreads = (.*?); const skeleton = (true|false);/);
	return m ? JSON.parse(m[1]) || undefined : undefined;
};
// The threads a page shows: the last sent, else those it was drawn with
const shownThreads = (panel) => panel.posted.filter((m) => m.type === "threads").pop() || firstThreads(panel);

// The mutation names gh was asked to run, in order
const mutations = () =>
	gh.calls
		.filter((a) => a[1] === "graphql")
		.map((a) => (a[3].match(/(\w+)\(\s*input/) || [])[1])
		.filter(Boolean);

function start({ before, after, tab = true, original = "old:/repo/README.md", modified = "new:/repo/README.md", storage } = {}) {
	const fake = fakeVscode({ appRoot: "/app", folders: ["/repo"] });
	const { vscode } = fake;
	fake.extension = load(path.join(__dirname, ".."), vscode, { child_process });
	fake.extension.activate(storage ? fakeContext({ globalStorage: storage }) : fakeContext());
	// The two sides' text, which a test can change as if the file changed
	fake.texts = { before, after };
	vscode.workspace.registerTextDocumentContentProvider("old", { provideTextDocumentContent: () => fake.texts.before });
	vscode.workspace.registerTextDocumentContentProvider("new", { provideTextDocumentContent: () => fake.texts.after });
	vscode.workspace.registerTextDocumentContentProvider("pr", {
		provideTextDocumentContent: (uri) => (JSON.parse(uri.query).isBase ? before : after),
	});
	// The renderer marks each block it renders, so the page shows which went through it
	fake.commandResults["markdown.api.render"] = (text) => `<p>[${text}]</p>`;
	if (tab)
		vscode.window.tabGroups.activeTabGroup.activeTab = {
			label: "README.md (Working Tree)",
			input: new vscode.TabInputTextDiff(
				...[original, modified].map((u) => (typeof u === "string" ? vscode.Uri.parse(u) : u)),
			),
		};
	return fake;
}

(async () => {
	{
		const fake = start({ before: "Intro.\n\n---\n\nNext.", after: "Intro.\n\n---\n\nNext.\n\n---" });
		// As VS Code's preview does, text starting with --- is front matter
		const render = fake.commandResults["markdown.api.render"];
		fake.commandResults["markdown.api.render"] = (text) => (/^---/.test(text) ? "" : render(text));
		await fake.run("markdownDiff.show");
		check(
			"a --- rule after the first block is drawn, not taken for front matter",
			fake.panels[0].webview.html.split('<div id="inline">')[1].match(/\[\*\*\*\]/g).length,
			2,
		);
	}
	{
		const fake = start({ before: "Intro.", after: "Intro, rendered." });
		await fake.run("markdownDiff.show");
		const [page] = fake.panels;
		const before = await fake.run("markdownDiff.selectedText");
		await page.receive({ type: "selection", text: "rendered" });
		const selected = await fake.run("markdownDiff.selectedText");
		page.setActive(false);
		check(
			"the text selected on the page in front is there for Better Search to start from, and none once the page is behind",
			[before, selected, await fake.run("markdownDiff.selectedText")],
			["", "rendered", ""],
		);
		check(
			"the page says what is selected as it changes",
			/document\.addEventListener\("selectionchange", \(\) => \{\s*const text = String\(document\.getSelection\(\) \|\| ""\);[\s\S]{0,120}vscode\.postMessage\(\{ type: "selection", text \}\);/.test(page.webview.html),
			true,
		);
	}
	{
		const fake = start({ before: "Intro.\n\nSome  words\nwrapped here.", after: "Intro.\n\nSome words wrapped here." });
		await fake.run("markdownDiff.show");
		const kinds = () => [...fake.panels[0].webview.html.split('<div id="inline">')[1].matchAll(/<div class="part (\w+)/g)].map((m) => m[1]);
		const before = kinds();
		await fake.run("markdownDiff.hideWhitespace");
		await settle();
		const hidden = kinds();
		await fake.run("markdownDiff.showWhitespace");
		await settle();
		check(
			"Hide Whitespace Changes draws an open page again with a change only to spaces and line breaks left out, and Show brings it back",
			[before.includes("changed"), hidden.includes("changed"), kinds().includes("changed")],
			[true, false, true],
		);
		check(
			"the menus show whichever of the two applies",
			fake.executed.filter((e) => e[0] === "setContext" && e[1] === "markdownDiff.hideWhitespace").map((e) => e[2]),
			[false, true, false],
		);
		await fake.run("markdownDiff.text.showWhitespace");
		const shown = fake.settings["diffEditor.ignoreTrimWhitespace"];
		await fake.run("markdownDiff.text.hideWhitespace");
		const { contributes } = pkg;
		const titles = Object.fromEntries(contributes.commands.map((c) => [c.command, c.title]));
		const onDiff = contributes.menus["editor/title"].filter((m) => /^markdownDiff\.text\.(hide|show)Whitespace$/.test(m.command)).map((m) => [m.command, m.when]);
		check(
			"a pull request's code diff has its own Hide Whitespace, saying it leaves out spaces at line starts and ends only, as VS Code's diff can't ignore padding inside a line",
			[shown, fake.settings["diffEditor.ignoreTrimWhitespace"], titles["markdownDiff.text.hideWhitespace"], onDiff],
			[
				false,
				true,
				"Hide Whitespace Changes (at Line Starts and Ends Only)",
				[
					["markdownDiff.text.hideWhitespace", "isInDiffEditor && pullRequests.inPullRequestDiff && !config.diffEditor.ignoreTrimWhitespace"],
					["markdownDiff.text.showWhitespace", "isInDiffEditor && pullRequests.inPullRequestDiff && config.diffEditor.ignoreTrimWhitespace"],
				],
			],
		);
		const beforeOpen = fake.executed.length;
		await fake.run("markdownDiff.openFile");
		const inPullRequest = fake.executed.slice(beforeOpen);
		const diskFolder = require("fs").mkdtempSync(require("path").join(require("os").tmpdir(), "open-file-"));
		const diskFile = require("path").join(diskFolder, "README.md");
		require("fs").writeFileSync(diskFile, "b");
		const onDisk = start({ before: "a", after: "b", modified: "file://" + diskFile });
		await onDisk.run("markdownDiff.show");
		const beforeDisk = onDisk.executed.length;
		await onDisk.run("markdownDiff.openFile");
		require("fs").rmSync(diskFolder, { recursive: true, force: true });
		const openFile = contributes.menus["editor/title"].find((m) => m.command === "markdownDiff.openFile");
		const textDiffButton = contributes.menus["editor/title"].find((m) => m.command === "markdownDiff.textDiff");
		check(
			"Open File in the rendered page's ... menu opens its Markdown file in the text editor, the worktree's copy on a pull request's page, first, before Open Text Diff",
			[
				onDisk.executed.slice(beforeDisk).map((e) => (Array.isArray(e) ? [e[0], String(e[1]), e[2]] : e)),
				inPullRequest.map((e) => (Array.isArray(e) ? e[0] : e)),
				openFile && openFile.when,
				openFile && Number(openFile.group.split("@")[1]) < Number(textDiffButton.group.split("@")[1]),
			],
			[[["vscode.openWith", String(onDisk.vscode.Uri.parse("file://" + diskFile)), "default"]], ["pullRequests.openLocalFile"], "activeWebviewPanelId == 'markdownDiff.page' || activeCustomEditorId == 'markdownDiff.file'", true],
		);
		const toggled = fake.executed.length;
		await fake.run("markdownDiff.text.showInline");
		await fake.run("markdownDiff.text.showSideBySide");
		const layout = contributes.menus["editor/title"].filter((m) => /^markdownDiff\.text\.show(Inline|SideBySide)$/.test(m.command)).map((m) => [m.command, m.when, m.group]);
		check(
			"a pull request's code diff has Show Inline and Show Side by Side in its title bar, as the rendered page has, each running VS Code's own toggle",
			[fake.executed.slice(toggled).map((e) => (Array.isArray(e) ? e[0] : e)), layout],
			[
				["toggle.diff.renderSideBySide", "toggle.diff.renderSideBySide"],
				[
					["markdownDiff.text.showInline", "isInDiffEditor && pullRequests.inPullRequestDiff && config.diffEditor.renderSideBySide", "navigation@3"],
					["markdownDiff.text.showSideBySide", "isInDiffEditor && pullRequests.inPullRequestDiff && !config.diffEditor.renderSideBySide", "navigation@3"],
				],
			],
		);
	}
	{
		// Two drawings at once, the first slow: the page left is the newer
		// file's, its blocks and its lines together, which Suggest change reads
		const fake = start({ before: "Intro.\n\n- one\n- two", after: "Intro.\n\n- one\n- two" });
		await fake.run("markdownDiff.show");
		const render = fake.commandResults["markdown.api.render"];
		fake.commandResults["markdown.api.render"] = (text) =>
			text === "- one\n- two" ? new Promise((resolve) => setTimeout(() => resolve(render(text)), 150)) : render(text);
		const slow = fake.run("markdownDiff.hideWhitespace");
		await new Promise((resolve) => setTimeout(resolve, 20));
		fake.texts.after = "Intro.\n\nAdded first.\n\n- one\n- three";
		await fake.run("markdownDiff.showWhitespace");
		await slow;
		await new Promise((resolve) => setTimeout(resolve, 250));
		await settle();
		const html = fake.panels[0].webview.html;
		const source = JSON.parse(html.match(/const sourceLines = (.*?); let revealing/)[1].replace(/\\u003c/g, "<"));
		check(
			"two drawings at once leave the newer one: its blocks, and the lines Suggest change reads",
			[html.includes("<ins>three</ins>"), html.includes("[Added first.]"), source.right[5]],
			[true, true, "- three"],
		);
	}
	{
		// Preview: the box's text rendered, and a suggested change as the
		// commented lines removed and the suggested lines added
		const fake = start({ before: "Intro.\n\n- one\n- two", after: "Intro.\n\n- one\n- two" });
		await fake.run("markdownDiff.show");
		const panel = fake.panels[0];
		await panel.receive({ type: "preview", id: "p1", body: "Shorter:\n\n```suggestion\n- 2\n```", start: 4, end: 4 });
		await settle();
		const shown = panel.posted.filter((m) => m.type === "preview").pop();
		check(
			"Preview renders the text and shows a suggestion as the line it replaces and the line in its place",
			[shown.id, shown.html.includes("<p>[Shorter:"), /<tr class="removed"><td class="n">4<\/td>.*two/.test(shown.html), /<tr class="added"><td class="n">4<\/td>.*>2</.test(shown.html)],
			["p1", true, true, true],
		);
	}
	{
		const fake = start({ before: "| Name | Age |\n|---|---|\n| a | 1 |", after: "| Person | Years |\n|---|---|\n| a | 1 |" });
		// A table: a row for each line but the separator, the first as header
		fake.commandResults["markdown.api.render"] = (text) => {
			const lines = text.split("\n");
			const ok = /^\s*\|?\s*:?-{3,}/.test(lines[1] || "");
			return ok ? `<table>${lines.filter((l, i) => i !== 1).map((l) => `<tr><td>${l}</td></tr>`).join("")}</table>` : `<p>${text}</p>`;
		};
		await fake.run("markdownDiff.show");
		const inline = fake.panels[0].webview.html.split('<div id="inline">')[1];
		check(
			"a rewritten table header is the new header inline, with the old one a removed row under it",
			[...inline.matchAll(/<tr( class="([^"]*)")?><td>\| (\w+)/g)].map((m) => [m[2] || "", m[3]]),
			[["added", "Person"], ["removed", "Name"], ["", "a"]],
		);
	}
	{
		const fake = start({ before: "# T\n\nold words\n\nGone", after: "# T\n\nnew words" });
		await fake.run("markdownDiff.show");
		const [panel] = fake.panels;
		check("opens one page named after the file", panel.title, "README.md (rendered diff)");
		const cells = (id) => {
			const html = panel.webview.html.split(`<div id="${id}">`)[1].split(/<div id="inline">|<script[^>]*>/)[0];
			return [
				...html.matchAll(
					/<div class="part (\w+)[^"]*"[^>]*>(?:<div class="lines">[^<]*<\/div><button[^>]*>\+<\/button>)?(?:<p>\[([^\]]*)\]<\/p>)?/g,
				),
			].map((m) => [m[1], m[2] || ""]);
		};
		check("side by side, each block level with its counterpart", cells("sides"), [
			["same", "# T"],
			["same", "# T"],
			["changed", "<del>old</del> words"],
			["changed", "<ins>new</ins> words"],
			["removed", "Gone"],
			["empty", ""],
		]);
		check("inline, each block once", cells("inline"), [
			["same", "# T"],
			["changed", "<del>old</del><ins>new</ins> words"],
			["removed", "Gone"],
		]);
		check("inline first", panel.webview.html.includes('<body class="vscode-body inline"'), true);
		const item = fake.statusBarItems.find((i) => i.id === "markdownDiff.change");
		const status = () => (item.visible ? item.text : "hidden");
		const hasChanges = () =>
			fake.executed.filter((e) => e[0] === "setContext" && e[1] === "markdownDiff.hasChanges").map((e) => e[2]);
		await panel.receive({ type: "change", current: null, total: 2 });
		check("the status bar counts the changes", status(), "2 changes");
		check("and the change buttons show", hasChanges(), [true]);
		await panel.receive({ type: "change", current: 2, total: 2 });
		check("and says which one was stepped to", status(), "Change 2 of 2");
		panel.setActive(false);
		check("it hides when the page isn't in front", status(), "hidden");
		check("and so do the change buttons", hasChanges(), [true, false]);
		panel.setActive(true);
		check("and comes back with it", status(), "Change 2 of 2");
		check("buttons too", hasChanges(), [true, false, true]);
		await panel.receive({ type: "change", current: null, total: 0 });
		check("a page with nothing changed hides the change buttons", hasChanges(), [true, false, true, false]);
		await panel.receive({ type: "change", current: 2, total: 2 });
		await panel.receive({ type: "layout", value: "sides" });
		await fake.run("markdownDiff.show");
		check(
			"then the layout last chosen",
			fake.panels[1].webview.html.includes('<body class="vscode-body sides"'),
			true,
		);
		check(
			"in VS Code's Markdown preview styles",
			panel.webview.html.includes("markdown-language-features/media/markdown.css"),
			true,
		);
	}
	{
		const fake = start({ tab: false });
		await fake.run("markdownDiff.show");
		check(
			"without a diff in front, says so",
			[fake.panels.length, fake.messages.map((m) => m.text)],
			[0, ["Open a Markdown file or diff first."]],
		);
	}
	{
		// A Markdown file open as text, as Cmd+clicking a block on its page leaves it
		const fake = start({ tab: false });
		const { vscode } = fake;
		const uri = vscode.Uri.file("/repo/docs/notes.md");
		vscode.window.tabGroups.activeTabGroup.activeTab = { label: "notes.md", input: new vscode.TabInputText(uri), group: { viewColumn: 2 } };
		// VS Code hands out a new tab object once the page opens
		const now = { label: "notes.md", input: new vscode.TabInputText(uri), isDirty: false };
		vscode.window.tabGroups.all = [{ tabs: [now] }];
		await fake.run("markdownDiff.show");
		check(
			"on a Markdown file open as text, opens it rendered in its group and closes the text tab",
			[fake.executed.filter((e) => Array.isArray(e) && e[0] === "vscode.openWith").map((e) => [e[1].fsPath, e[2], e[3]]), fake.closedTabs],
			[[["/repo/docs/notes.md", "markdownDiff.file", 2]], [now]],
		);
	}
	{
		const fake = start({ tab: false });
		const { vscode } = fake;
		const uri = vscode.Uri.file("/repo/docs/notes.md");
		const lines = Array.from({ length: 100 }, (_, i) => `Line ${i + 1}`).join("\n\n");
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => lines });
		const editorAt = (cursor, top, bottom, docUri = uri) => ({
			document: { uri: docUri },
			selection: { active: { line: cursor } },
			visibleRanges: [{ start: { line: top }, end: { line: bottom } }],
		});
		vscode.window.tabGroups.activeTabGroup.activeTab = { label: "notes.md", input: new vscode.TabInputText(uri), group: { viewColumn: 1 } };
		vscode.window.activeTextEditor = editorAt(0, 40, 60);
		await fake.run("markdownDiff.show");
		const page = await fake.openCustomEditor("markdownDiff.file", uri);
		await settle();
		check(
			"a Markdown file shown rendered with its cursor off screen opens at the line in the middle of the screen",
			/let revealing = 51; let revealingSide = "right";/.test(page.webview.html),
			true,
		);
		page.posted.length = 0;
		vscode.window.activeTextEditor = editorAt(44, 40, 60);
		await fake.run("markdownDiff.show");
		check(
			"with its page already open, the page scrolls to the cursor's line",
			page.posted.filter((m) => m.type === "reveal"),
			[{ type: "reveal", line: 45, side: "right" }],
		);
		vscode.window.activeTextEditor = undefined;
		const later = await fake.openCustomEditor("markdownDiff.file", uri);
		await settle();
		check("a page opened another way opens as it did", /let revealing = 0;/.test(later.webview.html), true);
	}
	// Better Search's Enter on a match: the file opened as the File Explorer
	// opens it, at the match's line
	{
		const fake = start({ tab: false });
		const { vscode } = fake;
		const uri = vscode.Uri.file("/repo/docs/notes.md");
		const lines = Array.from({ length: 100 }, (_, i) => `Line ${i + 1}`).join("\n\n");
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => lines });
		let page;
		fake.commandResults["vscode.open"] = async (u) => {
			page = await fake.openCustomEditor("markdownDiff.file", u);
		};
		await fake.run("markdownDiff.openAt", uri, 31, 1);
		await settle();
		const opened = fake.executed.filter((e) => e[0] === "vscode.open");
		check(
			"opens the file through VS Code's own open, so its editor association decides the editor, with the cursor at the line for a text editor",
			opened.map((e) => [e[1].fsPath, e[2].selection.start.line, e[2].viewColumn, e[2].preview]),
			[["/repo/docs/notes.md", 30, 1, false]],
		);
		check("the rendered page opens at the line", /let revealing = 31; let revealingSide = "right";/.test(page.webview.html), true);
		page.posted.length = 0;
		await fake.run("markdownDiff.openAt", uri, 7, 1);
		check(
			"with its page already open, the page scrolls to the line",
			[page.posted.filter((m) => m.type === "reveal"), fake.executed.filter((e) => e[0] === "vscode.open").length],
			[[{ type: "reveal", line: 7, side: "right" }], 1],
		);
		const other = vscode.Uri.file("/repo/docs/other.md");
		fake.commandResults["vscode.open"] = async (u) => {
			vscode.window.activeTextEditor = { document: { uri: u } };
		};
		await fake.run("markdownDiff.openAt", other, 12, 1);
		vscode.window.activeTextEditor = undefined;
		const later = await fake.openCustomEditor("markdownDiff.file", other);
		await settle();
		check("opened as text instead, a page opened later doesn't jump to that line", /let revealing = 0;/.test(later.webview.html), true);
	}
	// Better Search's preview of a Markdown match: the file's own rendered
	// page, read-only and needing nothing served
	{
		const fake = start({ tab: false });
		const { vscode } = fake;
		const uri = vscode.Uri.file("/repo/docs/notes.md");
		const text = "# Notes\n\nSome `code` and a [link](https://github.com).\n\n| a | b |\n| - | - |\n| 1 | 2 |\n";
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => text });
		const html = await fake.run("markdownDiff.previewPage", uri);
		const own = await fake.openCustomEditor("markdownDiff.file", uri);
		await settle();
		const blocks = (page) => (page.match(/<div id="inline">[\s\S]*?\n<div id="ruler">/) || [""])[0];
		check(
			"markdownDiff.previewPage gives the same blocks, line numbers and all, as the file's own page",
			[typeof html, blocks(html).length > 0, blocks(html) === blocks(own.webview.html)],
			["string", true, true],
		);
		check(
			"read-only, with VS Code's API stood in for and the preview's stylesheets written in, not linked",
			[
				/<body class="vscode-body inline single preview"/.test(html),
				/window\.acquireVsCodeApi = \(\) =>/.test(html),
				/<link rel="stylesheet"/.test(html),
				/body\.preview \.file-comment, body\.preview #file-comments, body\.preview \.add \{ display: none !important; \}/.test(html),
			],
			[true, true, false, true],
		);
		check("the file's own page stays as it was", [/ preview"/.test(own.webview.html), /acquireVsCodeApi = \(\) =>/.test(own.webview.html)], [false, false]);
	}
	// Better Search's removed-line matches in a Markdown file: the rendered
	// diff, previewed read-only and opened at the old side's line
	{
		const fake = start({ tab: false });
		const { vscode } = fake;
		const uri = vscode.Uri.file("/repo/docs/notes.md");
		const old = vscode.Uri.from({ scheme: "older", path: "/docs/notes.md" });
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => "# Notes\n\nEnd.\n" });
		vscode.workspace.registerTextDocumentContentProvider("older", { provideTextDocumentContent: () => "# Notes\n\nGone words here.\n\nEnd.\n" });
		const html = await fake.run("markdownDiff.previewDiffPage", old, uri);
		check(
			"markdownDiff.previewDiffPage draws the two versions' rendered diff, read-only, the removed paragraph in it",
			[/<body class="vscode-body inline[^"]* preview"/.test(html), /Gone words here\./.test(html), /window\.acquireVsCodeApi = \(\) =>/.test(html)],
			[true, true, true],
		);
		const before = fake.panels.length;
		await fake.run("markdownDiff.openDiffAt", old, uri, 3, "notes.md (removed since abc1234)");
		await settle();
		const page = fake.panels[before];
		check(
			"markdownDiff.openDiffAt opens the rendered diff at the old side's line",
			[page && page.title, page && /let revealing = 3; let revealingSide = "left";/.test(page.webview.html)],
			["notes.md (rendered diff)", true],
		);
		page.posted.length = 0;
		await fake.run("markdownDiff.openDiffAt", old, uri, 1);
		check(
			"with that diff already open, it scrolls there instead of opening another",
			[page.posted.filter((m) => m.type === "reveal"), fake.panels.length],
			[[{ type: "reveal", line: 1, side: "left" }], before + 1],
		);
	}
	{
		const fake = start({ before: "# T\n\nold words\n\nmore", after: "# T\n\nnew words\n\nmore" });
		const { vscode } = fake;
		vscode.window.activeTextEditor = {
			document: { uri: vscode.Uri.parse("new:/repo/README.md") },
			selection: { active: { line: 4 } },
			visibleRanges: [{ start: { line: 0 }, end: { line: 4 } }],
		};
		await fake.run("markdownDiff.show");
		const [page] = fake.panels;
		check(
			"a text diff shown rendered opens at the cursor's line of the new side",
			/let revealing = 5; let revealingSide = "right";/.test(page.webview.html),
			true,
		);
		vscode.window.activeTextEditor = { ...vscode.window.activeTextEditor, document: { uri: vscode.Uri.parse("old:/repo/README.md") } };
		await fake.run("markdownDiff.show");
		check(
			"and from the old side, at the old side's line",
			/let revealing = 5; let revealingSide = "left";/.test(fake.panels[1].webview.html),
			true,
		);
		await fake.panels[1].receive({ type: "position", line: 3, fraction: 0.5 });
		await fake.run("markdownDiff.textDiff");
		const [command, , , , options] = fake.executed.at(-1);
		check(
			"Text diff opens the text diff at the line the page was scrolled to",
			[command, options && options.selection && options.selection.start.line],
			["vscode.diff", 2],
		);
	}
	{
		const fake = start({ tab: false });
		const { vscode } = fake;
		const uri = vscode.Uri.file("/repo/docs/notes.md");
		const tab = { label: "notes.md", input: new vscode.TabInputText(uri), group: { viewColumn: 1 }, isDirty: true };
		vscode.window.tabGroups.activeTabGroup.activeTab = tab;
		vscode.window.tabGroups.all = [{ tabs: [tab] }];
		await fake.run("markdownDiff.show");
		check("on a text tab with unsaved changes, leaves the tab open", fake.closedTabs, []);
	}
	{
		// The page still open for the file, behind the text tab
		const fake = start({ tab: false });
		const { vscode } = fake;
		const uri = vscode.Uri.file("/repo/docs/notes.md");
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => "# Notes" });
		const page = await fake.openCustomEditor("markdownDiff.file", uri);
		await settle();
		let revealed = 0;
		page.reveal = () => revealed++;
		vscode.window.tabGroups.activeTabGroup.activeTab = { label: "notes.md", input: new vscode.TabInputText(uri), group: { viewColumn: 1 } };
		await fake.run("markdownDiff.show");
		check(
			"on a Markdown file whose rendered page is open, brings that page to the front",
			[revealed, fake.executed.filter((e) => Array.isArray(e) && e[0] === "vscode.openWith").length, fake.closedTabs],
			[1, 0, []],
		);
	}
	{
		const { contributes } = pkg;
		const entry = contributes.menus["editor/context"].find((m) => m.command === "markdownDiff.show");
		check(
			"the text editor's right-click menu offers it first on a Markdown or HTML file or diff",
			[entry.group, entry.when],
			["navigation@0", "(resourceLangId == markdown || resourceExtname =~ /^\\.mdx$/i || resourceLangId == html && config.markdownDiff.renderHtml) && (isInDiffEditor || resourceScheme == file)"],
		);
	}
	{
		const entry = pkg.contributes.menus.commandPalette.find((m) => m.command === "markdownDiff.show");
		check(
			"the command palette offers it only while a Markdown or HTML file or diff is in front",
			entry && entry.when,
			"(resourceLangId == markdown || resourceExtname =~ /^\\.mdx$/i || resourceLangId == html && config.markdownDiff.renderHtml) && (isInDiffEditor || resourceScheme == file)",
		);
	}
	{
		const fake = start({ before: "a", after: "b", modified: "file:///repo/README.md" });
		const { vscode } = fake;
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => fake.texts.after });
		await fake.run("markdownDiff.show");
		await settle();
		check(
			"a diff's page tells its right-click menu it's a diff",
			/<body [^>]*data-vscode-context='\{"markdownDiffPage": "diff"\}'/.test(fake.panels[0].webview.html),
			true,
		);
		await fake.run("markdownDiff.showHistory");
		check(
			"Show History on a diff's page opens its file's page, which Timeline follows, then Better Git's Show History",
			fake.executed.filter((e) => (Array.isArray(e) ? e[0] : e) !== "setContext").slice(-2).map((e) => (Array.isArray(e) ? [e[0], String(e[1]), e[2]] : e)),
			[["vscode.openWith", "file:///repo/README.md", "markdownDiff.file"], "betterGit.showHistory"],
		);
		await fake.run("markdownDiff.copyGitHubFileLink");
		await fake.run("markdownDiff.copyGitHubPullRequestFileLink");
		check(
			"its link items are This Pull Request's, for the page in front",
			fake.executed.slice(-2),
			["pullRequests.copyGitHubFileLink", "pullRequests.copyGitHubPullRequestFileLink"],
		);
		const contexts = Object.fromEntries(fake.executed.filter((e) => Array.isArray(e) && e[0] === "setContext").map((e) => [e[1], e[2]]));
		check("a Markdown page in front isn't an HTML page that takes Comment on File from the toolbar", !contexts["markdownDiff.htmlCommentable"], true);
		fake.panels[0].posted.length = 0;
		await fake.run("markdownDiff.page.commentOnFile");
		const beforeStart = fake.panels[0].posted.filter((m) => m.type === "commentOnFile").length;
		fake.panels[0].receive({ type: "started" });
		await settle();
		const afterStart = fake.panels[0].posted.filter((m) => m.type === "commentOnFile").length;
		fake.panels[0].posted.length = 0;
		await fake.run("markdownDiff.page.commentOnFile");
		check(
			"Comment on File from the toolbar opens the page's box: once the page has started when asked before it could listen, else at once",
			[beforeStart, afterStart, fake.panels[0].posted],
			[0, 1, [{ type: "commentOnFile" }]],
		);
		check(
			"a Markdown file on disk in front tells the page's right-click menu so, for Copy File and the exports",
			[contexts["markdownDiff.onDisk"], contexts["markdownDiff.markdownPage"]],
			[true, true],
		);
		await fake.run("markdownDiff.copyFile");
		check("Copy File there is Open Project's, for the page's file", fake.executed.slice(-1).map((e) => [e[0], String(e[1])]), [["openProject.copyPullRequestFile", "file:///repo/README.md"]]);
		await fake.run("markdownDiff.exportText", { webview: "markdownDiff.page", markdownDiffPage: "diff" });
		const dialog = fake.messages.filter((m) => m.level === "saveDialog").at(-1);
		check("an export from the page's menu, which is given the webview, exports the page's file", dialog && dialog.options.defaultUri.fsPath, "/repo/README.txt");
		check("the export writes nothing into the test's home", require("fs").readdirSync(process.env.HOME), []);
	}
	{
		const fake = start({ tab: false });
		const { vscode } = fake;
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => "# Notes" });
		const childProcess = require("child_process");
		const execFile = childProcess.execFile;
		const printed = [];
		childProcess.execFile = (file, args, options, callback) => {
			printed.push(file);
			(callback || options)(new Error("not printed in tests"));
		};
		try {
			await fake.run("markdownDiff.exportChanges", {
				original: vscode.Uri.file("/repo/docs/notes-old.md"),
				modified: vscode.Uri.file("/repo/docs/notes.md"),
				comparedWith: "the pull request's base (0123456)",
				pullRequest: 7,
			});
		} finally {
			childProcess.execFile = execFile;
		}
		const errors = fake.messages.filter((m) => m.level === "error").map((m) => m.text);
		check(
			"Export Changes as PDF given a diff, as the Files list gives one, exports it with no page open",
			errors.some((text) => /open a Markdown file's rendered diff first/.test(text)),
			false,
		);
	}
	{
		const fake = start({ tab: false });
		const { vscode } = fake;
		const uri = vscode.Uri.file("/repo/docs/notes.md");
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => "# Notes" });
		const page = await fake.openCustomEditor("markdownDiff.file", uri);
		await settle();
		fake.executed.length = 0;
		await fake.run("markdownDiff.showHistory");
		check(
			"a file's page tells its right-click menu it's a file, and Show History there goes straight to Better Git's",
			[/<body [^>]*data-vscode-context='\{"markdownDiffPage": "file"\}'/.test(page.webview.html), fake.executed.filter((e) => e !== "setContext" && e[0] !== "setContext")],
			[true, ["betterGit.showHistory"]],
		);
	}
	{
		const menu = Object.fromEntries(pkg.contributes.menus["webview/context"].map((m) => [m.command, m.when]));
		const onPage = "(webviewId == 'markdownDiff.page' || webviewId == 'markdownDiff.file')";
		check(
			"the page's right-click menu has Go to Source Line on a block, Show History, the text diff on a diff only, the GitHub links in a pull request only, Annotate or Close Annotations as blame is off or on, and Export as PDF and Export as Text on a Markdown or HTML file's page, Export Changes as PDF on a Markdown one's",
			menu,
			{
				"markdownDiff.goToSourceLine": `${onPage} && markdownDiffSource`,
				"markdownDiff.showHistory": "webviewId == 'markdownDiff.page' || webviewId == 'markdownDiff.file'",
				"markdownDiff.copyGitHubFileLink": `${onPage} && pullRequests.inPullRequestDiff && !pullRequests.viewingMerged`,
				"markdownDiff.copyGitHubPullRequestFileLink": `${onPage} && pullRequests.inPullRequestDiff`,
				"markdownDiff.textDiff": `${onPage} && markdownDiffPage == diff`,
				"markdownDiff.annotate": `${onPage} && !markdownDiff.annotated`,
				"markdownDiff.closeAnnotations": `${onPage} && markdownDiff.annotated`,
				"markdownDiff.copyFile": `${onPage} && markdownDiff.onDisk`,
				"markdownDiff.exportPdf": `${onPage} && (markdownDiff.markdownPage || markdownDiff.htmlPage)`,
				"markdownDiff.exportText": `${onPage} && (markdownDiff.markdownPage || markdownDiff.htmlPage)`,
				"markdownDiff.exportChanges": "webviewId == 'markdownDiff.page' && markdownDiff.markdownPage && markdownDiff.hasChanges",
			},
		);
		check(
			"no item there asks about a resource, which VS Code doesn't set for a webview's menu",
			Object.values(menu).filter((when) => /resource/.test(when)),
			[],
		);
		const bar = pkg.contributes.menus["editor/title"];
		const prBar = require("../../pull-requests/package.json").contributes.menus["editor/title"];
		const onBar = (menu, id) => menu.filter((m) => m.command === id).map((m) => m.group.split("@")[0]);
		check(
			"Open File in Editor and Open Text Diff are in the ... menu of the page's toolbar, and Open File in Editor of a code file's diff, not on the bar",
			[onBar(bar, "markdownDiff.openFile"), onBar(bar, "markdownDiff.textDiff"), onBar(prBar, "pullRequests.openLocalFile")],
			[["4_file"], ["4_file"], ["4_file"]],
		);
		const icons = Object.fromEntries(pkg.contributes.commands.map((c) => [c.command, c.icon]));
		const fs = require("fs");
		const colour = (file) => fs.readFileSync([path.join(__dirname, ".."), path.join(__dirname, "..", "..", "review-comments")].map((dir) => path.join(dir, file)).find(fs.existsSync), "utf8").match(/#[0-9A-F]{6}/)[0];
		check(
			"Show Inline, on the bar while side by side, is a blue side by side icon, and Show Side by Side, on it while inline, the grey one, on the page and a code file's diff alike",
			["markdownDiff.showInline", "markdownDiff.text.showInline", "markdownDiff.showSideBySide", "markdownDiff.text.showSideBySide"].map((id) => [
				colour(icons[id].dark),
				colour(icons[id].light),
			]),
			[["#3794FF", "#005FB8"], ["#3794FF", "#005FB8"], ["#C5C5C5", "#424242"], ["#C5C5C5", "#424242"]],
		);
		check(
			"the side by side icon's left pane holds a minus and its right pane a plus, in each colour",
			["markdownDiff.showInline", "markdownDiff.showSideBySide"].flatMap((id) => [icons[id].dark, icons[id].light]).map((file) => [...fs.readFileSync(path.join(__dirname, "..", file), "utf8").matchAll(/ d="([^"]+)"/g)].map((m) => m[1])),
			Array(4).fill(["M2.75 7.5h3v1h-3zM10.25 7.5h3v1h-3zM11.25 6.5h1v3h-1z"]),
		);
		check(
			"Filter Comments is blue while it hides comments and grey while every one shows, on the page and a code file's diff",
			[
				bar.filter((m) => /^markdownDiff\.filterComments(Filtered)?$/.test(m.command)).map((m) => [m.command, /(!)?markdownDiff\.commentsFiltered$/.exec(m.when)[0]]),
				colour(icons["markdownDiff.filterCommentsFiltered"].dark),
				colour(icons["markdownDiff.filterComments"].dark),
			],
			[
				[
					["markdownDiff.filterComments", "!markdownDiff.commentsFiltered"],
					["markdownDiff.filterCommentsFiltered", "markdownDiff.commentsFiltered"],
					["markdownDiff.filterComments", "!markdownDiff.commentsFiltered"],
					["markdownDiff.filterCommentsFiltered", "markdownDiff.commentsFiltered"],
				],
				"#3794FF",
				"#C5C5C5",
			],
		);
		check(
			"Hide Comments is on the page's toolbar, blue while comments show, and Show Comments, grey, while they're hidden, both Filter Comments' bubble with the Files view's eye at its bottom right",
			[
				bar.filter((m) => /^markdownDiff\.(hide|show)Comments$/.test(m.command)).map((m) => [m.command, m.group, /(!)?markdownDiff\.commentsHidden$/.exec(m.when)[0], m.when.includes("markdownDiff.page")]),
				["markdownDiff.hideComments", "markdownDiff.showComments"].map((id) => [colour(icons[id].dark), colour(icons[id].light)]),
				["markdownDiff.hideComments", "markdownDiff.showComments"].map((id) =>
					[icons[id].dark, icons[id].light].every((file) => {
						const drawn = (svg) => [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
						const svg = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
						const bubble = drawn(fs.readFileSync(path.join(__dirname, "..", "..", "review-comments", icons["markdownDiff.filterComments"].dark), "utf8"))[0];
						const eye = drawn(fs.readFileSync(path.join(__dirname, "../../pull-requests/media/toggle-range-off-dark.svg"), "utf8"))[0].match(/M8\.5 12\.5.*z/)[0];
						return drawn(svg)[0] === bubble && drawn(svg)[1] === eye && svg.includes('<circle cx="12" cy="12.5" r="1"');
					}),
				),
			],
			[
				[
					["markdownDiff.hideComments", "navigation", "!markdownDiff.commentsHidden", true],
					["markdownDiff.showComments", "navigation", "markdownDiff.commentsHidden", true],
				],
				[
					["#3794FF", "#005FB8"],
					["#C5C5C5", "#424242"],
				],
				[true, true],
			],
		);
		check(
			"Comment on File is on the page's toolbar for an HTML page that takes comments, whose own column hides while empty",
			[bar.filter((m) => m.command === "markdownDiff.page.commentOnFile").map((m) => [m.group.split("@")[0], / && markdownDiff\.htmlCommentable$/.test(m.when)]), icons["markdownDiff.page.commentOnFile"]],
			[[["navigation", true]], "$(comment)"],
		);
		const titles = Object.fromEntries(pkg.contributes.commands.map((c) => [c.command, c.title]));
		check(
			"each of its items is one of this extension's commands, so VS Code shows its title",
			Object.keys(menu).map((id) => !!titles[id]),
			Object.keys(menu).map(() => true),
		);
		check(
			"the menu ends as a text file's does, with Annotate or Close Annotations then Show File Git History at the bottom, the file's own items above them",
			pkg.contributes.menus["webview/context"].map((m) => [m.command, m.group]).sort((a, b) => a[1].localeCompare(b[1])),
			[
				["markdownDiff.copyFile", "4_file@0"],
				["markdownDiff.textDiff", "4_file@1"],
				["markdownDiff.copyGitHubFileLink", "4_file@2"],
				["markdownDiff.copyGitHubPullRequestFileLink", "4_file@3"],
				["markdownDiff.exportPdf", "7_export@0"],
				["markdownDiff.exportText", "7_export@1"],
				["markdownDiff.exportChanges", "7_export@2"],
				["markdownDiff.goToSourceLine", "navigation@0"],
				["markdownDiff.annotate", "zz_history@0"],
				["markdownDiff.closeAnnotations", "zz_history@0"],
				["markdownDiff.showHistory", "zz_history@1"],
			],
		);
	}
	{
		const fake = start({ before: "a", after: "b", tab: false });
		const { vscode } = fake;
		const diff = new vscode.TabInputTextDiff(
			vscode.Uri.parse("old:/repo/README.md"),
			vscode.Uri.parse("new:/repo/README.md"),
		);
		const tab = { label: "README.md (Working Tree)", input: diff, group: { viewColumn: 2 } };
		fake.fireTabsChanged({ opened: [tab] });
		await settle();
		check(
			"a Markdown diff opening is replaced by its page, in the same group",
			[fake.panels.length, fake.panels[0] && fake.panels[0].column, fake.closedTabs],
			[1, 2, [tab]],
		);
		await fake.run("markdownDiff.textDiff");
		check(
			"Text diff closes the page and opens the text diff",
			[fake.panels[0].disposed, fake.executed.at(-1)[0]],
			[true, "vscode.diff"],
		);
		fake.fireTabsChanged({ opened: [{ ...tab }] });
		await settle();
		check("which isn't replaced again", fake.panels.length, 1);
		fake.fireTabsChanged({
			opened: [
				{
					label: "x",
					input: new vscode.TabInputTextDiff(vscode.Uri.parse("old:/a.js"), vscode.Uri.parse("new:/a.js")),
				},
			],
		});
		await settle();
		check("other diffs are left alone", fake.panels.length, 1);
		fake.settings["markdownDiff.openRendered"] = false;
		fake.fireTabsChanged({ opened: [{ ...tab }] });
		await settle();
		check("nor Markdown ones with the setting off", fake.panels.length, 1);
	}
	{
		const fake = start({ before: "<body>\n  <p>Old</p>\n</body>", after: "<body>\n  <p>New</p>\n  <script>go()</script>\n</body>", tab: false });
		const { vscode } = fake;
		const html = (name) => new vscode.TabInputTextDiff(vscode.Uri.parse(`old:/repo/${name}`), vscode.Uri.parse(`new:/repo/${name}`));
		const tab = { label: "page.html (Working Tree)", input: html("page.html"), group: { viewColumn: 1 } };
		fake.fireTabsChanged({ opened: [tab] });
		await settle();
		const page = fake.panels[0] && fake.panels[0].webview.html;
		const src = page && (/<iframe id="frame" src="([^"]+)"/.exec(page) || [])[1];
		check(
			"an HTML diff opening is replaced by its page: the file whole in a frame from this computer, not cut into rendered blocks",
			[fake.panels.length, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/page\.html$/.test(src || ""), /<p class="code-line"/.test(page), /frame-src http:\/\/127\.0\.0\.1:\d+/.test(page)],
			[1, true, false, true],
		);
		const served = await new Promise((resolve) =>
			require("http").get(src, (res) => {
				let body = "";
				res.on("data", (c) => (body += c));
				res.on("end", () => resolve(body));
			}),
		);
		check(
			"the frame is served the new side, each element marked with its line, its script left to run",
			served,
			'<body data-source-line="1">\n  <p data-source-line="2">New</p>\n  <script>go()</script>\n<script src="__review-frame.js" data-review-frame></script></body>',
		);
		fake.panels[0].dispose();
		fake.settings["markdownDiff.renderHtml"] = false;
		fake.fireTabsChanged({ opened: [{ label: "other.html", input: html("other.html"), group: { viewColumn: 1 } }] });
		await settle();
		check("with markdownDiff.renderHtml off, an HTML diff stays a text diff", fake.panels.length, 1);
	}
	{
		const prUri = (isBase) => ({
			scheme: "pr",
			path: "/repo/docs/page.html",
			query: JSON.stringify({ prNumber: 241, fileName: "docs/page.html", isBase }),
			toString: () => `pr:/repo/docs/page.html#${isBase}`,
		});
		const kept = { threads: gh.threads, files: gh.files };
		gh.files = ["docs/page.html"];
		gh.threads = [
			{
				id: "T21",
				path: "docs/page.html",
				line: 4,
				diffSide: "RIGHT",
				isResolved: false,
				isOutdated: false,
				comments: { nodes: [{ id: "C21", body: "Shorter, please", author: { login: "sam" }, createdAt: "2026-10-21T10:00:00Z", state: "SUBMITTED" }] },
			},
		];
		const fake = start({
			before: "<body>\n  <h1>Title</h1>\n  <p>Old</p>\n</body>",
			after: "<body>\n  <h1>Title</h1>\n  <p>Intro</p>\n  <p>Second</p>\n</body>",
			original: prUri(true),
			modified: prUri(false),
		});
		await fake.run("markdownDiff.show");
		await settle();
		await settle();
		const threads = shownThreads(fake.panels[0]);
		const rows = [...fake.panels[0].webview.html.split('<div id="inline">')[1].matchAll(/data-row="(\d+)" data-side="inline" data-comment-side="\w+" data-line="(\d+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
		const row = threads && threads.threads[0] && threads.threads[0].row;
		check(
			"a pull request's thread on an HTML file goes in the column's place for the element starting on its line",
			[threads && threads.threads.map((t) => t.html.includes("Shorter, please")), rows.find(([r]) => r === row)],
			[[true], [row, 4]],
		);
		fake.panels[0].dispose();
		gh.threads = kept.threads;
		gh.files = kept.files;
	}
	{
		const fake = start({ before: "# T\n\nold words\nmore", after: "# T\n\n\nnew words\nmore" });
		// What the window asks GitHub at startup, for the Review Comments list
		for (let i = 0; i < 8; i++) await settle();
		gh.calls.length = 0;
		await fake.run("markdownDiff.show");
		const [panel] = fake.panels;
		check(
			"each block shows its lines on its side",
			[...panel.webview.html.split('<div id="inline">')[0].matchAll(/<div class="lines">([^<]*)<\/div>/g)].map(
				(m) => m[1],
			),
			["1", "1", "3-4", "4-5"],
		);
		check("VS Code's own find box is off, for the page's own", !!panel.options.enableFindWidget, false);
		for (const id of ["markdownDiff.nextChange", "markdownDiff.previousChange", "markdownDiff.toggleLayout"])
			await fake.run(id);
		check(
			"the tab's toolbar steps between changes and switches layout on the page in front",
			panel.posted.map((m) => m.type).filter((t) => t !== "threads"),
			["next", "previous", "toggleLayout"],
		);
		const inline = () =>
			fake.executed.filter((e) => e[0] === "setContext" && e[1] === "markdownDiff.inline").map((e) => e[2]);
		check("inline at first, so the toolbar offers Show Side by Side", inline(), [true]);
		check("and the page opens inline", /<body class="vscode-body inline/.test(panel.webview.html), true);
		for (const id of ["markdownDiff.showInline", "markdownDiff.showSideBySide"]) await fake.run(id);
		check(
			"Show Inline and Show Side by Side switch layout on the page in front",
			panel.posted.map((m) => m.type).filter((t) => t === "toggleLayout").length,
			3,
		);
		await panel.receive({ type: "layout", value: "inline" });
		await settle();
		check("once the page is inline, the toolbar offers Show Side by Side", inline().at(-1), true);
		await panel.receive({ type: "layout", value: "sides" });
		await settle();
		check("and Show Inline again once it's side by side", inline().at(-1), false);
		for (const id of ["find", "findNext", "findPrevious", "toggleMatchCase", "toggleWholeWord", "toggleRegex"])
			await fake.run("markdownDiff." + id);
		check(
			"Cmd+F, Cmd+G, Shift+Cmd+G and Option+Cmd+C, W and R reach the page's find box",
			panel.posted.filter((m) => m.type === "find").map((m) => m.option || m.action),
			["open", "next", "previous", "matchCase", "wholeWord", "regex"],
		);
		await panel.receive({ type: "open", row: 1 });
		check(
			"Cmd+clicking a block opens the text diff at its line on the new side",
			[panel.disposed, fake.executed.at(-1)[0], fake.executed.at(-1)[4].selection.start.line],
			[true, "vscode.diff", 3],
		);
		check("a diff that isn't a pull request's asks gh nothing", gh.calls, []);
	}
	{
		// The GitHub extension's addresses carry the pull request as JSON
		const prUri = (isBase) => ({
			scheme: "pr",
			path: "/repo/docs/a.md",
			query: JSON.stringify({ prNumber: 241, fileName: "docs/a.md", isBase }),
			toString: () => `pr:/repo/docs/a.md#${isBase}`,
		});
		gh.threads = [
			{
				id: "T9",
				path: "docs/a.md",
				line: 4,
				diffSide: "RIGHT",
				isResolved: false,
				isOutdated: false,
				comments: {
					nodes: [
						{
							id: "C9",
							body: "Is this true?",
							author: { login: "robin", avatarUrl: "https://avatars.example/robin" },
							createdAt: "2026-10-21T10:00:00Z",
							state: "SUBMITTED",
							reactionGroups: [
								{ content: "THUMBS_UP", viewerHasReacted: true, reactors: { totalCount: 2, nodes: [{ login: "robin" }, { login: "me" }] } },
								{ content: "EYES", viewerHasReacted: false, reactors: { totalCount: 0 } },
							],
						},
						{
							id: "C10",
							body: "Draft",
							author: { login: "me" },
							viewerCanUpdate: true,
							viewerCanDelete: true,
							state: "PENDING",
						},
					],
				},
			},
		];
		const fake = start({
			before: "# T\n\nold words\nmore",
			after: "# T\n\n\nnew words\nmore",
			original: prUri(true),
			modified: prUri(false),
		});
		await fake.run("markdownDiff.show");
		await settle();
		await settle();
		const [panel] = fake.panels;
		const threads = panel.posted.filter((m) => m.type === "threads").pop();
		check(
			"a pull request's threads on the file show under their block, on their side, with the pending count",
			threads && [
				threads.enabled,
				threads.pending,
				threads.threads.map((t) => [t.row, t.side, t.html.includes("[Is this true?]")]),
			],
			[true, 1, [[1, "right", true]]],
		);
		check("someone else's pull request offers Approve and Request changes", threads.yours, false);
		check("resolved threads are hidden at first", threads.filter, { resolved: false, unresolved: true });
		const filtered = () =>
			fake.executed.filter((e) => e[0] === "setContext" && e[1] === "markdownDiff.commentsFiltered").map((e) => e[2]);
		check("with resolved threads hidden, the toolbar shows the blue Filter Comments", filtered().at(-1), true);
		fake.answers.push((items) => items);
		await fake.run("markdownDiff.filterCommentsFiltered");
		check("once every thread shows, the toolbar shows the grey one", filtered().at(-1), false);
		check(
			"Filter Comments tells the page which threads to show",
			panel.posted.filter((m) => m.type === "filter").pop(),
			{ type: "filter", resolved: true, unresolved: true },
		);
		const hiddenKey = () => fake.executed.filter((e) => e[0] === "setContext" && e[1] === "markdownDiff.commentsHidden").map((e) => e[2]);
		check("comments show at first, so the toolbar shows the grey Hide Comments", [threads.hidden, hiddenKey().at(-1)], [false, false]);
		await fake.run("markdownDiff.hideComments");
		check(
			"Hide Comments tells the page to show the file alone, and turns its button blue",
			[panel.posted.filter((m) => m.type === "hideComments").pop(), hiddenKey().at(-1)],
			[{ type: "hideComments", hidden: true }, true],
		);
		await fake.run("markdownDiff.showComments");
		check(
			"Show Comments brings them back, and the button turns grey",
			[panel.posted.filter((m) => m.type === "hideComments").pop(), hiddenKey().at(-1)],
			[{ type: "hideComments", hidden: false }, false],
		);
		check(
			"a comment shows its author's avatar",
			threads.threads[0].html.includes('<img class="avatar" src="https://avatars.example/robin"'),
			true,
		);
		check(
			"your own comment offers Edit and Delete, marked Pending",
			["Edit", "Delete", "Pending"].map((w) => threads.threads[0].html.includes(w)),
			[true, true, true],
		);
		check(
			"a thread names its participants and shows each reaction given, yours marked",
			[
				threads.threads[0].html.includes('<span class="participants">robin and me</span>'),
				threads.threads[0].html.includes('<button class="reaction mine" data-content="THUMBS_UP" title="robin and me reacted with thumbs up emoji">👍 2</button>'),
				threads.threads[0].html.includes('class="reaction mine" data-content="EYES"') || threads.threads[0].html.includes('class="reaction" data-content="EYES"'),
			],
			[true, true, false],
		);
		gh.calls.length = 0;
		await panel.receive({ type: "comment", row: 1, side: "right", body: "Agreed" });
		const post = gh.calls.find((a) => a.includes("POST"));
		check(
			"+ posts a comment on the block's lines, on its side, at the pull request's head",
			post && post.filter((a) => /^(body|commit_id|path|line|side|start_line|start_side)=/.test(a)),
			["body=Agreed", "commit_id=abc123", "path=docs/a.md", "line=5", "side=RIGHT", "start_line=4", "start_side=RIGHT"],
		);
		panel.posted.length = 0;
		await panel.receive({ type: "reply", thread: "T9", body: "Yes", request: "q1" });
		check(
			"a reply answers its request, then the threads are drawn again",
			panel.posted.map((m) => m.type + (m.request ? ":" + m.request + ":" + (m.error || "ok") : "")),
			["done:q1:ok", "threads"],
		);
		check("and the status bar says it was posted", fake.status.at(-1), "Reply posted");
		panel.posted.length = 0;
		gh.calls.length = 0;
		await Promise.all([
			panel.receive({ type: "reply", thread: "T9", body: "Twice", request: "q7" }),
			panel.receive({ type: "reply", thread: "T9", body: "Twice", request: "q8" }),
		]);
		await panel.receive({ type: "reply", thread: "T9", body: "Twice", request: "q10" });
		check(
			"the same reply sent again while it's going, or just after, goes to GitHub once, and every send is answered",
			[
				gh.calls.filter((a) => a.join(" ").includes("addPullRequestReviewThreadReply")).length,
				panel.posted.filter((m) => m.type === "done").map((m) => m.request + ":" + (m.error || "ok")).sort(),
			],
			[1, ["q10:ok", "q7:ok", "q8:ok"]],
		);
		panel.posted.length = 0;
		gh.failLoad = true;
		await panel.receive({ type: "reply", thread: "T9", body: "Yes, again", request: "q9" });
		gh.failLoad = false;
		check(
			"when the threads can't load again after a reply, the page is told, so its button doesn't stay busy",
			panel.posted.map((m) => m.type + (m.request ? ":" + m.request : "")),
			["done:q9", "reloadFailed"],
		);
		panel.posted.length = 0;
		gh.refuse = "Can not request changes on your own pull request";
		fake.answers.push((items) => items.find((i) => i.event === "REQUEST_CHANGES"), "");
		await panel.receive({ type: "finishReview", request: "q2" });
		check(
			"a refusal goes back to the page with GitHub's message, and nothing is drawn again",
			panel.posted.map((m) => [m.type, m.error]),
			[["done", "GitHub didn't take the review: Can not request changes on your own pull request"]],
		);
		gh.refuse = undefined;
		{
			let boxAsked;
			fake.commandResults["pullRequests.finishReview"] = (arg) => ((boxAsked = arg), true);
			const picksBefore = fake.messages.filter((m) => m.level === "quickPick").length;
			panel.posted.length = 0;
			gh.calls.length = 0;
			await panel.receive({ type: "finishReview", request: "q3" });
			check(
				"a thread's Finish Review opens the overview's review box for this pull request, asking nothing in a picker and sending nothing",
				[boxAsked && typeof boxAsked.number, boxAsked && boxAsked.folder, fake.messages.filter((m) => m.level === "quickPick").length - picksBefore, panel.posted.map((m) => [m.type, m.request, m.restore]), gh.calls.length],
				["number", "/repo", 0, [["done", "q3", true]], 0],
			);
			delete fake.commandResults["pullRequests.finishReview"];
		}
		gh.calls.length = 0;
		await panel.receive({ type: "comment", row: 1, side: "right", line: 5, body: "Row" });
		check(
			"+ on one line of a block, such as a table row, posts on that line alone",
			gh.calls.find((a) => a.includes("POST")).filter((a) => /^(line|start_line)=/.test(a)),
			["line=5"],
		);
		gh.calls.length = 0;
		await panel.receive({ type: "comment", file: true, body: "Whole file" });
		check(
			"Comment on file posts on the whole file, with no line or side",
			gh.calls.find((a) => a.includes("POST")).filter((a) => /^(body|path|subject_type|line|side|start_line)=/.test(a)),
			["body=Whole file", "path=docs/a.md", "subject_type=file"],
		);
		{
			// A comment on its own while your review is pending, which GitHub
			// refuses, says why and what to do rather than gh's "Validation Failed"
			gh.refuseOnOwn = true;
			panel.posted.length = 0;
			await panel.receive({ type: "comment", file: true, body: "On its own", request: "q422" });
			gh.refuseOnOwn = false;
			const told = panel.posted.find((m) => m.type === "done" && m.request === "q422");
			check(
				"a comment GitHub refuses because your review is pending says to add it to the review",
				told && told.error,
				"GitHub didn't take the comment: you have a review in progress, so GitHub takes a new comment only into it. Use Add Review Comment, or finish your review first",
			);
		}
		gh.calls.length = 0;
		await panel.receive({ type: "comment", row: 1, side: "right", body: "Later", review: true });
		await panel.receive({ type: "reply", thread: "T9", body: "Yes, a third" });
		await panel.receive({ type: "resolve", thread: "T9", resolved: true });
		await panel.receive({ type: "edit", comment: "C10", body: "Fixed" });
		await panel.receive({ type: "delete", comment: "C10" });
		await panel.receive({ type: "react", comment: "C10", content: "HEART", add: true });
		fake.answers.push((items) => items.find((i) => i.event === "APPROVE"), "");
		await panel.receive({ type: "finishReview" });
		check("review comment, reply, resolve, edit, delete (with no question asked), reaction and submit go to GitHub", mutations(), [
			"addPullRequestReviewThread",
			"addPullRequestReviewThreadReply",
			"resolveReviewThread",
			"updatePullRequestReviewComment",
			"deletePullRequestReviewComment",
			"addReaction",
			"submitPullRequestReview",
		]);
		gh.calls.length = 0;
		await panel.receive({ type: "reply", thread: "T9", body: "Starting with this", review: true });
		const replied = gh.calls.find((a) => a[1] === "graphql" && a[3].includes("addPullRequestReviewThreadReply"));
		check(
			"Start Review on a reply, with no review pending, starts your review and puts the reply in it",
			[mutations(), !!replied && replied.includes("review=R1"), fake.status.at(-1)],
			[["addPullRequestReview", "addPullRequestReviewThreadReply"], true, "Review started"],
		);
		gh.calls.length = 0;
		await panel.receive({ type: "reply", thread: "T9", body: "Done", resolve: true });
		check("Reply and Resolve posts the reply, then resolves the thread", [mutations(), fake.status.at(-1)], [["addPullRequestReviewThreadReply", "resolveReviewThread"], "Replied and resolved"]);
		{
			gh.refuseResolve = true;
			panel.posted.length = 0;
			fake.messages.length = 0;
			await panel.receive({ type: "reply", thread: "T9", body: "Done too", resolve: true, request: "q19" });
			gh.refuseResolve = false;
			check(
				"a reply GitHub took whose conversation it didn't resolve is done, so it isn't sent again, and says what failed",
				[panel.posted.find((m) => m.type === "done").error, fake.messages.map((m) => m.text), fake.status.at(-1)],
				[undefined, ["GitHub took the reply but didn't resolve the conversation: no resolving"], "Reply posted"],
			);
		}
		// Discard review asks first, and only Discard deletes it on GitHub
		gh.calls.length = 0;
		panel.posted.length = 0;
		fake.answers.push(undefined);
		await panel.receive({ type: "discard", request: "q20" });
		const kept = [mutations(), panel.posted.filter((m) => m.type === "done").map((m) => [m.request, !!m.restore])];
		fake.answers.push("Discard Review");
		await panel.receive({ type: "discard", request: "q21" });
		check(
			"Discard review asks before deleting your pending review on GitHub, and leaves it when you don't say Discard Review",
			[kept, mutations(), gh.calls.find((a) => a[1] === "graphql" && a[3].includes("deletePullRequestReview(")).includes("id=R1"), fake.status.at(-1)],
			[[[], [["q20", true]]], ["deletePullRequestReview"], true, "Review discarded"],
		);
		gh.calls.length = 0;
		await panel.receive({ type: "comment", file: true, body: "Whole file, later", review: true });
		check(
			"and into your review as a thread on the file",
			gh.calls.some((a) => a.join(" ").includes("addPullRequestReviewThread") && a.join(" ").includes("subjectType: FILE")),
			true,
		);
		fake.executed.length = 0;
		await panel.receive({ type: "openReview" });
		check("Go to Review opens the pull request's overview page in the Pull Requests extension", fake.executed, [
			["pullRequests.openOverview", { number: 241 }],
		]);
		await panel.receive({ type: "copyLink", url: "https://github.com/owner/repo/pull/241#discussion_r9" });
		await panel.receive({ type: "copyLink", url: "command:workbench.action.quit" });
		check("Copy link puts the comment's GitHub address on the clipboard, says so, and copies nothing else", [fake.clipboardText, fake.status.at(-1)], ["https://github.com/owner/repo/pull/241#discussion_r9", "Link copied"]);
	}
	{
		// A long file changed on one line: GitHub takes a comment only on the
		// diff's lines, the changed one and the 3 either side
		const prUri = (isBase) => ({
			scheme: "pr",
			path: "/repo/docs/long.md",
			query: JSON.stringify({ prNumber: 241, fileName: "docs/long.md", isBase }),
			toString: () => `pr:/repo/docs/long.md#${isBase}`,
		});
		const kept = gh.threads;
		gh.threads = [];
		const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}.`);
		const before = paragraphs.join("\n\n");
		const after = paragraphs.map((p, i) => (i === 10 ? "Paragraph eleven, changed." : p)).join("\n\n");
		const fake = start({ before, after, original: prUri(true), modified: prUri(false) });
		await fake.run("markdownDiff.show");
		await settle();
		await settle();
		const [panel] = fake.panels;
		const threads = panel.posted.filter((m) => m.type === "threads").pop();
		check("the page is told the lines of each side GitHub takes a comment on", threads && threads.commentable, { left: [[18, 23]], right: [[18, 23]] });
		gh.calls.length = 0;
		panel.posted.length = 0;
		await panel.receive({ type: "comment", row: 0, side: "right", body: "Far from the change", request: "f1" });
		check(
			"a comment on a block outside the diff's lines is refused before GitHub is asked, saying why",
			[gh.calls.some((a) => a.includes("POST")), panel.posted.filter((m) => m.type === "done").map((m) => m.error)],
			[false, ["GitHub takes comments only on the lines this pull request changes and the 3 lines around them"]],
		);
		gh.threads = kept;
	}
	{
		// GitHub taking DELAY ms over every call: what's sent shows on the
		// page, its button back, once the one call that sends it is answered,
		// and the threads loaded again come after the next
		const DELAY = 80;
		const prUri = (isBase) => ({
			scheme: "pr",
			path: "/repo/docs/a.md",
			query: JSON.stringify({ prNumber: 241, fileName: "docs/a.md", isBase }),
			toString: () => `pr:/repo/docs/a.md#${isBase}`,
		});
		const kept = { threads: gh.threads, pending: gh.pending };
		gh.threads = [
			{
				id: "T9",
				path: "docs/a.md",
				line: 4,
				diffSide: "RIGHT",
				isResolved: false,
				isOutdated: false,
				comments: { nodes: [{ id: "C9", body: "Is this true?", author: { login: "robin" }, state: "SUBMITTED" }] },
			},
		];
		gh.pending = "R1";
		const fake = start({ before: "# T\n\nold words\nmore", after: "# T\n\n\nnew words\nmore", original: prUri(true), modified: prUri(false) });
		await fake.run("markdownDiff.show");
		for (let i = 0; i < 4; i++) await settle();
		const [panel] = fake.panels;
		gh.answers = true;
		gh.delay = DELAY;
		// Each message that reached the page, with how many of GitHub's answers
		// had come back since the page sent its own
		const timed = async (msg) => {
			// Nothing asked earlier, such as the window's first load, still to
			// come back and be counted
			for (let quiet = 0, tries = 0; quiet < 2 && tries < 300; quiet = gh.waiting ? 0 : quiet + 1, tries++) await new Promise((resolve) => setTimeout(resolve, 10));
			const at = [];
			const push = panel.posted.push.bind(panel.posted);
			panel.posted.push = (m) => (at.push({ m, answered: gh.answered }), push(m));
			gh.calls.length = 0;
			gh.answered = 0;
			await panel.receive(msg);
			panel.posted.push = push;
			return at;
		};
		const shownBy = (at, text) => at.find(({ m }) => m.type === "threads" && m.threads.some((t) => t.html.includes(text)));
		const quick = (at, request, text) => {
			const done = at.find(({ m }) => m.type === "done" && m.request === request);
			const shown = shownBy(at, text);
			const last = at.filter(({ m }) => m.type === "threads").pop();
			return [!!done && done.answered === 1, !!shown && shown.answered === 1, !!last && last.answered >= 2];
		};
		let at = await timed({ type: "comment", row: 1, side: "right", body: "Posted at once", request: "t1" });
		check(
			"a comment posted at once shows after the one call that posts it, without asking for the head, and the threads load again after",
			[...quick(at, "t1", "Posted at once"), gh.calls.some((a) => a[0] === "pr"), gh.calls.find((a) => a.includes("POST")).includes("commit_id=abc123")],
			[true, true, true, false, true],
		);
		at = await timed({ type: "comment", row: 1, side: "right", body: "Into the review", review: true, request: "t2" });
		check("a review comment shows after the one call that adds it, marked Pending", [...quick(at, "t2", "Into the review"), shownBy(at, "Into the review").m.pending], [true, true, true, 1]);
		at = await timed({ type: "reply", thread: "T9", body: "Quick reply", request: "t3" });
		check("a reply shows after the one call that sends it", quick(at, "t3", "Quick reply"), [true, true, true]);
		at = await timed({ type: "edit", comment: "C9", body: "Edited at once", request: "t4" });
		check("an edit shows after the one call that saves it", quick(at, "t4", "Edited at once"), [true, true, true]);
		// Pushed since the review was loaded: GitHub refuses the commit, so the
		// head is asked for and the comment goes once more there
		gh.headNow = "def456";
		at = await timed({ type: "comment", row: 1, side: "right", body: "After a push", request: "t5" });
		check(
			"a comment refused at a commit that's no longer the head goes again at the head GitHub gives",
			[gh.calls.filter((a) => a.includes("POST")).map((a) => a.find((x) => x.startsWith("commit_id="))), !!shownBy(at, "After a push")],
			[["commit_id=abc123", "commit_id=def456"], true],
		);
		// Pushed from this worktree since: its upstream has moved, so the head
		// is asked for first and the comment goes there at the first try
		gh.upstream = "def456";
		at = await timed({ type: "comment", row: 1, side: "right", body: "After my push", request: "t6" });
		check(
			"a comment after a push from this worktree goes at the new head, without being refused first",
			[gh.calls.filter((a) => a.includes("POST")).map((a) => a.find((x) => x.startsWith("commit_id="))), gh.calls.some((a) => a[0] === "pr")],
			[["commit_id=def456"], true],
		);
		gh.upstream = undefined;
		gh.headNow = undefined;
		gh.delay = 0;
		// Two comments quickly: the threads loaded after the first, which GitHub
		// answers last and without the second, don't take the second off the page
		const posted = (body) => ({
			id: "T-" + body,
			path: "docs/a.md",
			line: 4,
			diffSide: "RIGHT",
			isResolved: false,
			isOutdated: false,
			comments: { nodes: [{ id: "C-" + body, body, author: { login: "me" }, state: "SUBMITTED" }] },
		});
		gh.onPost = (body) => gh.threads.push(posted(body));
		gh.loadDelays = [150, 0];
		const lastThreads = () => panel.posted.filter((m) => m.type === "threads").pop();
		const first = panel.receive({ type: "comment", row: 1, side: "right", body: "Quick first", request: "q1" });
		for (let i = 0; i < 20 && !panel.posted.some((m) => m.type === "done" && m.request === "q1"); i++) await settle();
		const second = panel.receive({ type: "comment", row: 1, side: "right", body: "Quick second", request: "q2" });
		await Promise.all([first, second]);
		await new Promise((r) => setTimeout(r, 200));
		const drawn = panel.posted.filter((m) => m.type === "threads").map((m) => m.threads.some((t) => t.html.includes("Quick second")));
		check(
			"two comments in a row: once the second shows, no load of the threads started before it takes it off the page, even for a moment",
			[drawn.indexOf(true) >= 0, drawn.slice(drawn.indexOf(true)).every(Boolean), lastThreads().threads.some((t) => t.html.includes("Quick first"))],
			[true, true, true],
		);
		gh.onPost = undefined;
		gh.loadDelays = undefined;
		gh.answers = false;
		gh.delay = 0;
		Object.assign(gh, kept);
	}
	{
		const fake = start({ before: "a", after: "b", tab: false });
		const { vscode } = fake;
		// The file on disk
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => "b" });
		gh.calls.length = 0;
		const panel = await fake.openCustomEditor("markdownDiff.file", vscode.Uri.file("/repo/docs/a.md"));
		for (let i = 0; i < 8; i++) await settle();
		const threads = panel.posted.filter((m) => m.type === "threads").pop();
		check(
			"a Markdown file opens rendered in one column, with the pull request's threads and + as the pull request adds it",
			[
				/<body class="vscode-body inline single"/.test(panel.webview.html),
				threads && threads.threads.map((t) => [t.row, t.side]),
				threads && threads.canAdd,
			],
			[true, [[0, "right"]], true],
		);
		gh.noBase = true;
		const noBase = await fake.openCustomEditor("markdownDiff.file", vscode.Uri.file("/repo/docs/a.md"));
		for (let i = 0; i < 8; i++) await settle();
		gh.noBase = false;
		const shown = shownThreads(noBase);
		check(
			"with no origin/<base> to compare with, the file still shows its threads, taking no new ones",
			[shown && shown.threads.length, shown && shown.canAdd],
			[1, false],
		);
		noBase.dispose();
		gh.unrelatedBase = "origin";
		const unrelated = await fake.openCustomEditor("markdownDiff.file", vscode.Uri.file("/repo/docs/a.md"));
		for (let i = 0; i < 8; i++) await settle();
		gh.unrelatedBase = undefined;
		const fresh = shownThreads(unrelated);
		check(
			"a file new on a branch sharing no commit with origin/main still takes new comments, from where it left the pull request's base",
			[fresh && fresh.threads.length, fresh && fresh.canAdd],
			[1, true],
		);
		unrelated.dispose();
		gh.calls.length = 0;
		const again = await fake.openCustomEditor("markdownDiff.file", vscode.Uri.file("/repo/docs/a.md"));
		for (let i = 0; i < 8; i++) await settle();
		check(
			"GitHub is asked about the branch's pull request once",
			gh.calls.filter((a) => a[1] === "graphql" && a[3].includes("baseRefName")),
			[],
		);
		// A push adds a file to the pull request
		gh.head = "def456";
		gh.files = ["docs/a.md", "docs/new.md"];
		await again.receive({ type: "refresh", request: "r1" });
		for (let i = 0; i < 8; i++) await settle();
		const added = await fake.openCustomEditor("markdownDiff.file", vscode.Uri.file("/repo/docs/new.md"));
		for (let i = 0; i < 8; i++) await settle();
		check(
			"once the branch has moved on, its files are asked again, so a file a push added shows its comments",
			[gh.calls.filter((a) => a[1] === "graphql" && a[3].includes("baseRefName")).length, added.posted.some((m) => m.type === "threads")],
			[1, true],
		);
		added.dispose();
		gh.head = undefined;
		gh.files = undefined;
		await again.receive({ type: "position", line: 3, fraction: 0.2 });
		await again.receive({ type: "open", row: 0 });
		check(
			"Cmd+click opens the text editor in place of the page",
			[fake.executed.at(-1).slice(0, 3).map(String), again.disposed],
			[["vscode.openWith", "file:///repo/docs/a.md", "default"], true],
		);
		{
			// Go Back from that text: the page again, at the block you were
			// reading, and Go Forward from there: the text again
			const aUri = vscode.Uri.file("/repo/docs/a.md");
			const front = (input) => {
				vscode.window.tabGroups.activeTabGroup.activeTab = { label: "a.md", input, group: { viewColumn: 1 } };
				fake.fireTabsChanged({ changed: [] });
			};
			const context = (key) =>
				fake.executed.filter((e) => Array.isArray(e) && e[0] === "setContext" && e[1] === key).map((e) => e[2]).at(-1);
			const opened = () => fake.executed.filter((e) => Array.isArray(e) && e[0] === "vscode.openWith").at(-1).slice(0, 3).map(String);
			front(new vscode.TabInputText(aUri));
			check("with the text Cmd+click opened in front, Go Back's key returns to the page", context("markdownDiff.backToPage"), true);
			await fake.run("markdownDiff.goBack");
			check("Go Back opens the file's page again", opened(), ["vscode.openWith", "file:///repo/docs/a.md", "markdownDiff.file"]);
			const back = await fake.openCustomEditor("markdownDiff.file", aUri);
			for (let i = 0; i < 8; i++) await settle();
			check("at the block you were reading", /let revealing = 3;/.test(back.webview.html), true);
			front(new vscode.TabInputCustom(aUri, "markdownDiff.file"));
			check("from the page Go Back returned to, Go Forward's key goes to the text again", context("markdownDiff.forwardToText"), true);
			await fake.run("markdownDiff.goForward");
			check("Go Forward opens the text again", opened(), ["vscode.openWith", "file:///repo/docs/a.md", "default"]);
			front(new vscode.TabInputText(vscode.Uri.file("/repo/docs/other.md")));
			check(
				"once another file is in front, Go Back and Go Forward are VS Code's own again",
				[context("markdownDiff.backToPage"), context("markdownDiff.forwardToText")],
				[false, false],
			);
		}
		const closing = await fake.openCustomEditor("markdownDiff.file", vscode.Uri.file("/repo/docs/a.md"));
		closing.dispose();
		for (let i = 0; i < 8; i++) await settle();
		check(
			"a page closed while its comments load says nothing",
			fake.messages.map((m) => m.text).filter((t) => /comments/.test(t)),
			[],
		);
		const other = await fake.openCustomEditor("markdownDiff.file", vscode.Uri.file("/repo/docs/b.md"));
		for (let i = 0; i < 8; i++) await settle();
		check(
			"a file the pull request doesn't change has no comments",
			other.posted.filter((m) => m.type === "threads").length,
			0,
		);
	}
	{
		// The file in the worktree has a line the pull request's head doesn't,
		// above the commented one: GitHub's line 5 is the worktree's line 7
		const atHead = "# Notes\n\nFirst point\n\nSecond point\n\nThird point";
		const local = "Draft note\n\n# Notes\n\nFirst point\n\nSecond point\n\nThird point";
		const kept = { threads: gh.threads, answers: gh.answers };
		gh.threads = [
			{
				id: "T5",
				path: "docs/a.md",
				line: 5,
				diffSide: "RIGHT",
				isResolved: false,
				isOutdated: false,
				comments: { nodes: [{ id: "C5", body: "On the second point", author: { login: "reviewer" }, state: "SUBMITTED" }] },
			},
		];
		gh.atHead = atHead;
		gh.answers = true;
		const fake = start({ before: "a", after: "b", tab: false });
		const { vscode } = fake;
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => local });
		const panel = await fake.openCustomEditor("markdownDiff.file", vscode.Uri.file("/repo/docs/a.md"));
		for (let i = 0; i < 12; i++) await settle();
		const placed = shownThreads(panel).threads.find((t) => t.html.includes("On the second point"));
		check(
			"a comment on the head's line goes on the same text in the worktree's file, when a line above it was added there",
			[placed && placed.row, placed && placed.line],
			[3, 7],
		);
		gh.calls.length = 0;
		await panel.receive({ type: "comment", row: 4, side: "right", line: 9, body: "On the third point", request: "n1" });
		for (let i = 0; i < 8; i++) await settle();
		const post = gh.calls.find((a) => a.includes("POST"));
		check("a new comment on the worktree's line 9 is posted on the head's line 7", post && post.find((a) => a.startsWith("line=")), "line=7");
		gh.atHead = undefined;
		Object.assign(gh, kept);
	}
	{
		const fake = start({ before: "a", after: "b", tab: false });
		const { vscode } = fake;
		// The file at an old commit, as the GitHub Pull Requests extension opens
		// it from an outdated comment
		vscode.workspace.registerTextDocumentContentProvider("review", { provideTextDocumentContent: () => "# Old\n\nOld text" });
		const at = (commit, line, id) => ({
			id,
			path: "docs/a.md",
			line: null,
			originalLine: line,
			diffSide: "RIGHT",
			isResolved: false,
			isOutdated: true,
			comments: { nodes: [{ id: id + "c", body: id, author: { login: "robin" }, state: "SUBMITTED", originalCommit: { oid: commit } }] },
		});
		const saved = gh.threads;
		gh.threads = [at("e6638b36aaaa", 3, "T1"), at("ffff0000", 1, "T2")];
		const uri = vscode.Uri.from({
			scheme: "review",
			path: "/commit~e6638b36/docs/a.md",
			query: JSON.stringify({ path: "docs/a.md", commit: "e6638b36aaaa", base: false, isOutdated: true, rootPath: "/repo" }),
		});
		const panel = await fake.openCustomEditor("markdownDiff.file", uri);
		for (let i = 0; i < 8; i++) await settle();
		const threads = panel.posted.filter((m) => m.type === "threads").pop();
		check(
			"a file opened from an outdated comment renders, says it's outdated, and shows only that commit's threads, taking no new ones",
			[
				/<p>\[Old text\]<\/p>/.test(panel.webview.html),
				/Outdated - showing commit <code>e6638b3<\/code>/.test(panel.webview.html),
				threads && threads.threads.map((t) => [t.row, t.side]),
				threads && threads.canAdd,
			],
			[true, true, [[1, "right"]], false],
		);
		await panel.receive({ type: "openLatest" });
		check(
			"Open latest opens the file as it is now, rendered, in the page's place",
			[fake.executed.filter((e) => e[0] !== "setContext").at(-1).slice(0, 3).map(String), panel.disposed],
			[["vscode.openWith", "file:///repo/docs/a.md", "markdownDiff.file"], true],
		);
		gh.threads = saved;
	}
	{
		// A file the pull request no longer changes, opened at the commit its
		// resolved, outdated threads were left on, as on a real pull request
		const fake = start({ before: "a", after: "b", tab: false });
		const { vscode } = fake;
		vscode.workspace.registerTextDocumentContentProvider("review", { provideTextDocumentContent: () => "# Old\n\nOld text" });
		const saved = [gh.threads, gh.files];
		gh.files = ["docs/other.md"];
		gh.threads = [
			{
				id: "T1",
				path: "docs/gone.md",
				line: null,
				originalLine: 3,
				diffSide: "RIGHT",
				isResolved: true,
				isOutdated: true,
				comments: { nodes: [{ id: "T1c", body: "On the old text", author: { login: "robin" }, state: "SUBMITTED", originalCommit: { oid: "e6638b36aaaa" } }] },
			},
		];
		const uri = vscode.Uri.from({
			scheme: "review",
			path: "/commit~e6638b36/docs/gone.md",
			query: JSON.stringify({ path: "docs/gone.md", commit: "e6638b36aaaa", base: false, isOutdated: true, rootPath: "/repo" }),
		});
		const panel = await fake.openCustomEditor("markdownDiff.file", uri);
		for (let i = 0; i < 8; i++) await settle();
		const threads = panel.posted.filter((m) => m.type === "threads").pop();
		check(
			"a file the pull request no longer changes still shows its threads at the commit they were left on",
			threads && threads.threads.map((t) => [t.row, t.side]),
			[[1, "right"]],
		);
		[gh.threads, gh.files] = saved;
	}
	{
		const fake = start({ before: "a", after: "b", tab: false });
		const { vscode } = fake;
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => "b" });
		vscode.workspace.registerTextDocumentContentProvider("review", { provideTextDocumentContent: () => "# Old\n\nOld text" });
		const thread = (id, path, { line = null, originalLine, outdated = false, resolved = false, replies = 0 }) => ({
			id,
			path,
			line,
			originalLine,
			diffSide: "RIGHT",
			isResolved: resolved,
			isOutdated: outdated,
			comments: {
				nodes: Array.from({ length: replies + 1 }, (_, i) => ({
					id: `${id}c${i}`,
					body: i ? "Reply" : `Comment ${id}\non two lines`,
					author: { login: i ? "you" : "robin" },
					createdAt: new Date(Date.now() - 7 * 86400000).toISOString(),
					state: "SUBMITTED",
					originalCommit: { oid: "e6638b36aaaa" },
				})),
			},
		});
		const saved = gh.threads;
		gh.threads = [
			thread("T1", "docs/a.md", { originalLine: 95, outdated: true, replies: 2 }),
			thread("T2", "docs/a.md", { line: 7, originalLine: 5 }),
			thread("T3", "src/z.ts", { line: 4, originalLine: 4, resolved: true }),
		];
		const view = fake.treeViews["markdownDiff.comments"];
		view.fireVisible(true);
		check("the list says it's loading until GitHub answers", view.message, "Loading comments…");
		for (let i = 0; i < 8; i++) await settle();
		const tree = () =>
			view.provider.getChildren().map((file) => {
				const item = view.provider.getTreeItem(file);
				return [item.label, view.provider.getChildren(file).map((t) => view.provider.getTreeItem(t))];
			});
		check(
			"the Review Comments list shows the pull request's unresolved threads by file, in line order, when it comes into view",
			tree().map(([file, threads]) => [file, threads.map((t) => [t.label, t.description, t.iconPath.id])]),
			[
				[
					"a.md",
					[
						["robin: Comment T2 on two lines", "Ln 7 · last week", "comment-unresolved"],
						["robin: Comment T1 on two lines", "Ln 95 · Outdated · last week", "comment-unresolved"],
					],
				],
			],
		);
		check(
			"its tab counts the unresolved threads, and the list says how many of them the filter shows",
			[view.badge, view.message],
			[{ value: 2, tooltip: "2 unresolved comments" }, "Showing 2 of 3"],
		);
		{
			const calls = gh.calls.length;
			const base = await fake.run("markdownDiff.pullRequestBase", "/repo");
			check("Better Search gets the pull request's base as the list last loaded it", [base && typeof base.base, base && typeof base.baseOid], ["string", "string"]);
			const comments = await fake.run("markdownDiff.commentsFor", "/repo");
			check(
				"Better Search gets every thread as the list last loaded it, with what opening one needs, without asking GitHub",
				[
					comments.map((t) => [t.root, t.path, t.line, t.side, t.commit, t.outdated, t.resolved, t.comments.length, t.comments[0].author]),
					gh.calls.slice(calls).every((args) => args[0] === "rev-parse"),
				],
				[
					[
						["/repo", "docs/a.md", 95, "right", "e6638b36aaaa", true, false, 3, "robin"],
						["/repo", "docs/a.md", 7, "right", "e6638b36aaaa", false, false, 1, "robin"],
						["/repo", "src/z.ts", 4, "right", "e6638b36aaaa", false, true, 1, "robin"],
					],
					true,
				],
			);
		}
		{
			// Next and Previous Thread step through the unresolved threads, file
			// by file then by line, wrapping round, each opened where it sits
			const status = () => fake.status.at(-1);
			const steps = [];
			for (const command of ["markdownDiff.nextThread", "markdownDiff.nextThread", "markdownDiff.nextThread", "markdownDiff.previousThread"]) {
				await fake.run(command);
				steps.push(status());
			}
			check(
				"Next and Previous Thread step through the unresolved threads in order, wrapping round, saying where they are",
				steps,
				["Thread 1 of 2", "Thread 2 of 2", "Thread 1 of 2", "Thread 2 of 2"],
			);
			check(
				"each opens its file rendered, a Markdown file at its thread",
				fake.executed.filter((e) => e[0] === "vscode.openWith").at(-1)[2],
				"markdownDiff.file",
			);
			check(
				"the Review Comments list has one title button, Next, with a comment icon, Previous staying on its key",
				[
					pkg.contributes.menus["view/title"].filter((m) => /Thread$/.test(m.command)).map((m) => [m.command, m.when]),
					pkg.contributes.commands.find((c) => c.command === "markdownDiff.nextThread").icon,
					pkg.contributes.keybindings.some((k) => k.command === "markdownDiff.previousThread"),
				],
				[[["markdownDiff.nextThread", "view == markdownDiff.comments && markdownDiff.hasComments"]], "$(comment-unresolved)", true],
			);
		}
		{
			const [current, outdated] = view.provider.getChildren(view.provider.getChildren()[0]);
			const decoration = (node) => fake.fileDecorationProviders[0].provideFileDecoration(view.provider.getTreeItem(node).resourceUri);
			const reply = view.provider.getChildren(outdated)[0];
			const replyItem = view.provider.getTreeItem(reply);
			check(
				"a thread's replies sit on a row under it, saying who replied last and when, and open the thread",
				[
					view.provider.getTreeItem(outdated).collapsibleState,
					view.provider.getTreeItem(current).collapsibleState,
					view.provider.getChildren(current),
					[replyItem.label, replyItem.description, replyItem.command.arguments[0].line, replyItem.iconPath.id],
					view.provider.getChildren(reply),
				],
				[2, 0, [], ["2 replies", "Last reply from you · last week", 95, "indent"], []],
			);
			check(
				"a long comment is cut short, so its line and age stay in view, and the whole of it is in the tooltip",
				(({ label, tooltip }) => [label.length, label.endsWith("…"), tooltip.value.endsWith("x".repeat(200))])(
					view.provider.getTreeItem({ ...current, body: "x".repeat(200) }),
				),
				[7 + 60, true, true],
			);
			check(
				"a suggested change reads as one in the list, with the words around it",
				["```suggestion\r\n```", "Shorter:\n```suggestion\nless\n```"].map(
					(body) => view.provider.getTreeItem({ ...current, body }).label,
				),
				["robin: Suggested change", "robin: Shorter: Suggested change"],
			);
			check(
				"an outdated thread is coloured as a warning, a current one isn't",
				[decoration(outdated) && [decoration(outdated).badge, decoration(outdated).tooltip, decoration(outdated).color.id], decoration(current)],
				[["!", "Outdated", "editorWarning.foreground"], undefined],
			);
			const link = "https://github.com/o/r/pull/7#discussion_r1";
			fake.clipboardText = "";
			await fake.run("markdownDiff.copyThreadLink", { ...current, url: link });
			await fake.run("markdownDiff.openThreadOnGitHub", { ...current, url: link });
			check("right-clicking a row copies its comment's link, or opens it on GitHub", [fake.clipboardText, fake.opened.at(-1)], [link, link]);
			gh.calls.length = 0;
			await fake.run("markdownDiff.resolveThread", current);
			for (let i = 0; i < 8; i++) await settle();
			check(
				"Resolve on a thread resolves it on GitHub, then asks GitHub for the list again",
				[mutations(), gh.calls.some((a) => a[1] === "graphql" && a[3].startsWith("query=query"))],
				[["resolveReviewThread"], true],
			);
			gh.calls.length = 0;
			await fake.run("markdownDiff.reopenThread", current);
			for (let i = 0; i < 8; i++) await settle();
			check("Reopen unresolves it", mutations(), ["unresolveReviewThread"]);
		}
		let page;
		fake.commandResults["vscode.openWith"] = async (u, viewType) => {
			if (!page || page.disposed || String(page.uri) !== String(u)) page = await fake.openCustomEditor(viewType, u);
			page.uri = u;
		};
		const lastOpen = () => fake.executed.filter((e) => Array.isArray(e) && e[0] === "vscode.openWith").at(-1).slice(0, 3).map(String);
		const click = async (n) => {
			const item = tree()[0][1][n];
			await fake.run(item.command.command, ...item.command.arguments);
			for (let i = 0; i < 8; i++) await settle();
		};
		await click(1);
		check(
			"clicking an outdated thread opens its file rendered at the commit it was left on, at its line",
			[
				(({ scheme, path, query }) => [scheme, path, JSON.parse(query)])(fake.executed.filter((e) => e[0] === "vscode.openWith").at(-1)[1]),
				/Outdated - showing commit <code>e6638b3<\/code>/.test(page.webview.html),
				/let revealing = 95;/.test(page.webview.html),
			],
			[
				[
					"markdownDiff-git",
					"/@e6638b3/docs/a.md",
					{ path: "docs/a.md", ref: "e6638b36aaaa", commit: "e6638b36aaaa", base: false, isOutdated: true, rootPath: "/repo" },
				],
				true,
				true,
			],
		);
		const first = page;
		await click(1);
		check(
			"clicking it again with its page open scrolls that page",
			[page === first, page.posted.filter((m) => m.type === "reveal")],
			[true, [{ type: "reveal", line: 95, side: "right" }]],
		);
		await click(0);
		check(
			"clicking a current thread opens the file on disk rendered, at its line now",
			[lastOpen(), /let revealing = 7;/.test(page.webview.html)],
			[["vscode.openWith", "file:///repo/docs/a.md", "markdownDiff.file"], true],
		);
		{
			const panels = fake.panels.length;
			await fake.run("markdownDiff.openComment", { root: "/repo", path: "docs/a.md", line: 3, side: "left", commit: "e6638b36aaaa", outdated: false });
			for (let i = 0; i < 8; i++) await settle();
			const diff = fake.panels[panels];
			check(
				"clicking a comment on a removed line opens the file's changes since the base, at that line of the old side",
				[diff && diff.title, diff && /let revealing = 3; let revealingSide = "left";/.test(diff.webview.html)],
				["a.md (rendered diff)", true],
			);
		}
		{
			await fake.run("markdownDiff.openComment", { root: "/repo", path: "config/workspace.yaml", line: null, side: "right", commit: "e6638b36aaaa", outdated: false });
			const opened = fake.executed.filter((e) => e[0] === "vscode.open").at(-1);
			check("clicking a comment on a whole file that isn't Markdown opens it at the top", [opened && String(opened[1]), opened && opened[2]], ["file:///repo/config/workspace.yaml", {}]);
		}
		{
			// A branch sharing no commit with origin/main: the old side from
			// where it left the pull request's base commit
			gh.unrelatedBase = "origin";
			const before = fake.executed.length;
			await fake.run("markdownDiff.openComment", { root: "/repo", path: "src/z.ts", line: 2, side: "left", commit: "e6638b36aaaa", outdated: false }).catch(() => {});
			gh.unrelatedBase = undefined;
			const opened = fake.executed.slice(before).find((e) => e[0] === "vscode.diff");
			check(
				"a removed line's comment opens its changes when the branch shares no commit with origin/main",
				[opened && opened[3], opened && JSON.parse(opened[1].query).ref],
				["z.ts (since the base)", "base1"],
			);
		}
		fake.answers.push((items) => items);
		await fake.run("markdownDiff.filterComments");
		for (let i = 0; i < 8; i++) await settle();
		const files = () => view.provider.getChildren().map((f) => f.path);
		check("the comment filter shows resolved threads in the list too", files(), ["docs/a.md", "src/z.ts"]);
		{
			const labels = () => view.provider.getChildren().flatMap((f) => view.provider.getChildren(f).map((t) => view.provider.getTreeItem(t).label));
			const context = () => fake.executed.filter((e) => e[0] === "setContext" && e[1] === "markdownDiff.commentSearch").at(-1)[2];
			const calls = gh.calls.length;
			await fake.run("markdownDiff.searchComments");
			let box = fake.inputBoxes.at(-1);
			box.setValue("t2");
			check(
				"the text filter keeps only threads whose comments hold the text, in any case, says so above the list, and shows its clear button",
				[labels(), view.message, context(), gh.calls.length === calls],
				[["robin: Comment T2 on two lines"], 'Filter: "t2" · Showing 1 of 3', true, true],
			);
			box.accept();
			await fake.run("markdownDiff.searchComments");
			box = fake.inputBoxes.at(-1);
			check("it opens again with the text it has", box.value, "t2");
			box.setValue("YOU");
			check("a reply's author matches too", labels(), ["robin: Comment T1 on two lines"]);
			box.hide();
			check("clicking a result closes the box and keeps what was typed", labels(), ["robin: Comment T1 on two lines"]);
			await fake.run("markdownDiff.searchComments");
			fake.inputBoxes.at(-1).setValue("nothing like it");
			fake.inputBoxes.at(-1).accept();
			check("a text nothing holds says so", [labels(), view.message], [[], 'Filter: "nothing like it" · No comments match.']);
			await fake.run("markdownDiff.clearCommentSearch");
			check("clearing it shows every thread again and hides the clear button", [labels().length, view.message, context()], [3, undefined, false]);
			let offered;
			const boxes = fake.inputBoxes.length;
			fake.answers.push((items) => ((offered = items.map((i) => [i.label, !!i.picked])), items));
			await fake.run("markdownDiff.filterCommentList");
			check(
				"the list's one funnel offers By Text first, then the pages' filters, and By Text ticked opens the text box",
				[offered, fake.inputBoxes.length === boxes + 1],
				[[["$(search) By Text…", false], ["Show Resolved", true], ["Show Unresolved", true]], true],
			);
			fake.inputBoxes.at(-1).setValue("t2");
			fake.inputBoxes.at(-1).accept();
			fake.answers.push((items) => ((offered = items.map((i) => [i.label, i.description])), items.filter((i) => i.key !== "text")));
			await fake.run("markdownDiff.filterCommentList");
			check("it shows the text set, and By Text unticked clears it", [offered[0], labels().length, context()], [["$(search) By Text…", '"t2"'], 3, false]);
		}
		const resolved = view.provider.getTreeItem(view.provider.getChildren(view.provider.getChildren()[1])[0]);
		await fake.run(resolved.command.command, ...resolved.command.arguments);
		check(
			"a resolved thread has the plain comment icon, as the Comments panel gives it, and a file that isn't Markdown opens as text at the line",
			[resolved.iconPath.id, fake.executed.at(-1)[0], String(fake.executed.at(-1)[1]), fake.executed.at(-1)[2].selection.start.line],
			["comment", "vscode.open", "file:///repo/src/z.ts", 3],
		);
		const hasComments = () =>
			fake.executed.filter((e) => e[0] === "setContext" && e[1] === "markdownDiff.hasComments").map((e) => e[2]);
		check("a list with threads shows its title buttons", hasComments(), [true]);
		gh.threads = [];
		await fake.run("markdownDiff.refreshComments");
		for (let i = 0; i < 8; i++) await settle();
		check(
			"Refresh asks GitHub again, and an empty list says why, with no count",
			[files(), view.message, view.badge],
			[[], "No review comments on this branch's pull request.", undefined],
		);
		check("an empty list hides every title button but Refresh", hasComments(), [true, false]);
		check(
			"one funnel and Next Unresolved Comment wait for a thread, or the funnel for a text filter set; Refresh doesn't",
			pkg.contributes.menus["view/title"]
				.filter((m) => /view == markdownDiff\.comments/.test(m.when))
				.map((m) => [m.command, m.when.replace(/^view == markdownDiff\.comments && /, "")]),
			[
				["markdownDiff.filterCommentList", "(markdownDiff.hasComments || markdownDiff.commentSearch)"],
				["markdownDiff.nextThread", "markdownDiff.hasComments"],
				["markdownDiff.refreshComments", "view == markdownDiff.comments"],
			],
		);
		gh.threads = saved;
	}
	{
		const fake = start({ before: "1. Item\n\n    old words here", after: "1. Item\n\n    new words here" });
		await fake.run("markdownDiff.show");
		check(
			"a list renders as one block with the paragraph indented under its item, its words marked",
			fake.panels[0].webview.html.includes("<p>[1. Item\n\n    <del>old</del> words here]</p>"),
			true,
		);
	}
	{
		const fake = start({ before: "", after: "# New\n\nText" });
		fake.settings["markdown.preview.fontSize"] = 13;
		await fake.run("markdownDiff.show");
		check(
			"the page takes your Markdown preview's font size",
			fake.panels[0].webview.html.includes("--markdown-font-size: 13px"),
			true,
		);
		check(
			"a file the diff adds whole shows alone, inline, without the green",
			/<body class="vscode-body inline single"/.test(fake.panels[0].webview.html),
			true,
		);
	}
	{
		const fake = start({ before: "Para one\n\n```\na\nb\n```", after: "Para one\n\n```\na\nc\n```" });
		await fake.run("markdownDiff.show");
		const [panel] = fake.panels;
		check(
			"a changed code block marks its lines, each side its own",
			[...panel.webview.html.split('<div id="inline">')[0].matchAll(/<span class="dl (\w+)[^"]*"[^>]*>([^<]*)<\/span>/g)].map(
				(m) => m[1] + ":" + m[2],
			),
			["same:a", "removed:b", "same:a", "added:c"],
		);
		// The file changes on disk: the page is drawn again with the new text
		fake.texts.after = "Para two";
		const html = panel.webview.html;
		fake.fireChanged({ uri: fake.vscode.Uri.parse("new:/repo/README.md") }, true);
		await settle();
		check("a change doesn't redraw the page at once", panel.webview.html, html);
		await new Promise((resolve) => setTimeout(resolve, 350));
		await settle();
		check("but a moment later, saved or not", panel.webview.html.includes("<ins>two</ins>"), true);
		await panel.receive({ type: "link", href: "https://example.com/x" });
		check("a web link opens in the browser", fake.opened.map(String).pop(), "https://example.com/x");
		await panel.receive({
			type: "link",
			href: "https://file+.vscode-resource.vscode-cdn.net/repo/docs/tooling%20review.md",
		});
		check("a link to the page's own address for a file opens that file in VS Code", fake.executed.at(-1).map(String), [
			"vscode.open",
			"file:///repo/docs/tooling review.md",
		]);
	}
	{
		const saved = gh.threads;
		const suggestion = (id, line, body, isOutdated = false) => ({
			id,
			path: "docs/a.md",
			line,
			originalLine: line,
			diffSide: "RIGHT",
			isResolved: false,
			isOutdated,
			comments: { nodes: [{ id: id + "c", body, author: { login: "robin" }, createdAt: "2026-10-21T10:00:00Z", state: "SUBMITTED" }] },
		});
		gh.threads = [
			suggestion("S1", 4, "Shorter:\r\n```suggestion\r\nless\r\n```\r\nThanks"),
			suggestion("S2", 5, "```suggestion\n```"),
			suggestion("S3", 5, "```suggestion\nnew\n```", true),
		];
		const prUri = (isBase) => ({
			scheme: "pr",
			path: "/repo/docs/a.md",
			query: JSON.stringify({ prNumber: 241, fileName: "docs/a.md", isBase }),
			toString: () => `pr:/repo/docs/a.md#${isBase}`,
		});
		const fake = start({ before: "# T\n\nold words\nmore", after: "# T\n\n\nnew <words>\nmore", original: prUri(true), modified: prUri(false) });
		await fake.run("markdownDiff.show");
		for (let i = 0; i < 4; i++) await settle();
		const html = fake.panels[0].posted.filter((m) => m.type === "threads").pop().threads.map((t) => t.html);
		const rows = (h) => [...h.matchAll(/<tr class="(\w+)"><td class="n">(\d+)<\/td><td class="sign">.<\/td><td>([^<]*)<\/td>/g)].map((m) => m.slice(1).join(" "));
		check(
			"a suggested change shows the commented line removed and the suggestion added, with the words around it rendered",
			[html[0].includes("Suggested change"), rows(html[0]), html[0].includes("[Shorter:\n]"), html[0].includes("[\nThanks]")],
			[true, ["removed 4 new &lt;words&gt;", "added 4 less"], true, true],
		);
		check("an empty suggestion shows the line removed only", rows(html[1]), ["removed 5 more"]);
		check("an outdated one, away from its commit, shows only what it suggests", rows(html[2]), ["added 5 new"]);
		check("a pull request file's page has no Apply suggestion, as the file isn't on disk", html.some((h) => h.includes("apply-suggestion")), false);
		gh.threads = saved;
	}
	{
		// A comment on the whole file has no lines a suggested change could
		// replace, so it offers no Apply suggestion
		const saved = gh.threads;
		gh.threads = [
			{
				id: "W",
				path: "docs/a.md",
				subjectType: "FILE",
				line: null,
				originalLine: null,
				diffSide: "RIGHT",
				isResolved: false,
				isOutdated: false,
				comments: { nodes: [{ id: "Wc", body: "```suggestion\nwhole\n```", author: { login: "robin" }, createdAt: "2026-10-21T10:00:00Z", state: "SUBMITTED" }] },
			},
		];
		const fake = start({ before: "a", after: "b", tab: false });
		fake.vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => "# T\n\nold words\nmore\nlast" });
		const panel = await fake.openCustomEditor("markdownDiff.file", fake.vscode.Uri.file("/repo/docs/a.md"));
		for (let i = 0; i < 8; i++) await settle();
		const shown = panel.posted.filter((m) => m.type === "threads").pop();
		check(
			"a suggestion in a comment on the whole file shows with no Apply suggestion",
			shown && shown.threads.map((t) => [t.row, t.html.includes("Suggested change"), t.html.includes("apply-suggestion")]),
			[["file", true, false]],
		);
		gh.threads = saved;
	}
	{
		const saved = gh.threads;
		const thread = (id, startLine, line, body, isOutdated = false) => ({
			id,
			path: "docs/a.md",
			startLine,
			line,
			originalLine: line,
			diffSide: "RIGHT",
			isResolved: false,
			isOutdated,
			comments: { nodes: [{ id: id + "c", body, author: { login: "robin" }, createdAt: "2026-10-21T10:00:00Z", state: "SUBMITTED" }] },
		});
		gh.threads = [
			thread("A", null, 3, "```suggestion\nnew words\n```"),
			thread("B", 3, 4, "```suggestion\nx\ny\nz\n```"),
			thread("C", null, 5, "```suggestion\n```"),
			thread("D", null, 5, "```suggestion\ngone\n```", true),
		];
		const fake = start({ before: "a", after: "b", tab: false });
		const { vscode } = fake;
		let disk = "# T\n\nold words\nmore\nlast";
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => disk });
		const panel = await fake.openCustomEditor("markdownDiff.file", vscode.Uri.file("/repo/docs/a.md"));
		for (let i = 0; i < 8; i++) await settle();
		const html = () => panel.posted.filter((m) => m.type === "threads").pop().threads.map((t) => t.html);
		check(
			"a current thread's suggestion on the file on disk has Apply suggestion; an outdated one has none",
			html().map((h) => (h.match(/data-key="([^"]*)"/) || [])[1]),
			["Ac#0", "Bc#0", "Cc#0", undefined],
		);
		const apply = async (key) => {
			const request = "r" + key;
			await panel.receive({ type: "applySuggestion", key, request });
			for (let i = 0; i < 8; i++) await settle();
			const done = panel.posted.filter((m) => m.type === "done" && m.request === request).pop();
			const edit = fake.appliedEdits.at(-1).edits[0];
			return { error: done && done.error, edit: [edit.range.start.line, edit.range.start.character, edit.range.end.line, edit.range.end.character, edit.text] };
		};
		check("Apply suggestion replaces the commented line with the suggested one, line end kept", await apply("Ac#0"), {
			error: undefined,
			edit: [2, 0, 3, 0, "new words\n"],
		});
		check("then the box says Applied in place of the button", [html()[0].includes('class="applied"'), html()[0].includes("apply-suggestion")], [true, false]);
		check("several commented lines take several suggested ones", (await apply("Bc#0")).edit, [2, 0, 4, 0, "x\ny\nz\n"]);
		check("an empty suggestion on the last line removes it with the line end before it", (await apply("Cc#0")).edit, [3, 4, 4, 4, ""]);
		const edits = fake.appliedEdits.length;
		disk = "# T\n\nother words\nmore\nlast";
		await panel.receive({ type: "applySuggestion", key: "Bc#0", request: "late" });
		await settle();
		check(
			"a file changed at those lines since is left alone, and says so",
			[panel.posted.filter((m) => m.request === "late").pop().error, fake.appliedEdits.length],
			["The file has changed at these lines since the suggestion was shown, so it wasn't applied", edits],
		);
		disk = "# T\n\nold words\nmore\nlast";
		const open = vscode.workspace.openTextDocument;
		vscode.workspace.openTextDocument = async (uri) => ({ ...(await open(uri)), isDirty: true });
		await panel.receive({ type: "applySuggestion", key: "Bc#0", request: "dirty" });
		await settle();
		check(
			"so is a file with unsaved edits",
			[panel.posted.filter((m) => m.request === "dirty").pop().error, fake.appliedEdits.length],
			["The file has unsaved changes. Save or undo them, then apply the suggestion", edits],
		);
		vscode.workspace.openTextDocument = open;
		gh.threads = saved;
	}
	// What GitHub said, saved on disk: a write slower than the one asked for
	// after it, on a disk writing a file over in place, as fs.writeFile does
	{
		const fs = require("fs");
		const os = require("os");
		const storage = fs.mkdtempSync(path.join(os.tmpdir(), "markdown-diff."));
		const data = require("../../shared/review/reviews").reviewsOf({ storageDir: storage });
		data.writeCache("review", "o/r#1", { n: 1 });
		await data.cacheWritten();
		const writeFile = fs.promises.writeFile;
		let reading;
		fs.promises.writeFile = async (file, text) => {
			await fs.promises.truncate(file).catch(() => {});
			if (text === JSON.stringify({ n: 2 })) {
				reading = data.readCache("review", "o/r#1");
				await new Promise((resolve) => setTimeout(resolve, 30));
			}
			return writeFile(file, text);
		};
		data.writeCache("review", "o/r#1", { n: 2 });
		await new Promise((resolve) => setTimeout(resolve, 5));
		const during = data.readCache("review", "o/r#1");
		data.writeCache("review", "o/r#1", { n: 3 });
		await data.cacheWritten();
		await new Promise((resolve) => setTimeout(resolve, 50));
		fs.promises.writeFile = writeFile;
		check(
			"a window reading the saved answer while it's written gets the last one whole, and the last asked for is the one kept",
			[reading, during, data.readCache("review", "o/r#1"), fs.readdirSync(path.join(storage, "review")).filter((f) => f.endsWith(".tmp"))],
			[{ n: 1 }, { n: 1 }, { n: 3 }, []],
		);
		fs.rmSync(storage, { recursive: true, force: true });
	}
	// A write's temp file left by a window that quit before its rename
	{
		const fs = require("fs");
		const os = require("os");
		const storage = fs.mkdtempSync(path.join(os.tmpdir(), "markdown-diff."));
		const folder = path.join(storage, "review");
		fs.mkdirSync(folder);
		const stale = path.join(folder, "abc.json.111.1.tmp");
		const fresh = path.join(folder, "abc.json.222.1.tmp");
		const kept = path.join(folder, "abc.json");
		for (const file of [stale, fresh, kept]) fs.writeFileSync(file, "{}");
		const old = (Date.now() - 5 * 60000) / 1000;
		fs.utimesSync(stale, old, old);
		fs.utimesSync(kept, old, old);
		const data = require("../../shared/review/reviews").reviewsOf({ storageDir: storage });
		await data.staleTempsRemoved();
		check(
			"a temp file left over a minute ago is taken out when the cache folder is set, and one another window may still be writing is left",
			fs.readdirSync(folder).sort(),
			["abc.json", "abc.json.222.1.tmp"],
		);
		fs.rmSync(storage, { recursive: true, force: true });
	}
	// The threads as GitHub last said, shared by the list and every page and
	// kept on disk, so a page shows them as it opens
	{
		const fs = require("fs");
		const os = require("os");
		const storage = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "markdown-diff.")), "justinkek.markdown-diff");
		const saved = gh.threads;
		const comment = (id, body) => ({
			id: `${id}c0`,
			body,
			author: { login: "robin" },
			createdAt: new Date(Date.now() - 86400000).toISOString(),
			state: "SUBMITTED",
			originalCommit: { oid: "abc123" },
		});
		const thread = (id, body) => ({
			id,
			path: "docs/a.md",
			line: 1,
			originalLine: 1,
			diffSide: "RIGHT",
			isResolved: false,
			isOutdated: false,
			comments: { nodes: [comment(id, body)] },
		});
		gh.threads = [thread("S1", "Saved comment")];
		const threadLoads = () => gh.calls.filter((a) => a[1] === "graphql" && a[3].includes("reviewThreads(")).length;
		const bodies = (message) => message && message.threads.map((t) => (t.html.match(/Saved comment|New comment/) || [])[0]);
		const openFile = async (fake) => {
			fake.vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => "b" });
			const panel = await fake.openCustomEditor("markdownDiff.file", fake.vscode.Uri.file("/repo/docs/a.md"));
			panel.visible = true;
			return panel;
		};
		gh.calls.length = 0;
		let fake = start({ before: "a", after: "b", tab: false, storage });
		for (let i = 0; i < 8; i++) await settle();
		check("the window asks GitHub for its branch's threads once at startup, with nothing open", threadLoads(), 1);
		let panel = await openFile(fake);
		check(
			"a page opened after that draws the threads with itself, before GitHub answers",
			[bodies(firstThreads(panel)), /const skeleton = false;/.test(panel.webview.html)],
			[["Saved comment"], true],
		);
		for (let i = 0; i < 8; i++) await settle();
		const sent = panel.posted.filter((m) => m.type === "threads").length;
		// Another tab in front in the page's group, then the page again
		const comeBack = (panel) => {
			panel.visible = false;
			panel.setActive(false);
			panel.visible = true;
			panel.setActive(true);
		};
		{
			const loads = threadLoads();
			panel.setActive(false);
			panel.setActive(true);
			for (let i = 0; i < 8; i++) await settle();
			check("the page going out of front and back while it stays in view asks GitHub nothing", threadLoads(), loads);
		}
		comeBack(panel);
		for (let i = 0; i < 8; i++) await settle();
		check(
			"coming back to the page asks GitHub again, and sends nothing when it says the same",
			[threadLoads() > 1, panel.posted.filter((m) => m.type === "threads").length],
			[true, sent],
		);
		gh.threads = [thread("S1", "New comment")];
		comeBack(panel);
		for (let i = 0; i < 8; i++) await settle();
		check("and the threads again when they changed", bodies(shownThreads(panel)), ["New comment"]);
		{
			const realNow = Date.now;
			const sentThreads = () => panel.posted.filter((m) => m.type === "threads").length;
			const before = sentThreads();
			Date.now = () => realNow() + 3 * 86400000;
			comeBack(panel);
			for (let i = 0; i < 8; i++) await settle();
			check("loaded again days later, threads that differ only in how long ago they were aren't sent: the page keeps that up to date", sentThreads(), before);
			const loads = threadLoads();
			await fake.fireWindowState({ focused: true });
			for (let i = 0; i < 8; i++) await settle();
			const afterFirst = threadLoads();
			await fake.fireWindowState({ focused: false });
			await fake.fireWindowState({ focused: true });
			for (let i = 0; i < 8; i++) await settle();
			const moments = threadLoads() - afterFirst;
			Date.now = () => realNow() + 3 * 86400000 + 30 * 1000;
			await fake.fireWindowState({ focused: false });
			await fake.fireWindowState({ focused: true });
			for (let i = 0; i < 8; i++) await settle();
			const halfMinute = threadLoads() - afterFirst;
			Date.now = realNow;
			check("coming back to the window loads the comments again, and switching back again within a minute doesn't", [afterFirst > loads, moments, halfMinute], [true, 0, 0]);
		}

		// A window opened again: the threads saved on disk show at once. VS Code
		// waits for the window closing first, as a reload does
		await fake.extension.deactivate();
		const files = fs.readdirSync(path.join(storage, "review"));
		check("the threads are kept in the extension's storage folder", files.length, 1);
		gh.calls.length = 0;
		fake = start({ before: "a", after: "b", tab: false, storage });
		panel = await openFile(fake);
		check(
			"after a reload, a page draws the threads saved last time before GitHub is asked for them",
			[bodies(firstThreads(panel)), threadLoads()],
			[["New comment"], 0],
		);
		for (let i = 0; i < 8; i++) await settle();
		check(
			"then GitHub is asked once, the page and the list sharing the answer",
			threadLoads(),
			1,
		);
		// Opened again with GitHub's rate limit used up: the file is new on
		// the branch, which git tells without GitHub
		await fake.extension.deactivate();
		gh.rateLimited = true;
		fake = start({ before: "a", after: "b", tab: false, storage });
		panel = await openFile(fake);
		for (let i = 0; i < 8; i++) await settle();
		gh.rateLimited = false;
		check(
			"with GitHub's rate limit used up, a file the pull request adds shows its saved threads and still takes new comments",
			[bodies(shownThreads(panel)), shownThreads(panel).canAdd],
			[["New comment"], true],
		);
		check(
			"and says the comments can't load until the limit resets",
			fake.messages.filter((m) => m.level === "error").map((m) => m.text.includes(`limit is used up until ${at(gh.resetAt)}`)),
			[true],
		);
		githubLimit.forget();
		await fake.extension.deactivate();
		gh.calls.length = 0;
		gh.slowPullRequest = true;
		fake = start({ before: "a", after: "b", tab: false, storage });
		panel = await openFile(fake);
		for (let i = 0; i < 8; i++) await settle();
		await new Promise((resolve) => setTimeout(resolve, 80));
		for (let i = 0; i < 8; i++) await settle();
		gh.slowPullRequest = false;
		check(
			"and still once when the list loads before GitHub says what the pull request is",
			[threadLoads(), bodies(shownThreads(panel))],
			[1, ["New comment"]],
		);

		// Nothing known yet: grey bars where the comment clicked will show
		fake = start({ before: "a", after: "b", tab: false });
		fake.vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => "a\nb\nc" });
		await fake.run("markdownDiff.openComment", { root: "/repo", path: "docs/a.md", line: 2, side: "right", outdated: false });
		const opened = fake.executed.find((e) => e[0] === "vscode.openWith");
		panel = await fake.openCustomEditor("markdownDiff.file", opened[1]);
		check(
			"a comment opened with no threads known yet shows grey bars at its line until they come",
			[/const skeleton = true;/.test(panel.webview.html), /let revealing = 2;/.test(panel.webview.html), firstThreads(panel)],
			[true, true, undefined],
		);
		fs.rmSync(storage, { recursive: true, force: true });
		gh.threads = saved;
	}
	{
		const fs = require("fs");
		const os = require("os");
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "markdown-diff-seen."));
		const storage = path.join(root, "justinkek.markdown-diff");
		fs.mkdirSync(storage);
		const seenPath = path.join(root, "justinkek.review-seen", "seen.json");
		const seen = () => JSON.parse(fs.readFileSync(seenPath, "utf8"));
		const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();
		const thread = (id, line, comments) => ({
			id,
			path: "docs/a.md",
			line,
			originalLine: line,
			diffSide: "RIGHT",
			isResolved: false,
			isOutdated: false,
			comments: {
				nodes: comments.map(([login, h], i) => ({ id: `${id}c${i}`, body: `Comment ${id}`, author: { login }, createdAt: hoursAgo(h), state: "SUBMITTED", originalCommit: { oid: "abc123" } })),
			},
		});
		const saved = [gh.threads, gh.viewer];
		// The folder watch fired by the test, since how soon macOS reports a
		// write varies with load
		const watches = [];
		const realWatch = fs.watch;
		fs.watch = (folder, listener) => {
			const watch = { listener, close: () => {} };
			watches.push(watch);
			return watch;
		};
		const changed = async () => {
			await Promise.all(watches.map((w) => w.listener("rename", "seen.json")));
			for (let i = 0; i < 4; i++) await settle();
		};
		gh.viewer = "you";
		gh.threads = [
			thread("T1", 3, [["robin", 48], ["carol", 1]]),
			thread("T2", 5, [["robin", 48], ["you", 1]]),
			thread("T3", 7, [["robin", 72]]),
		];
		const fake = start({ before: "a", after: "b", tab: false, storage });
		const view = fake.treeViews["markdownDiff.comments"];
		const rows = () => view.provider.getChildren(view.provider.getChildren()[0]);
		const dots = () => rows().map((t) => [t.id, view.provider.getTreeItem(t).iconPath.id]);
		view.fireVisible(true);
		for (let i = 0; i < 8; i++) await settle();
		await until(() => fs.existsSync(seenPath) && !!(seen()["o/r#241"] || {}).opened);
		check(
			"the first time a pull request is seen, its threads get no dot, and it's written to the file the Pull Requests list shares",
			[dots(), Object.keys(seen())],
			[[["T1", "comment-unresolved"], ["T2", "comment-unresolved"], ["T3", "comment-unresolved"]], ["o/r#241"]],
		);
		check("the list in view counts as opening the pull request's comments", Date.now() - Date.parse(seen()["o/r#241"].opened) < 5000, true);
		const loads = () => gh.calls.filter((a) => a[1] === "graphql" && a[3].includes("reviewThreads(")).length;
		const before = loads();
		view.fireVisible(false);
		view.fireVisible(true);
		for (let i = 0; i < 8; i++) await settle();
		check("the list coming back into view seconds after a load doesn't ask GitHub again", loads() - before, 0);
		const refreshed = new Date().toISOString();
		await fake.run("markdownDiff.refreshComments");
		for (let i = 0; i < 8; i++) await settle();
		check("its refresh button always asks", loads() - before, 1);
		await until(() => seen()["o/r#241"].opened >= refreshed);
		fs.writeFileSync(seenPath, JSON.stringify({ "o/r#241": { first: hoursAgo(24), threads: {} } }));
		await changed();
		await fake.run("markdownDiff.refreshComments");
		for (let i = 0; i < 8; i++) await settle();
		const item = view.provider.getTreeItem(rows()[0]);
		check(
			"a thread with a reply from someone else since then gets a blue dot; your own reply and an older thread don't",
			[dots(), item.iconPath.color.id, item.tooltip.value.startsWith("*New replies since you last looked*")],
			[[["T1", "circle-filled"], ["T2", "comment-unresolved"], ["T3", "comment-unresolved"]], "charts.blue", true],
		);
		view.fireExpand(rows()[0]);
		await settle();
		await until(() => !!(seen()["o/r#241"].threads || {}).T1);
		check("expanding it clears the dot, kept in the shared file", [dots()[0], !!seen()["o/r#241"].threads.T1], [["T1", "comment-unresolved"], true]);
		// A reply a moment after it was expanded
		await new Promise((resolve) => setTimeout(resolve, 5));
		gh.threads[0] = thread("T1", 3, [["robin", 48], ["carol", 1], ["dave", 0]]);
		await new Promise((resolve) => setTimeout(resolve, 5));
		await fake.run("markdownDiff.refreshComments");
		for (let i = 0; i < 8; i++) await settle();
		check("a later reply puts it back", dots()[0], ["T1", "circle-filled"]);
		const open = view.provider.getTreeItem(rows()[0]).command;
		check("opening the thread carries what clears its dot", [open.arguments[0].id, open.arguments[0].seenKey], ["T1", "o/r#241"]);
		const expanded = seen()["o/r#241"].threads.T1;
		await fake.run(open.command, ...open.arguments);
		await settle();
		check("and opening it clears the dot", dots()[0], ["T1", "comment-unresolved"]);
		await until(() => seen()["o/r#241"].threads.T1 !== expanded);
		const later = start({ before: "a", after: "b", tab: false, storage });
		const laterView = later.treeViews["markdownDiff.comments"];
		laterView.fireVisible(true);
		for (let i = 0; i < 8; i++) await settle();
		check(
			"after a reload the dots stay as they were left",
			laterView.provider.getChildren(laterView.provider.getChildren()[0]).map((t) => laterView.provider.getTreeItem(t).iconPath.id),
			["comment-unresolved", "comment-unresolved", "comment-unresolved"],
		);
		fs.watch = realWatch;
		fs.rmSync(root, { recursive: true, force: true });
		[gh.threads, gh.viewer] = saved;
	}
	{
		// The page marks a thread New by the rule code files' boxes use, from
		// the same shared file, and a page drawn in view counts as looking
		const fs = require("fs");
		const os = require("os");
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "markdown-diff-page-seen."));
		const storage = path.join(root, "justinkek.markdown-diff");
		fs.mkdirSync(storage);
		const seenPath = path.join(root, "justinkek.review-seen", "seen.json");
		const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();
		fs.mkdirSync(path.dirname(seenPath), { recursive: true });
		fs.writeFileSync(seenPath, JSON.stringify({ "o/r#241": { first: hoursAgo(24), threads: {} } }));
		const thread = (id, line, comments) => ({
			id,
			path: "docs/a.md",
			line,
			originalLine: line,
			diffSide: "RIGHT",
			isResolved: false,
			isOutdated: false,
			comments: { nodes: comments.map(([login, h], i) => ({ id: `${id}c${i}`, body: `Comment ${id}`, author: { login }, createdAt: hoursAgo(h), state: "SUBMITTED", originalCommit: { oid: "abc123" } })) },
		});
		const saved = [gh.threads, gh.viewer];
		gh.viewer = "you";
		gh.threads = [thread("T1", 2, [["robin", 48], ["carol", 1]]), thread("T2", 2, [["robin", 48], ["you", 1]])];
		const prUri = (isBase) => ({
			scheme: "pr",
			path: "/repo/docs/a.md",
			query: JSON.stringify({ prNumber: 241, fileName: "docs/a.md", isBase }),
			toString: () => `pr:/repo/docs/a.md#${isBase}`,
		});
		const fake = start({ before: "# T\n\nold", after: "# T\n\nnew", original: prUri(true), modified: prUri(false), storage });
		await fake.run("markdownDiff.show");
		for (let i = 0; i < 6; i++) await settle();
		const [panel] = fake.panels;
		const isNew = () => {
			const shown = panel.posted.filter((m) => m.type === "threads").pop();
			return shown ? shown.threads.map((t) => [t.html.match(/data-id="(T\d)"/)[1], t.html.includes('<span class="fresh">New</span>')]) : [];
		};
		const first = isNew();
		const threadsSeen = () => (JSON.parse(fs.readFileSync(seenPath, "utf8"))["o/r#241"] || {}).threads || {};
		await until(() => Object.keys(threadsSeen()).length === 2);
		const marked = threadsSeen();
		panel.posted.length = 0;
		await panel.receive({ type: "refresh", request: "q1" });
		for (let i = 0; i < 4; i++) await settle();
		check(
			"a thread with a comment from someone else since you last looked is marked New on the page, as in a code file; your own reply isn't, and once drawn it counts as seen",
			[first, Object.keys(marked).sort(), isNew()],
			[[["T1", true], ["T2", false]], ["T1", "T2"], [["T1", false], ["T2", false]]],
		);
		fs.rmSync(root, { recursive: true, force: true });
		[gh.threads, gh.viewer] = saved;
	}
	{
		const { age } = require("../page");
		const now = Date.parse("2026-10-23T12:00:00Z");
		check(
			"a comment's age reads as VS Code's comments say it",
			["2026-10-21T12:00:00Z", "2026-10-23T09:00:00Z", "2026-10-23T11:59:30Z"].map((at) => age(at, now)),
			["2 days ago", "3 hours ago", "just now"],
		);
	}
	{
		// Enter in a Markdown editor with the cursor at a line and column, and
		// what the editor holds after it
		const fake = start({ before: "a", after: "b" });
		const { Position, Range, Selection } = fake.vscode;
		const enter = async (text, line, character, end = character) => {
			fake.executed.length = 0;
			let lines = text.split("\n");
			const editor = {
				document: { languageId: "markdown", lineAt: (n) => ({ text: lines[n] }), getText: () => lines.join("\n") },
				selection: new Selection(new Position(line, character), new Position(line, end)),
				revealRange: () => {},
				edit: async (build) => {
					const offset = (p) => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
					let all = lines.join("\n");
					build({
						replace: (r, typed) => (all = all.slice(0, offset(r.start)) + typed + all.slice(offset(r.end))),
					});
					lines = all.split("\n");
					return true;
				},
			};
			editor.selections = [editor.selection];
			fake.vscode.window.activeTextEditor = editor;
			await fake.run("markdownDiff.onEnter");
			const cursor = editor.selection.active;
			return [lines.join("\n"), [cursor.line, cursor.character], fake.executed];
		};
		check(
			"Enter after a numbered item in a comment box starts the next number, with the cursor after it",
			await enter("1. shall we bake pie", 0, 20),
			["1. shall we bake pie\n2. ", [1, 3], []],
		);
		check("and keeps a nested item's indent", (await enter("- a\n  - b", 1, 5))[0], "- a\n  - b\n  - ");
		check("Enter on an empty item ends the list", (await enter("1. one\n2. ", 1, 3)).slice(0, 2), ["1. one\n", [1, 0]]);
		check(
			"Enter part-way through a list renumbers the items after it in one edit",
			(await enter("1. a\n2. b\n3. c", 0, 4)).slice(0, 2),
			["1. a\n2. \n3. b\n4. c", [1, 3]],
		);
		check(
			"Enter on a line that isn't an item is a plain Enter",
			(await enter("text", 0, 4))[2],
			[["type", { text: "\n" }]],
		);
		check(
			"and so is Enter with text selected",
			await enter("- abc", 0, 2, 5),
			["- abc", [0, 5], [["type", { text: "\n" }]]],
		);
		check("and Enter in a fenced code block", (await enter("```\n- a", 1, 3))[2], [["type", { text: "\n" }]]);
		// Tab and Shift+Tab, with the selection from one line and column to another
		const tab = async (text, from, to, outdent = false) => {
			fake.executed.length = 0;
			let lines = text.split("\n");
			const editor = {
				document: { languageId: "markdown", lineAt: (n) => ({ text: lines[n] }), getText: () => lines.join("\n") },
				selection: new Selection(new Position(...from), new Position(...to)),
				revealRange: () => {},
				edit: async (build) => {
					const offset = (p) => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
					let all = lines.join("\n");
					build({ replace: (r, typed) => (all = all.slice(0, offset(r.start)) + typed + all.slice(offset(r.end))) });
					lines = all.split("\n");
					return true;
				},
			};
			editor.selections = [editor.selection];
			fake.vscode.window.activeTextEditor = editor;
			await fake.run(outdent ? "markdownDiff.onShiftTab" : "markdownDiff.onTab");
			const { anchor, active } = editor.selection;
			return [lines.join("\n"), [anchor.line, anchor.character, active.line, active.character], fake.executed];
		};
		check(
			"Tab on a numbered item in a comment box nests it under the item above, numbered from 1, the cursor kept on its text",
			await tab("1. one\n2. two", [1, 6], [1, 6]),
			["1. one\n   1. two", [1, 9, 1, 9], []],
		);
		check(
			"Shift+Tab moves it back out, numbered on from its parent",
			(await tab("1. one\n   1. two\n2. three", [1, 6], [1, 6], true))[0],
			"1. one\n2. two\n3. three",
		);
		check(
			"Tab with several items selected nests each of them",
			(await tab("- a\n- b\n- c", [1, 0], [2, 3]))[0],
			"- a\n  - b\n  - c",
		);
		check("Tab off a list is VS Code's own Tab", (await tab("text", [0, 4], [0, 4]))[2], ["tab"]);
		check("and Shift+Tab off a list its own Shift+Tab", (await tab("text", [0, 4], [0, 4], true))[2], ["outdent"]);
		check("and Tab in a fenced code block", (await tab("```\n- a", [1, 3], [1, 3]))[2], ["tab"]);
		fake.vscode.window.activeTextEditor = undefined;
	}
	{
		// The comment boxes on text files: theirs while the GitHub Pull
		// Requests extension is there, ours once it's gone
		const without = start();
		const withIt = fakeVscode({ appRoot: "/app", folders: ["/repo"] });
		withIt.installed["GitHub.vscode-pull-request-github"] = { id: "GitHub.vscode-pull-request-github" };
		load(path.join(__dirname, ".."), withIt.vscode, { child_process }).activate(fakeContext());
		const forced = fakeVscode({ appRoot: "/app", folders: ["/repo"], settings: { "markdownDiff.textComments": "on" } });
		forced.installed["GitHub.vscode-pull-request-github"] = { id: "GitHub.vscode-pull-request-github" };
		load(path.join(__dirname, ".."), forced.vscode, { child_process }).activate(fakeContext());
		check(
			"the comment boxes on text files are ours only once the GitHub extension is gone, or the setting says on",
			[without, withIt, forced].map((f) => f.commentControllers.map((c) => c.id)),
			[["markdownDiff.text"], [], ["markdownDiff.text"]],
		);
		{
			const { TextComments } = require("../../review-comments/text-comments");
			const real = TextComments.prototype.openThread;
			const asked = [];
			TextComments.prototype.openThread = (uri, id) => asked.push([uri.toString(), id]);
			const where = { root: "/repo", path: "src/z.ts", line: 2, commit: "e6638b36aaaa", outdated: false, id: "T9" };
			await forced.run("markdownDiff.openComment", { ...where, side: "right" });
			await forced.run("markdownDiff.openComment", { ...where, side: "left" });
			await forced.run("markdownDiff.openComment", { ...where, side: "right", path: "docs/a.md" });
			TextComments.prototype.openThread = real;
			check(
				"clicking a code file's comment in the list opens its box, a removed line's on the old side, and a rendered page's none",
				asked.map(([at, id]) => [at.split(":")[0], id]),
				[
					["file", "T9"],
					["markdownDiff-git", "T9"],
				],
			);
		}
		{
			// Comment on File on a Markdown file that opens to a page in place
			// of its diff, as one only moved does
			const ran = async (viewType) => {
				without.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new without.vscode.TabInputWebview(`mainThreadWebview-${viewType}`) };
				const before = without.executed.length;
				await without.run("markdownDiff.commentOnFile", { path: "docs/a.md" });
				return without.executed.slice(before).filter((e) => e[0] === "vscode.openWith").map((e) => [e[1].path, e[2]]);
			};
			check("Comment on File on a Markdown file with no diff opens the file rendered, to comment there", [await ran("pullRequests.unchanged"), await ran("markdownDiff.page")], [[["/repo/docs/a.md", "markdownDiff.file"]], []]);
			without.vscode.window.tabGroups.activeTabGroup.activeTab = undefined;
		}
		// A file in the worktree that the pull request changes: comments only
		// on the diff's lines
		gh.files = ["docs/a.md"];
		const docUri = without.vscode.Uri.file("/repo/docs/a.md");
		const doc = textDocument(docUri, "a\nb\nc\n");
		gh.diff = "@@ -1,2 +1,3 @@\n a\n+b\n c\n";
		gh.calls.length = 0;
		const ranges = await without.commentControllers[0].commentingRangeProvider.provideCommentingRanges(doc);
		check("a changed file in the worktree takes new comments on its diff's lines", ranges.map((r) => [r.start.line, r.end.line]), [[0, 2]]);
		check(
			"and its diff is GitHub's, from where the branch left its base to the pull request's head as pushed, not to the worktree's edits",
			gh.calls.find((a) => a[0] === "diff"),
			["diff", "--unified=3", "base1", "abc123", "--", "docs/a.md"],
		);
		const other = await without.commentControllers[0].commentingRangeProvider.provideCommentingRanges(
			textDocument(without.vscode.Uri.file("/repo/docs/b.md"), "x\n"),
		);
		check("a file the pull request doesn't change takes none", other, []);
		{
			// Opening a pull request's files one after another: one review load
			const reviewLoads = () => gh.calls.filter((a) => a[1] === "graphql" && a[3].includes("reviewThreads(")).length;
			without.vscode.window.visibleTextEditors = [{ document: doc }];
			without.fireVisibleEditors();
			for (let i = 0; i < 8; i++) await settle();
			const once = reviewLoads();
			for (let n = 0; n < 3; n++) {
				without.fireVisibleEditors();
				for (let i = 0; i < 8; i++) await settle();
			}
			check("editors coming into view one after another load the review from GitHub once, not on every one", reviewLoads() - once, 0);
			without.vscode.window.visibleTextEditors = [];
		}
		// The This Pull Request side bar's base side, where the branch left
		// its base: its removed lines and the lines around them, and the whole
		// of a file the pull request deletes
		// (each its own document, as a place is asked once per document)
		const baseSide = (file, shown) =>
			textDocument(without.vscode.Uri.from({ scheme: "pullRequests-git", path: shown, query: JSON.stringify({ dir: "/repo", ref: "base1", file }) }), "a\nb\nc\nd\n");
		gh.diff = "@@ -1,4 +1,3 @@\n a\n-b\n c\n d\n";
		const removed = await without.commentControllers[0].commentingRangeProvider.provideCommentingRanges(baseSide("docs/a.md", "/docs/a.md"));
		gh.diff = "@@ -1,4 +0,0 @@\n-a\n-b\n-c\n-d\n";
		const deleted = await without.commentControllers[0].commentingRangeProvider.provideCommentingRanges(baseSide("docs/a.md", "/deleted/docs/a.md"));
		check(
			"the base side of a changed file takes new comments on its removed lines and the lines around them, and a deleted file on all its lines",
			[removed, deleted].map((ranges) => ranges.map((r) => [r.start.line, r.end.line])),
			[[[0, 3]], [[0, 3]]],
		);
		// A file the pull request renames: its base side is the file at its old
		// path, diffed from there, so its removed lines are the base's
		gh.calls.length = 0;
		gh.diff = "@@ -2,3 +2,2 @@\n b\n-c\n d\n";
		const renamed = await without.commentControllers[0].commentingRangeProvider.provideCommentingRanges(baseSide("docs/a.md", "/docs/old-a.md"));
		check(
			"a renamed file's base side takes comments on the lines removed from it, diffed from its old path",
			[renamed.map((r) => [r.start.line, r.end.line]), gh.calls.find((a) => a[0] === "diff")],
			[[[1, 3]], ["diff", "--unified=3", "base1", "-M", "--", "docs/old-a.md", "docs/a.md"]],
		);
		// Its new side, as only the lines changed and those around them take
		// comments on GitHub, not all of a file that looks added whole
		gh.files = ["docs/a.md", "docs/moved.md", "docs/100%.md"];
		gh.renames = "R090\0docs/was.md\0docs/moved.md\0";
		gh.calls.length = 0;
		await start().commentControllers[0].commentingRangeProvider.provideCommentingRanges(textDocument(without.vscode.Uri.file("/repo/docs/moved.md"), "a\nb\n"));
		check("a renamed file's new side is diffed from its old path too", gh.calls.find((a) => a[0] === "diff"), ["diff", "--unified=3", "base1", "abc123", "-M", "--", "docs/was.md", "docs/moved.md"]);
		gh.renames = "";
		const percent = await start().commentControllers[0].commentingRangeProvider.provideCommentingRanges(baseSide("docs/100%.md", "/docs/100%.md"));
		check("a name with a % in it takes comments on its base side", percent && percent.length, 1);
		gh.files = ["docs/a.md"];
		// The new side at the pull request's head, as the This Pull Request
		// side bar opens it while Since You Viewed Each File or a commit range
		// is on: comments on the diff's lines from where the branch left its
		// base to that head, and the threads drawn on it
		gh.calls.length = 0;
		gh.diff = "@@ -1,2 +1,3 @@\n a\n+b\n c\n";
		const headSide = await without.commentControllers[0].commentingRangeProvider.provideCommentingRanges(
			textDocument(without.vscode.Uri.from({ scheme: "pullRequests-git", path: "/docs/a.md", query: JSON.stringify({ dir: "/repo", ref: "abc123", file: "docs/a.md" }) }), "a\nb\nc\n"),
		);
		check(
			"the new side at the pull request's head takes new comments on its diff's lines, diffed from the base to that head",
			[headSide.map((r) => [r.start.line, r.end.line]), gh.calls.find((a) => a[0] === "diff")],
			[[[0, 2]], ["diff", "--unified=3", "base1", "abc123", "--", "docs/a.md"]],
		);
		const otherCommit = await without.commentControllers[0].commentingRangeProvider.provideCommentingRanges(
			textDocument(without.vscode.Uri.from({ scheme: "pullRequests-git", path: "/docs/a.md", query: JSON.stringify({ dir: "/repo", ref: "def456", file: "docs/a.md" }) }), "a\nb\nc\n"),
		);
		check("a side at a commit that is neither the base nor the head takes none", otherCommit, []);
		// A branch that shares no commit with origin/main: its diff's lines
		// from where it left the pull request's base commit, as the This Pull
		// Request side bar's diff takes them, else from that commit itself
		gh.files = ["docs/a.md", "docs/c.md", "docs/d.md"];
		const rewritten = start();
		const unrelated = async (file, which) => {
			gh.unrelatedBase = which;
			gh.calls.length = 0;
			const found = await rewritten.commentControllers[0].commentingRangeProvider.provideCommentingRanges(
				textDocument(rewritten.vscode.Uri.file(`/repo/docs/${file}`), "a\nb\nc\n"),
			);
			gh.unrelatedBase = undefined;
			const diffed = gh.calls.find((a) => a[0] === "diff" && a.includes(`docs/${file}`));
			return [found.map((r) => [r.start.line, r.end.line]), diffed && diffed[2]];
		};
		check(
			"a branch sharing no commit with origin/main still takes comments, from where it left the pull request's base",
			await unrelated("c.md", "origin"),
			[[[0, 2]], "base1"],
		);
		check("and from the pull request's base commit when it shares none with that either", await unrelated("d.md", "both"), [[[0, 2]], "base9"]);

		// The pending review, for the This Pull Request side bar's Review view
		gh.pending = "R1";
		gh.threads = [
			{ id: "T9", path: "docs/a.md", line: 1, diffSide: "RIGHT", isResolved: false, isOutdated: false, comments: { nodes: [{ id: "C9", body: "x", state: "PENDING", author: { login: "me" } }] } },
		];
		const told = [];
		without.commandResults["pullRequests.reviewChanged"] = () => told.push(1);
		check("the Review view is told how many comments wait in your review, and each one", await without.run("markdownDiff.reviewState", "/repo"), {
			number: 241,
			pending: 1,
			yours: false,
			comments: [{ id: "C10", path: "docs/a.md", line: 4, file: false, side: "right", commit: "", outdated: false, summary: "Draft", root: "/repo" }],
		});
		gh.calls.length = 0;
		const answer = await without.run("markdownDiff.submitReview", { folder: "/repo", event: "APPROVE", body: "Nice" });
		check(
			"and submits it, then loads it again for every page and comment box, telling the Review view",
			[answer, gh.calls.some((a) => a[1] === "graphql" && a[3].includes("submitPullRequestReview")), told.length > 0],
			[{}, true, true],
		);
		// Finish review, from the status bar and the overview: the
		// choices offered everywhere, the overview's draft as the overall
		// comment, then submitted or discarded
		gh.pending = "R1";
		gh.calls.length = 0;
		let offered;
		let typed;
		without.answers.push(
			(items) => ((offered = items.map((i) => i.label)), items.find((i) => i.event === "REQUEST_CHANGES")),
			() => undefined,
		);
		const vscodeInput = without.vscode.window.showInputBox;
		without.vscode.window.showInputBox = async (options) => ((typed = options.value), "Please fix");
		const finished = await without.run("markdownDiff.finishReview", { folder: "/repo", draft: "Draft so far" });
		without.vscode.window.showInputBox = vscodeInput;
		without.answers.length = 0;
		const submitted = gh.calls.find((a) => a[1] === "graphql" && a[3].includes("submitPullRequestReview"));
		check(
			"Finish review offers Comment, Approve, Request changes and Discard review, starts the overall comment from the draft, and submits what you chose",
			[offered, typed, finished, !!submitted && submitted.includes("event=REQUEST_CHANGES") && submitted.includes("body=Please fix")],
			[["Comment", "Approve", "Request changes", "Discard review"], "Draft so far", { event: "REQUEST_CHANGES", body: "Please fix" }, true],
		);
		gh.pending = "R1";
		gh.calls.length = 0;
		without.answers.push(undefined);
		const kept = await without.run("markdownDiff.finishReview", { folder: "/repo", discard: true });
		const keptCalls = gh.calls.filter((a) => a[1] === "graphql" && a[3].includes("deletePullRequestReview(")).length;
		without.answers.push("Discard Review");
		const gone = await without.run("markdownDiff.finishReview", { folder: "/repo", discard: true });
		check(
			"Discard Review asks only whether to discard, and deletes your pending review once you say Discard Review",
			[kept, keptCalls, gone, gh.calls.filter((a) => a[1] === "graphql" && a[3].includes("deletePullRequestReview(")).length],
			[undefined, 0, { discard: true }, 1],
		);
		gh.threads = [];
	}
	{
		// Timeline's diffs of one file, one after another: each opens at the
		// block you were reading on the page before, found in its version
		const fake = start({ before: "", after: "", tab: false });
		const { vscode } = fake;
		const versions = {
			old: "# Guide\n\nIntro.\n\n## Setup\n\nInstall.\n\n## Use\n\nRun.",
			middle: "# Guide\n\nIntro.\n\nA new paragraph.\n\n## Setup\n\nInstall.\n\n## Use\n\nRun.",
			new: "# Guide\n\nIntro.\n\nA new paragraph.\n\nAnother one.\n\n## Setup\n\nInstall the tools.\n\n## Use\n\nRun.",
		};
		vscode.workspace.registerTextDocumentContentProvider("git", { provideTextDocumentContent: (uri) => versions[uri.query] });
		const openDiff = async (from, to, scheme = "git") => {
			vscode.window.tabGroups.activeTabGroup.activeTab = {
				label: "guide.md",
				input: new vscode.TabInputTextDiff(vscode.Uri.parse(`${scheme}:/repo/guide.md?${from}`), vscode.Uri.parse(`${scheme}:/repo/guide.md?${to}`)),
			};
			await fake.run("markdownDiff.show");
			for (let i = 0; i < 4; i++) await settle();
			return fake.panels.at(-1);
		};
		const first = await openDiff("middle", "new");
		// Reading ## Setup, line 9 of the newest version, 40% of the way down
		await first.receive({ type: "position", line: 9, fraction: 0.4 });
		const second = await openDiff("old", "middle");
		check(
			"the next Timeline diff opens at the same heading, at its line in that version, with how far down you were for when no block holds it",
			[/let revealing = 7; let revealingSide = "right"; const revealingFraction = 0.4;/.test(second.webview.html), /const skeleton = false;/.test(second.webview.html)],
			[true, true],
		);
		await second.receive({ type: "position", line: 7, fraction: 0.5 });
		const third = await openDiff("old", "old");
		check("and the one after that, at its line again", /let revealing = 5;/.test(third.webview.html), true);
		const other = await openDiff("old", "middle", "old");
		check("a diff that isn't from git opens as it did, at its first change", /let revealing = 0;/.test(other.webview.html), true);
	}
	// A file's page opened for the first time while GitHub's rate limit is used
	// up: nothing saved to draw from
	{
		const fs = require("fs");
		const os = require("os");
		const storage = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "markdown-diff.")), "justinkek.markdown-diff");
		const fake = start({ before: "a", after: "b", tab: false, storage });
		fake.vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => "b" });
		gh.rateLimited = true;
		const panel = await fake.openCustomEditor("markdownDiff.file", fake.vscode.Uri.file("/repo/docs/a.md"));
		for (let i = 0; i < 8; i++) await settle();
		check(
			"a page whose comments can't load as GitHub's rate limit is used up says so, and until when",
			fake.messages.filter((m) => m.level === "error").map((m) => m.text),
			[`Couldn't load the pull request's comments: GitHub's hourly API limit is used up until ${at(gh.resetAt)}, so GitHub isn't asked again before then. Refresh the page or come back to the window after that.`],
		);
		gh.rateLimited = false;
		githubLimit.forget();
		await panel.receive({ type: "refresh", request: "r1" });
		for (let i = 0; i < 8; i++) await settle();
		const threads = shownThreads(panel);
		check(
			"once it has reset, a refresh asks GitHub again, and the file the pull request adds takes new comments",
			[threads && threads.canAdd, panel.posted.filter((m) => m.type === "done").map((m) => m.error || "ok")],
			[true, ["ok"]],
		);
		await fake.extension.deactivate();
	}
	check(
		"every change a page or menu makes on GitHub is a background job",
		[...jobsAsked].sort(),
		["addFileToReview", "addToReview", "discard", "edit", "finish", "postSingle", "react", "remove", "reply", "resolve", "submit"],
	);
	check.done();
})();
