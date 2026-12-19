// Markdown Diff's threads in VS Code's own comment boxes on text files, run
// against a stand-in for VS Code: where they show, how they change in place,
// and what each box's buttons send to GitHub.
const { fakeVscode, fakeContext, textDocument, settle, checker } = require("../../test-support/fake-vscode");
const { TextComments, textCommentsOn, textCommentsSetting, hunkLines, oldHunkLines, commentMarkdown, threadsOn, commentContext } = require("../text-comments");

const check = checker();

{
	const { pairedLines } = require("../../shared/review/head-lines");
	const head = Array.from({ length: 4000 }, (_, i) => `line ${i + 1}`);
	const local = head.map((line, i) => (i % 2 ? `${line} edited` : line));
	const pairs = pairedLines(head.join("\n"), local.join("\n"));
	check(
		"a 4000-line file with every other line edited still pairs each kept line with its line at the head, and leaves each edited line unpaired",
		pairs && [pairs[0], pairs[1], pairs[2], pairs[3998], pairs[3999], pairs.filter(Boolean).length],
		[1, 0, 3, 3999, 0, 2000],
	);
	const repeated = Array.from({ length: 3000 }, () => "same");
	const blanks = pairedLines(repeated.join("\n"), ["start", ...repeated.slice(1), "x", "y"].map((line, i) => (i % 3 ? line : `${line} ${i}`)).join("\n"));
	check("a stretch too big to diff with no line found once on each side is left unpaired, never given the head's line numbers", blanks && blanks.slice(0, 4), [0, 0, 0, 0]);
}

check("auto shows them while the GitHub extension isn't there", textCommentsOn("auto", undefined), true);
check("auto hides them while the GitHub extension is", textCommentsOn("auto", { id: "GitHub.vscode-pull-request-github" }), false);
check("on and off say so", [textCommentsOn("on", {}), textCommentsOn("off", undefined)], [true, false]);
{
	const settingWith = (settings) => {
		const { vscode } = require("../../test-support/fake-vscode").fakeVscode({ settings });
		return textCommentsSetting((section) => vscode.workspace.getConfiguration(section));
	};
	check(
		"the setting is reviewComments.textComments, read before markdownDiff.textComments, which is still read while the new one is unset",
		[settingWith({}), settingWith({ "reviewComments.textComments": "off" }), settingWith({ "markdownDiff.textComments": "on" }), settingWith({ "markdownDiff.textComments": "on", "reviewComments.textComments": "off" })],
		["auto", "off", "on", "off"],
	);
}
check(
	"no menu entry sits in a comment menu VS Code keeps for the GitHub extension",
	Object.keys(require("../package.json").contributes.menus).filter((menu) => menu === "comments/commentThread/additionalActions"),
	[],
);
check(
	"a diff's hunks are the new side's lines GitHub takes a comment on",
	hunkLines("@@ -1,3 +1,4 @@\n a\n+b\n@@ -20 +21,0 @@\n-x\n@@ -30,2 +31,6 @@\n"),
	[
		[1, 4],
		[31, 36],
	],
);
check(
	"the base side's hunks are its removed lines and the lines around them, and a deleted file's are all its lines",
	[oldHunkLines("@@ -1,3 +1,4 @@\n a\n+b\n@@ -20 +21,0 @@\n-x\n@@ -30,2 +31,6 @@\n"), oldHunkLines("@@ -1,5 +0,0 @@\n-a\n")],
	[
		[
			[1, 3],
			[20, 20],
			[30, 31],
		],
		[[1, 5]],
	],
);
check(
	"a suggested change shows as the lines it replaces and the lines it suggests",
	commentMarkdown("Try this:\n```suggestion\nnew line\n```\n", ["old line"]),
	"Try this:\n\n**Suggested change**\n\n```diff\n- old line\n+ new line\n```",
);

// GitHub's threads: one current on line 2 of the new side, one on the base,
// and one outdated, left on an older commit
const comment = (id, author, body, extra = {}) => ({
	id,
	url: `https://github.com/o/r/pull/7#discussion_${id}`,
	body,
	createdAt: "2026-01-01T00:00:00Z",
	viewerCanUpdate: author === "me",
	viewerCanDelete: author === "me",
	state: "SUBMITTED",
	author: { login: author, avatarUrl: `https://avatars/${author}` },
	originalCommit: { oid: "old1" },
	...extra,
});
const threads = () => [
	{ id: "T1", path: "src/a.js", line: 2, originalLine: 2, diffSide: "RIGHT", isResolved: false, isOutdated: false, comments: { nodes: [comment("C1", "sam", "Rename this?")] } },
	{ id: "T2", path: "src/a.js", line: 5, originalLine: 5, diffSide: "LEFT", isResolved: true, isOutdated: false, comments: { nodes: [comment("C2", "me", "Why gone?")] } },
	{ id: "T3", path: "src/a.js", line: null, originalLine: 9, diffSide: "RIGHT", isResolved: false, isOutdated: true, comments: { nodes: [comment("C3", "sam", "Old one")] } },
];
check(
	"the file now shows its threads on the new side, an outdated one at the line it was left on, as the rendered page does",
	threadsOn(threads(), { path: "src/a.js", side: "right" }).map((t) => [t.id, t.end, t.outdated]),
	[
		["T1", 2, false],
		["T3", 9, true],
	],
);
check("the base shows its old-side threads", threadsOn(threads(), { path: "src/a.js", side: "left" }).map((t) => t.id), ["T2"]);
check(
	"your comment in an outdated thread on the file now offers no edit, deletion, hiding or suggestion there",
	[commentContext({ canEdit: true, canDelete: true, canMinimize: true }, true, false, false), commentContext({ canEdit: true, canDelete: true, canMinimize: true }, true, false, true)],
	["canEdit canDelete canMinimize hasSuggestion", "none"],
);
check(
	"the commit an outdated thread was left on shows it at its old line",
	threadsOn(threads(), { path: "src/a.js", side: "right", outdated: "old1" }).map((t) => [t.id, t.end]),
	[
		["T1", 2],
		["T3", 9],
	],
);

// What Cmd+Enter in one of VS Code's comment boxes runs: VS Code sorts the
// box's menu into groups by name, each group's entries by their @ number,
// and Cmd+Enter runs the first entry of the last group. Clicking a button
// runs its own entry, so both ways reach the same send.
const menus = require("../package.json").contributes.menus;
const holds = (when, keys) =>
	when.split("&&").every((term) => {
		const t = term.trim();
		const is = t.match(/^(\S+)\s*==\s*(\S+)$/);
		if (is) return keys[is[1]] === is[2];
		const isNot = t.match(/^(\S+)\s*!=\s*(\S+)$/);
		if (isNot) return keys[isNot[1]] !== isNot[2];
		const like = t.match(/^(\S+)\s*=~\s*\/(.*)\/$/);
		if (like) return new RegExp(like[2]).test(keys[like[1]] || "");
		if (t.startsWith("!")) return !keys[t.slice(1)];
		return !!keys[t];
	});
// The buttons a comment box shows, and the one Cmd+Enter presses
const buttons = (menu, keys) => menus[menu].filter((m) => holds(m.when, { commentController: "reviewComments.text", ...keys })).map((m) => m.command);
const cmdEnter = (menu, keys) => {
	const shown = menus[menu].filter((m) => holds(m.when, { commentController: "reviewComments.text", ...keys }));
	const group = (m) => m.group.split("@")[0];
	const order = (m) => Number(m.group.split("@")[1] || 0);
	const groups = [...new Set(shown.map(group))].sort((a, b) => (a === "navigation" ? -1 : b === "navigation" ? 1 : a.localeCompare(b)));
	const last = shown.filter((m) => group(m) === groups.at(-1)).sort((a, b) => order(a) - order(b));
	return last[0] && last[0].command;
};
{
	check(
		"Cmd+Enter in a text editor's comment box sends it, as its first button does: a new comment posts at once or joins your review, a reply replies or joins your review, and an edit saves",
		[
			cmdEnter("comments/commentThread/context", { commentThreadIsEmpty: true }),
			cmdEnter("comments/commentThread/context", { commentThreadIsEmpty: true, "reviewComments.reviewing": true }),
			cmdEnter("comments/commentThread/context", {}),
			cmdEnter("comments/commentThread/context", { "reviewComments.reviewing": true }),
			cmdEnter("comments/comment/context", {}),
		],
		["reviewComments.text.addSingleComment", "reviewComments.text.addReviewComment", "reviewComments.text.reply", "reviewComments.text.addReviewComment", "reviewComments.text.saveEdit"],
	);
	const inOrder = (keys) =>
		menus["comments/commentThread/context"]
			.filter((m) => holds(m.when, { commentController: "reviewComments.text", ...keys }) && m.group.startsWith("inline@"))
			.sort((x, y) => Number(x.group.split("@")[1]) - Number(y.group.split("@")[1]))
			.map((m) => m.command)
			.slice(0, 2);
	check(
		"a new comment's box shows Add Comment as its main button, with Start Review beside it",
		inOrder({ commentThreadIsEmpty: true }),
		["reviewComments.text.addSingleComment", "reviewComments.text.startReview"],
	);
	const offered = (menu, command, keys) => menus[menu].some((m) => m.command === command && holds(m.when.replace(/&& comment =~ \/previewing\//, ""), { commentController: "reviewComments.text", ...keys }));
	check(
		"a new comment, a reply and an edit each offer Preview, and a preview offers Edit",
		[
			offered("comments/commentThread/context", "reviewComments.text.previewReply", { commentThreadIsEmpty: true }),
			offered("comments/commentThread/context", "reviewComments.text.previewReply", {}),
			offered("comments/comment/context", "reviewComments.text.preview", {}),
			menus["comments/comment/title"].some((m) => m.command === "reviewComments.text.backToEdit" && /previewing/.test(m.when)),
		],
		[true, true, true, true],
	);
}

(async () => {
	const fake = fakeVscode();
	const vscode = fake.vscode;
	const context = fakeContext();
	const watchers = new Set();
	const calls = [];
	let loaded = { id: "PR7", threads: threads(), viewer: { login: "me" }, pendingReview: undefined };
	const place = { folder: "/repo", owner: "o", repo: "r", number: 7, path: "src/a.js", side: "right", canAdd: true, hunks: [[1, 4]] };
	const uri = vscode.Uri.file("/repo/src/a.js");
	const doc = textDocument(uri, "one\ntwo\nthree\nfour\n");
	vscode.workspace.textDocuments.push(doc);
	const review = {
		pendingReview: async (run, r) => (calls.push(["start review"]), (r.pendingReview = "R1")),
		addToReview: async (run, r, c) => calls.push(["review comment", c]),
		reply: async (run, r, thread, body) => calls.push(["reply", thread, body, r.pendingReview]),
		edit: async (run, id, body) => calls.push(["edit", id, body]),
		remove: async (run, id) => calls.push(["delete", id]),
		resolve: async (run, id, resolved) => calls.push(["resolve", id, resolved]),
	};
	// Set to a promise, the review loads again only once it settles
	let holdLoad;
	const comments = new TextComments(vscode, {
		placeOf: async (u) => (u.toString() === uri.toString() ? place : undefined),
		saved: () => loaded,
		load: async () => {
			await holdLoad;
			for (const watch of watchers) watch("o/r#7", loaded);
			return loaded;
		},
		run: () => async () => "",
		watchers,
		keyOf: () => "o/r#7",
		review,
		postSingle: async (pr, c) => calls.push(["single comment", c]),
		applySuggestion: async (u, s) => calls.push(["apply", u.toString(), s]),
	});
	vscode.window.visibleTextEditors = [{ document: doc }];
	comments.start(context);
	await settle();
	const controller = fake.commentControllers[0];
	const shown = () => controller.threads.map((t) => [t.range.start.line, t.comments.map((c) => c.author.name), t.contextValue]);
	check(
		"the file's thread shows at its line, from the saved review, and the outdated one at the line it was left on, within the file's lines",
		shown(),
		[
			[1, ["sam"], "unresolved"],
			[4, ["sam"], "unresolved"],
		],
	);
	{
		const old = controller.threads.find((t) => comments.about(t).prThread.outdated);
		check(
			"an outdated thread on the file now is tagged Outdated, takes replies, and offers no edit, deletion, hiding or suggestion",
			[old.label, old.canReply, old.comments[0].contextValue],
			["sam · Outdated", true, "none"],
		);
	}
	{
		// Review Comments opening a thread's box, the other ones left as they are
		const { Collapsed, Expanded } = vscode.CommentThreadCollapsibleState;
		const states = () => controller.threads.filter((t) => !t.disposed).map((t) => t.collapsibleState);
		for (const t of controller.threads) t.collapsibleState = Collapsed;
		comments.openThread(uri, "T3");
		check("a comment opened from the list opens its own box and no other", states(), [Collapsed, Expanded]);
		for (const t of controller.threads) t.collapsibleState = Collapsed;
		await fake.fireVisibleEditors();
		await settle();
		check("and a box closed afterwards stays closed as the file is drawn again", states(), [Collapsed, Collapsed]);
		const resolved = { id: "PR7", viewer: { login: "me" }, threads: threads().slice(0, 2).map((t) => ({ ...t, diffSide: "RIGHT", isResolved: true })) };
		const opened = new TextComments(vscode, {
			placeOf: async () => place,
			saved: () => resolved,
			load: async () => resolved,
			run: () => async () => "",
			watchers: new Set(),
			keyOf: () => "o/r#7",
			review,
		});
		opened.controller = fakeVscode().vscode.comments.createCommentController("opening", "x");
		opened.openThread(uri, "T2");
		await opened.show(uri);
		check(
			"a resolved one in a file not yet open has its box open once the file is drawn, the other resolved one closed",
			opened.controller.threads.map((t) => [opened.about(t).prThread.id, t.collapsibleState]),
			[
				["T1", Collapsed],
				["T2", Expanded],
			],
		);
	}
	check(
		"new comments are offered only on the diff's lines",
		(await controller.commentingRangeProvider.provideCommentingRanges(doc)).map((r) => [r.start.line, r.end.line]),
		[[0, 3]],
	);
	const first = controller.threads[0];
	loaded = { ...loaded, threads: [{ ...threads()[0], comments: { nodes: [comment("C1", "sam", "Rename this?"), comment("C4", "me", "Done")] } }] };
	for (const watch of watchers) watch("o/r#7", loaded);
	check(
		"a reply loaded elsewhere changes the same thread in place, so a box being typed in stays",
		[controller.threads.length, controller.threads[0] === first, shown()[0][1]],
		[1, true, ["sam", "me"]],
	);

	// A new thread from the + on line 3, posted at once or into a review
	const fresh = controller.createCommentThread(uri, new vscode.Range(2, 0, 2, 0), []);
	await fake.run("reviewComments.text.addSingleComment", { thread: fresh, text: "Looks off" });
	check("Add Comment posts a new comment on its line at once", calls.at(-1), ["single comment", { path: "src/a.js", start: 3, end: 3, side: "RIGHT", body: "Looks off" }]);
	check("and its empty box goes, the loaded thread taking its place", fresh.disposed, true);
	check("and the status bar shows it's sending", fake.progress.at(-1).title, "Sending the comment…");
	const twice = controller.createCommentThread(uri, new vscode.Range(3, 0, 3, 0), []);
	const before = calls.length;
	await Promise.all([
		fake.run("reviewComments.text.addSingleComment", { thread: twice, text: "Once only" }),
		fake.run("reviewComments.text.addSingleComment", { thread: twice, text: "Once only" }),
	]);
	await fake.run("reviewComments.text.addSingleComment", { thread: twice, text: "Once only" });
	check("Cmd+Enter pressed twice or three times posts the comment once", calls.length - before, 1);
	const another = controller.createCommentThread(uri, new vscode.Range(0, 0, 1, 0), []);
	await fake.run("reviewComments.text.startReview", { thread: another, text: "Two lines" });
	check("Start Review adds it to your review, over the lines picked", calls.at(-1), ["review comment", { path: "src/a.js", start: 1, end: 2, side: "RIGHT", body: "Two lines" }]);
	check("and its empty box goes, the loaded thread taking its place", another.disposed, true);

	await fake.run("reviewComments.text.reply", { thread: first, text: "Will do" });
	check("Reply posts a reply on the thread", calls.at(-1), ["reply", "T1", "Will do", undefined]);

	// Suggest Change: what the box has and the lines as they are, in a
	// comment to finish, then sent as the box's buttons would
	const suggested = controller.createCommentThread(uri, new vscode.Range(1, 0, 2, 0), []);
	await fake.run("reviewComments.text.suggest", { thread: suggested, text: "Shorter " });
	const draft = suggested.comments[0];
	check(
		"Suggest Change on a new box puts its text and its lines as they are into a comment being written",
		[suggested.comments.length, draft.body, draft.mode === vscode.CommentMode.Editing, draft.contextValue],
		[1, "Shorter\n\n```suggestion\ntwo\nthree\n```", true, "draft"],
	);
	draft.body = "Shorter\n\n```suggestion\n2\n3\n```";
	const sentBefore = calls.length;
	await fake.run("reviewComments.text.saveEdit", draft);
	check(
		"Save sends it as a new comment on those lines",
		[calls.length - sentBefore, calls.at(-1)[1]],
		[1, { path: "src/a.js", start: 2, end: 3, side: "RIGHT", body: "Shorter\n\n```suggestion\n2\n3\n```" }],
	);
	check("and its box goes, the loaded thread taking its place", !!suggested.disposed, true);
	await fake.run("reviewComments.text.suggest", { thread: first, text: "" });
	const onThread = first.comments.at(-1);
	check("on a thread, it suggests a change of the thread's lines", [onThread.draft, onThread.body], [true, "```suggestion\ntwo\n```"]);
	await fake.run("reviewComments.text.cancelEdit", onThread);
	check("Cancel puts it away", first.comments.some((c) => c.draft), false);

	// Preview: the text as it will post, a suggested change as a diff of the
	// lines it replaces; Edit puts the text back as it was
	const previewed = controller.createCommentThread(uri, new vscode.Range(1, 0, 2, 0), []);
	const typed = "Shorter\n\n```suggestion\n2\n3\n```";
	await fake.run("reviewComments.text.previewReply", { thread: previewed, text: typed });
	const shownDraft = previewed.comments[0];
	check(
		"Preview in a new box shows its text as it will post, the suggested change as the lines it replaces and the lines it suggests",
		[previewed.comments.length, shownDraft.mode === vscode.CommentMode.Preview, shownDraft.body.value, shownDraft.label, /previewing/.test(shownDraft.contextValue)],
		[1, true, "Shorter\n\n**Suggested change**\n\n```diff\n- two\n- three\n+ 2\n+ 3\n```", "Preview", true],
	);
	await fake.run("reviewComments.text.backToEdit", shownDraft);
	check(
		"Edit puts the text back in a box being written, nothing lost",
		[shownDraft.mode === vscode.CommentMode.Editing, shownDraft.body, shownDraft.contextValue, shownDraft.label],
		[true, typed, "draft", undefined],
	);
	shownDraft.body = typed + "\n\nThanks";
	await fake.run("reviewComments.text.preview", shownDraft);
	check("Preview in that box shows what it now has", [shownDraft.mode === vscode.CommentMode.Preview, shownDraft.body.value.endsWith("Thanks")], [true, true]);
	await fake.run("reviewComments.text.backToEdit", shownDraft);
	const previewSent = calls.length;
	await fake.run("reviewComments.text.saveEdit", shownDraft);
	check(
		"and Save sends the text written, not the preview",
		[calls.length - previewSent, calls.at(-1)[1]],
		[1, { path: "src/a.js", start: 2, end: 3, side: "RIGHT", body: typed + "\n\nThanks" }],
	);
	await fake.run("reviewComments.text.previewReply", { thread: first, text: "Plain *reply*" });
	const replyPreview = first.comments.at(-1);
	check("Preview under a thread shows the reply as it will post", [replyPreview.draft, replyPreview.body.value], [true, "Plain *reply*"]);
	await fake.run("reviewComments.text.backToEdit", replyPreview);
	await fake.run("reviewComments.text.cancelEdit", replyPreview);
	check("and Cancel after Edit puts it away", first.comments.some((c) => c.draft), false);
	const oldSide = controller.threads.find((t) => comments.about(t).prThread && comments.about(t).prThread.side === "left");
	if (oldSide) {
		await fake.run("reviewComments.text.suggest", { thread: oldSide, text: "" });
		check("on the base side it can't, and says so", fake.messages.at(-1).text, "A change can only be suggested on the pull request's file as it is now.");
	}
	await fake.run("reviewComments.text.startReview", { thread: first, text: "Later" });
	check("Start Review on a reply starts your review, then replies into it", calls.slice(-2), [["start review"], ["reply", "T1", "Later", "R1"]]);
	let release;
	holdLoad = new Promise((r) => (release = r));
	const replyBefore = review.reply;
	review.reply = async (run, r, thread, body) => (calls.push(["reply", thread, body]), { id: "C20", body, state: "SUBMITTED", author: { login: "me" } });
	const count = controller.threads.find((t) => t === first).comments.length;
	await fake.run("reviewComments.text.reply", { thread: first, text: "Shown at once" });
	check("a reply shows from GitHub's answer, before the review has loaded again", first.comments.length, count + 1);
	release();
	holdLoad = undefined;
	review.reply = replyBefore;
	await settle();

	const mine = first.comments[1];
	await fake.run("reviewComments.text.edit", mine);
	check("Edit turns your comment's box into a text box with its text", [mine.mode, mine.body], [vscode.CommentMode.Editing, "Done"]);
	loaded = { ...loaded, threads: [] };
	for (const watch of watchers) watch("o/r#7", loaded);
	check("a load while you edit leaves that thread alone", [controller.threads.includes(first), first.comments[1] === mine], [true, true]);
	const ownContext = mine.contextValue;
	mine.body = "Done, *renamed*";
	await fake.run("reviewComments.text.preview", mine);
	check(
		"Preview while editing your comment shows the new text as it will post, offering Edit and none of the comment's own buttons",
		[mine.mode, mine.body.value, mine.contextValue],
		[vscode.CommentMode.Preview, "Done, *renamed*", "previewing"],
	);
	await fake.run("reviewComments.text.backToEdit", mine);
	check("and Edit puts the new text back, with the comment's own buttons", [mine.mode, mine.body, mine.contextValue], [vscode.CommentMode.Editing, "Done, *renamed*", ownContext]);
	mine.body = "Done, renamed";
	await fake.run("reviewComments.text.saveEdit", mine);
	check("Save sends the new text", calls.at(-1), ["edit", "C4", "Done, renamed"]);
	check("and closes the text box, showing the saved text", [mine.mode, String(mine.body.value || mine.body)], [vscode.CommentMode.Preview, "Done, renamed"]);
	const edits = calls.length;
	await fake.run("reviewComments.text.saveEdit", mine);
	check("and Save again a moment later sends nothing more", calls.length, edits);
	const replies = calls.length;
	await Promise.all([
		fake.run("reviewComments.text.reply", { thread: first, text: "Twice?" }),
		fake.run("reviewComments.text.reply", { thread: first, text: "Twice?" }),
	]);
	check("a reply sent twice posts once", calls.slice(replies).filter((c) => c[0] === "reply").length, 1);

	// While a box is sent, by its button or by Cmd+Enter, which presses the
	// box's first button, its buttons stay where they are but are off, so
	// neither a click nor Cmd+Enter sends it again, and they come back on
	// once GitHub has answered. A command is off as its enablement says.
	{
		const commands = require("../package.json").contributes.commands;
		const on = (command, keys) => {
			const c = commands.find((x) => x.command === command);
			return !c.enablement || holds(c.enablement, keys);
		};
		// Each button the box shows, and whether it's on
		const shown = (menu, keys) => buttons(menu, keys).map((command) => [command, on(command, keys)]);
		const held = (name, owner = review) => {
			const real = owner[name];
			let answer;
			const gate = new Promise((r) => (answer = r));
			owner[name] = async (...args) => (await gate, real(...args));
			return () => (answer(), (owner[name] = real));
		};
		loaded = { ...loaded, threads: [{ ...threads()[0], comments: { nodes: [comment("C1", "sam", "Rename this?"), comment("C4", "me", "Done")] } }] };
		for (const watch of watchers) watch("o/r#7", loaded);
		const threadKeys = (thread) => ({ commentThread: thread.contextValue, commentThreadIsEmpty: !thread.comments.length });
		const allOff = (list) => list.map(([command]) => [command, false]);
		for (const how of ["Reply clicked", "Cmd+Enter"]) {
			const thread = controller.threads.find((t) => t.contextValue === "unresolved");
			const before = shown("comments/commentThread/context", threadKeys(thread));
			const command = how === "Cmd+Enter" ? cmdEnter("comments/commentThread/context", threadKeys(thread)) : "reviewComments.text.reply";
			const release = held("reply");
			const going = fake.run(command, { thread, text: "Held by " + how });
			await settle();
			const during = shown("comments/commentThread/context", threadKeys(thread));
			const pressed = cmdEnter("comments/commentThread/context", threadKeys(thread));
			const pressedOn = on(pressed, threadKeys(thread));
			release();
			await going;
			check(
				`a reply sent with ${how} keeps its buttons, Resolve Conversation among them, and turns them all off, Cmd+Enter's too, until GitHub answers`,
				[during, pressedOn, shown("comments/commentThread/context", threadKeys(thread))],
				[allOff(before), false, before],
			);
		}
		{
			const thread = controller.threads.find((t) => t.contextValue === "unresolved");
			const before = shown("comments/commentThread/context", threadKeys(thread));
			const release = held("reply");
			const going = fake.run("reviewComments.text.reply", { thread, text: "Held through a redraw" });
			await settle();
			for (const watch of watchers) watch("o/r#7", { ...loaded });
			await settle();
			const during = shown("comments/commentThread/context", threadKeys(thread));
			release();
			await going;
			check(
				"a reply's thread drawn again while it's sending keeps its buttons off until GitHub answers, then gives them back",
				[during, shown("comments/commentThread/context", threadKeys(thread))],
				[allOff(before), before],
			);
		}
		for (const [how, expected, hold] of [
			["Start Review clicked", "reviewComments.text.startReview", () => held("addToReview")],
			["Cmd+Enter", "reviewComments.text.addSingleComment", () => held("postSingle", comments.deps)],
		]) {
			const fresh = controller.createCommentThread(uri, new vscode.Range(1, 0, 1, 0), []);
			const before = shown("comments/commentThread/context", threadKeys(fresh));
			const command = how === "Cmd+Enter" ? cmdEnter("comments/commentThread/context", threadKeys(fresh)) : "reviewComments.text.startReview";
			const open = hold();
			const going = fake.run(command, { thread: fresh, text: "New, held by " + how });
			await settle();
			const during = shown("comments/commentThread/context", threadKeys(fresh));
			open();
			await going;
			check(`a new comment sent with ${how} keeps its buttons and turns them all off until GitHub answers`, [command, during], [expected, allOff(before)]);
		}
		for (const how of ["Save clicked", "Cmd+Enter"]) {
			const thread = controller.threads.find((t) => t.comments.some((c) => c.prComment && c.prComment.id === "C4"));
			const own = thread.comments.find((c) => c.prComment.id === "C4");
			await fake.run("reviewComments.text.edit", own);
			own.body = "Saved by " + how;
			const was = own.contextValue;
			const before = shown("comments/comment/context", { comment: was });
			const command = how === "Cmd+Enter" ? cmdEnter("comments/comment/context", { comment: was }) : "reviewComments.text.saveEdit";
			const release = held("edit");
			const going = fake.run(command, own);
			await settle();
			const during = shown("comments/comment/context", { comment: own.contextValue });
			release();
			await going;
			check(
				`an edit saved with ${how} keeps Save, Cancel and Preview and turns them off until GitHub answers`,
				[command, during, own.contextValue],
				["reviewComments.text.saveEdit", allOff(before), was],
			);
		}
	}

	fake.clipboardText = "";
	loaded = { ...loaded, threads: threads() };
	for (const watch of watchers) watch("o/r#7", loaded);
	await fake.run("reviewComments.text.copyLink", controller.threads.find((t) => t.comments[0].prComment.id === "C1").comments[0]);
	check("Copy Comment Link copies its address on GitHub", fake.clipboardText, "https://github.com/o/r/pull/7#discussion_C1");
	fake.opened.length = 0;
	await fake.run("reviewComments.text.openOnGitHub", controller.threads.find((t) => t.comments[0].prComment.id === "C1").comments[0]);
	check("Open on GitHub opens its address on GitHub", fake.opened, ["https://github.com/o/r/pull/7#discussion_C1"]);
	fake.clipboardText = "";
	await fake.run("reviewComments.text.copyMarkdown", controller.threads.find((t) => t.comments[0].prComment.id === "C1").comments[0]);
	check("Copy Markdown copies the comment's own Markdown", fake.clipboardText, controller.threads.find((t) => t.comments[0].prComment.id === "C1").comments[0].prComment.body);
	fake.opened.length = 0;
	await fake.run("reviewComments.text.referenceInNewIssue", controller.threads.find((t) => t.comments[0].prComment.id === "C1").comments[0]);
	check("Reference in New Issue opens a new issue on the comment's repository", String(fake.opened[0] || "").startsWith("https://github.com/o/r/issues/new?body="), true);
	{
		const { contributes } = require("../package.json");
		const overflow = contributes.menus["comments/comment/title"].filter((m) => m.group && !m.group.startsWith("inline")).sort((a, b) => a.group.split("@")[0].localeCompare(b.group.split("@")[0]) || Number(a.group.split("@")[1]) - Number(b.group.split("@")[1])).map((m) => `${m.group.split("@")[0]} ${m.command.replace("reviewComments.text.", "")}`);
		check(
			"a code-file comment's ... menu reads in GitHub's order: Copy link, Copy Markdown, Quote reply, Reference in new issue, then Open on GitHub; below a line, Edit, Hide or Unhide, Delete",
			overflow,
			["1_github copyLink", "1_github copyMarkdown", "1_github quoteReply", "1_github referenceInNewIssue", "1_github openOnGitHub", "2_mine edit", "2_mine minimize", "2_mine unminimize", "2_mine delete"],
		);
	}
	await fake.run("reviewComments.text.resolve", controller.threads.find((t) => t.comments[0].prComment.id === "C1"));
	check("Resolve resolves the thread", calls.at(-1), ["resolve", "T1", true]);
	calls.length = 0;
	await fake.run("reviewComments.text.resolve", { thread: controller.threads.find((t) => t.comments[0].prComment.id === "C1"), text: "" });
	check("Resolve under the comment box resolves the thread too", calls.at(-1), ["resolve", "T1", true]);
	// VS Code empties the box once a button under it has run, so text typed
	// there goes as a reply before the thread is resolved
	calls.length = 0;
	const typedIn = controller.threads.find((t) => t.comments[0].prComment.id === "C1");
	await fake.run("reviewComments.text.replyAndResolve", { thread: typedIn, text: "Done, closing" });
	await fake.run("reviewComments.text.resolve", { thread: typedIn, text: "Typed, then Resolve" });
	check(
		"Reply and Resolve, or Resolve with text in the box, posts the text as a reply, then resolves the thread",
		calls.filter((c) => c[0] !== "start review").map((c) => c.slice(0, 3)),
		[
			["reply", "T1", "Done, closing"],
			["resolve", "T1", true],
			["reply", "T1", "Typed, then Resolve"],
			["resolve", "T1", true],
		],
	);
	{
		const { resolve } = review;
		review.resolve = async () => {
			throw new Error("no resolving");
		};
		const seen = fake.messages.length;
		await fake.run("reviewComments.text.replyAndResolve", { thread: typedIn, text: "In, not resolved" });
		review.resolve = resolve;
		check(
			"a reply GitHub took whose thread it didn't resolve says the reply is in, and what failed",
			[calls.filter((c) => c[2] === "In, not resolved").length, fake.messages.slice(seen).map((m) => m.text)],
			[1, ["GitHub took the reply but didn't resolve the conversation: no resolving"]],
		);
	}
	{
		const box = require("../package.json").contributes.menus["comments/commentThread/context"];
		const shown = (empty) =>
			box
				.filter((m) => /reviewComments\.text\.(resolve|replyAndResolve)$/.test(m.command))
				.filter((m) => (empty ? !/!commentIsEmpty/.test(m.when) : /!commentIsEmpty/.test(m.when)))
				.map((m) => m.command);
		check("the box under a thread offers Resolve while it's empty and Reply and Resolve once it has text", [shown(true), shown(false)], [["reviewComments.text.resolve"], ["reviewComments.text.replyAndResolve"]]);
	}

	// The keys on a comment in focus: the thread at the cursor
	fake.vscode.window.activeTextEditor = { document: doc, selection: { active: new vscode.Position(1, 0) } };
	fake.clipboardText = "";
	await fake.run("reviewComments.text.copyLinkFocused");
	check("c copies the link of the comment at the cursor's thread", fake.clipboardText, "https://github.com/o/r/pull/7#discussion_C1");
	loaded = { ...loaded, threads: [{ ...threads()[0], comments: { nodes: [comment("C1", "sam", "Rename this?"), comment("C5", "me", "ok")] } }] };
	for (const watch of watchers) watch("o/r#7", loaded);
	await fake.run("reviewComments.text.deleteFocused");
	check("d deletes your comment there, with no question asked", calls.at(-1), ["delete", "C5"]);

	// A suggested change, applied to the file
	loaded = {
		...loaded,
		threads: [{ ...threads()[0], comments: { nodes: [comment("C6", "sam", "```suggestion\nTWO\n```")] } }],
	};
	for (const watch of watchers) watch("o/r#7", loaded);
	const suggesting = controller.threads[0].comments[0];
	check("a suggestion offers Apply Suggestion", /hasSuggestion/.test(suggesting.contextValue), true);
	await fake.run("reviewComments.text.applySuggestion", suggesting);
	check(
		"Apply Suggestion writes it in place of the lines it was left on",
		calls.at(-1),
		["apply", "file:///repo/src/a.js", { start: 2, end: 2, removed: ["two"], added: ["TWO"] }],
	);
	// A comment on the whole file has no lines to change
	loaded = {
		...loaded,
		threads: [{ id: "TF", path: "src/a.js", subjectType: "FILE", line: null, originalLine: null, diffSide: "RIGHT", isResolved: false, isOutdated: false, comments: { nodes: [comment("C7", "sam", "```suggestion\nwhole\n```")] } }],
	};
	for (const watch of watchers) watch("o/r#7", loaded);
	const onFile = controller.threads.find((t) => !t.disposed && comments.about(t).prThread && comments.about(t).prThread.file);
	const applies = calls.length;
	await fake.run("reviewComments.text.applySuggestion", onFile.comments[0]);
	await fake.run("reviewComments.text.suggest", { thread: onFile, text: "" });
	check(
		"a suggestion in a comment on the whole file offers no Apply Suggestion, applies nothing, and Suggest Change there says why",
		[/hasSuggestion/.test(onFile.comments[0].contextValue), calls.length - applies, onFile.comments.some((c) => c.draft), fake.messages.at(-1).text],
		[false, 0, false, "A comment on the whole file has no lines to suggest a change to."],
	);
	// Images uploaded to GitHub open only when signed in, so they show at the
	// signed addresses GitHub's rendering of the comment gives, as on the page
	loaded = {
		...loaded,
		threads: [
			{
				...threads()[0],
				comments: {
					nodes: [
						comment("C8", "sam", 'Look ![shot](https://github.com/user-attachments/assets/a1) and <img width="20" src="https://github.com/user-attachments/assets/b2">', {
							bodyHTML:
								'<p>Look <img src="https://private-user-images.githubusercontent.com/9/a1.png?jwt=one&amp;x=1"> and <img width="20" src="https://private-user-images.githubusercontent.com/9/b2.png?jwt=two"></p>',
						}),
					],
				},
			},
		],
	};
	for (const watch of watchers) watch("o/r#7", loaded);
	const pictured = controller.threads.find((t) => !t.disposed && t.comments[0] && t.comments[0].prComment.id === "C8").comments[0];
	check(
		"a comment's uploaded images show at GitHub's signed addresses, an image put in as HTML too",
		[pictured.body.value, pictured.body.supportHtml],
		[
			'Look ![shot](https://private-user-images.githubusercontent.com/9/a1.png?jwt=one&x=1) and <img width="20" src="https://private-user-images.githubusercontent.com/9/b2.png?jwt=two">',
			true,
		],
	);

	// The thread's title buttons GitHub's comments had
	await fake.run("reviewComments.text.collapseAll");
	check(
		"Collapse All Comments closes every thread shown",
		controller.threads.filter((t) => !t.disposed).map((t) => t.collapsibleState),
		controller.threads.filter((t) => !t.disposed).map(() => vscode.CommentThreadCollapsibleState.Collapsed),
	);
	await fake.run("reviewComments.text.goToReview");
	check("Go to Review opens this branch's pull request's overview, whose review box finishes a review", fake.executed.at(-1), "pullRequests.openOverview");

	// The file in the worktree has a line the pull request's head doesn't,
	// above the thread GitHub keeps on the head's line 2
	{
		const fake2 = fakeVscode();
		const vs = fake2.vscode;
		const sent = [];
		const at = { id: "PR7", head: "head1", threads: [threads()[0]], viewer: { login: "me" } };
		const placed = { folder: "/repo", owner: "o", repo: "r", number: 7, path: "src/a.js", side: "right", canAdd: true, hunks: [[1, 5]] };
		const file = vs.Uri.file("/repo/src/a.js");
		const edited = textDocument(file, "added\none\ntwo\nthree\nfour\n");
		vs.workspace.textDocuments.push(edited);
		const asked = [];
		const boxes = new TextComments(vs, {
			placeOf: async () => placed,
			saved: () => at,
			load: async () => at,
			run: () => async () => "",
			watchers: new Set(),
			keyOf: () => "o/r#7",
			review: {},
			postSingle: async (pr, c) => sent.push(c),
			applySuggestion: async () => {},
			headText: async (pr, head) => (asked.push(head), "one\ntwo\nthree\nfour\n"),
		});
		vs.window.visibleTextEditors = [{ document: edited }];
		boxes.start(fakeContext());
		await settle();
		const drawn = fake2.commentControllers[0];
		check(
			"a thread on the head's line sits on the same text in the worktree file, a line lower there, the head read once",
			[drawn.threads.filter((t) => !t.disposed).map((t) => t.range.start.line), asked],
			[[2], ["head1"]],
		);
		const box = drawn.createCommentThread(file, new vs.Range(3, 0, 3, 0), []);
		await fake2.run("reviewComments.text.addSingleComment", { thread: box, text: "On three" });
		check("a new comment on the worktree file's line 4 posts on the head's line 3, as GitHub numbers it", [sent.at(-1).start, sent.at(-1).end], [3, 3]);
	}

	// A file in the worktree with a line typed here and not yet pushed: the
	// lines GitHub takes comments on are its diff's, to the pushed head,
	// moved past the edit; the typed line takes none and is marked
	{
		const fake3 = fakeVscode();
		const vs = fake3.vscode;
		let at = { id: "PR7", head: "head1", threads: [], viewer: { login: "me" } };
		const asked = [];
		const placed = (head) => ({ folder: "/repo", owner: "o", repo: "r", number: 7, path: "src/a.js", side: "right", canAdd: true, hunks: [[2, 3]], hunksAt: head || "head1" });
		const file = vs.Uri.file("/repo/src/a.js");
		const editor = { decorations: [], setDecorations: (type, ranges) => editor.decorations.push(ranges) };
		const open = (text) => {
			editor.document = textDocument(file, text);
			vs.workspace.textDocuments.splice(0, vs.workspace.textDocuments.length, editor.document);
			return editor.document;
		};
		open("one\ntwo\nlocal\nthree\nfour\n");
		const watchers = new Set();
		const boxes = new TextComments(vs, {
			placeOf: async (u, head) => (asked.push(head), placed(head)),
			saved: () => at,
			load: async () => at,
			run: () => async () => "",
			watchers,
			keyOf: () => "o/r#7",
			review: {},
			postSingle: async () => {},
			applySuggestion: async () => {},
			headText: async () => "one\ntwo\nthree\nfour\n",
		});
		vs.window.visibleTextEditors = [editor];
		boxes.start(fakeContext());
		await settle();
		const drawn = fake3.commentControllers[0];
		const ranges = async () => (await drawn.commentingRangeProvider.provideCommentingRanges(editor.document)).map((r) => [r.start.line, r.end.line]);
		const marked = () => (editor.decorations.at(-1) || []).map((d) => [d.range.start.line, d.range.end.line, d.hoverMessage && d.hoverMessage.value]);
		check(
			"a worktree file with a line not yet pushed takes comments on the head's hunk lines moved past it, and none on the typed line",
			await ranges(),
			[
				[1, 1],
				[3, 3],
			],
		);
		check("the typed line is marked as not on GitHub, with why on hover", marked(), [[2, 2, "Not on GitHub yet - push to comment here"]]);
		// Typed again: the line pushed back to the head's text, once typing pauses
		const before = editor.decorations.length;
		fake3.fireChanged(open("one\ntwo\nthree\nfour\n"));
		await new Promise((resolve) => setTimeout(resolve, 400));
		check(
			"once typing pauses, a file back to the head's text loses the mark and takes comments on the hunk's lines again",
			[editor.decorations.length > before, marked(), await ranges()],
			[true, [], [[1, 2]]],
		);
		// A push moves the pull request's head: the comment lines worked out
		// again at it
		at = { ...at, head: "head2" };
		for (const watch of watchers) watch("o/r#7", at);
		await settle();
		check("a new head asks for the file's comment lines again at that head", asked.at(-1), "head2");
	}

	// The base side of the This Pull Request side bar's diff, where the
	// branch left its base: a new comment there is on the base's lines
	{
		const fake4 = fakeVscode();
		const vs = fake4.vscode;
		const sent = [];
		const at = { id: "PR7", head: "head1", threads: [], viewer: { login: "me" } };
		const base = vs.Uri.from({ scheme: "pullRequests-git", path: "/src/a.js", query: JSON.stringify({ dir: "/repo", ref: "base1", file: "src/a.js" }) });
		const old = textDocument(base, "one\ngone\nthree\n");
		vs.workspace.textDocuments.push(old);
		const boxes = new TextComments(vs, {
			placeOf: async () => ({ folder: "/repo", owner: "o", repo: "r", number: 7, path: "src/a.js", side: "left", canAdd: true, hunks: [[1, 3]] }),
			saved: () => at,
			load: async () => at,
			run: () => async () => "",
			watchers: new Set(),
			keyOf: () => "o/r#7",
			review: { addToReview: async (run, r, c) => sent.push(["review", c]) },
			postSingle: async (pr, c) => sent.push(["single", c]),
			applySuggestion: async () => {},
			headText: async () => "one\nthree\n",
		});
		vs.window.visibleTextEditors = [{ document: old }];
		boxes.start(fakeContext());
		await settle();
		const drawn = fake4.commentControllers[0];
		await fake4.run("reviewComments.text.addSingleComment", { thread: drawn.createCommentThread(base, new vs.Range(1, 0, 1, 0), []), text: "Why remove it?" });
		await fake4.run("reviewComments.text.startReview", { thread: drawn.createCommentThread(base, new vs.Range(0, 0, 1, 0), []), text: "These two" });
		check(
			"a new comment on the base side goes on the base's lines, as removed lines are, posted at once or into your review",
			sent.map(([how, c]) => [how, c.side, c.start, c.end]),
			[
				["single", "LEFT", 2, 2],
				["review", "LEFT", 1, 2],
			],
		);
	}

	// Comment on File, from a pull request file's editor menus: a comment on
	// the whole file, posted at once or into your review
	{
		const fake5 = fakeVscode();
		const vs = fake5.vscode;
		const sent = [];
		const at = { id: "PR7", head: "head1", threads: [], viewer: { login: "me" } };
		const file = vs.Uri.file("/repo/src/a.js");
		const other = vs.Uri.file("/repo/src/b.js");
		const opened = textDocument(file, "one\ntwo\n");
		vs.workspace.textDocuments.push(opened);
		const boxes = new TextComments(vs, {
			placeOf: async (u) => (u.toString() === file.toString() ? { folder: "/repo", owner: "o", repo: "r", number: 7, path: "src/a.js", side: "right", canAdd: true, hunks: [[1, 2]] } : undefined),
			saved: () => at,
			load: async () => at,
			run: () => async () => "",
			watchers: new Set(),
			keyOf: () => "o/r#7",
			review: { addFileToReview: async (run, r, c) => sent.push(["review", c]) },
			postSingle: async (pr, c) => sent.push(["single", c]),
			applySuggestion: async () => {},
		});
		vs.window.visibleTextEditors = [{ document: opened }];
		boxes.start(fakeContext());
		await settle();
		const told = () => fake5.executed.filter((e) => Array.isArray(e) && e[0] === "setContext" && e[1] === "reviewComments.textPrFile").at(-1);
		vs.window.activeTextEditor = { document: textDocument(other, "x\n") };
		fake5.fireActiveEditor(vs.window.activeTextEditor);
		await settle();
		const offFile = told();
		vs.window.activeTextEditor = { document: opened };
		fake5.fireActiveEditor(vs.window.activeTextEditor);
		await settle();
		check("Comment on File shows in the menus only while a pull request file is in front", [offFile[2], told()[2]], [false, true]);
		const controller = fake5.commentControllers.at(-1);
		const boxes5 = () => controller.threads.filter((t) => !t.range && !t.comments.length);
		await fake5.run("reviewComments.text.commentOnFile");
		await fake5.run("reviewComments.text.commentOnFile", file);
		const box = boxes5()[0];
		check(
			"it opens one empty comment box on the whole file, at its top as a line's box opens, asking nothing in a one-line input",
			[boxes5().length, box && String(box.uri), box && box.canReply, box && box.collapsibleState, fake5.messages.filter((m) => m.level === "inputBox" || m.level === "quickPick").length],
			[1, String(file), true, vs.CommentThreadCollapsibleState.Expanded, 0],
		);
		await fake5.run("reviewComments.text.addSingleComment", { thread: box, text: "   " });
		await fake5.run("reviewComments.text.addSingleComment", { thread: box, text: "Whole file note" });
		await fake5.run("reviewComments.text.commentOnFile", file);
		await fake5.run("reviewComments.text.startReview", { thread: boxes5()[0], text: "Into my review" });
		check(
			"its Add Comment posts it on the whole file at once and its Start Review puts it into your review, each closing the box, and an empty one sends nothing",
			[sent, boxes5().length],
			[
				[
					["single", { file: true, body: "Whole file note", head: "head1" }],
					["review", { path: "src/a.js", body: "Into my review" }],
				],
				0,
			],
		);
		await fake5.run("reviewComments.text.commentOnFile", other);
		check("and on a file not in the pull request, says so", fake5.messages.at(-1).text, "This file isn't in the pull request.");
		await fake5.run("reviewComments.text.commentOnFile", file);
		await fake5.run("reviewComments.text.suggest", { thread: boxes5()[0], text: "x" });
		check("Suggest Change in a whole-file box says the file has no lines to change", fake5.messages.at(-1).text, "A comment on the whole file has no lines to suggest a change to.");
		// While your review is pending GitHub takes no comment on its own from
		// you, so a new one goes into the review, as a reply already does
		at.pendingReview = "R1";
		await fake5.run("reviewComments.text.addReviewComment", { thread: boxes5()[0], text: "While reviewing" });
		const single = require("../package.json").contributes.menus["comments/commentThread/context"].find((m) => m.command === "reviewComments.text.addSingleComment");
		check(
			"with your review pending, the box's Add Review Comment puts it into the review, and a new comment's box offers no Add Comment",
			[sent.at(-1), single.when.includes("!reviewComments.reviewing")],
			[["review", { path: "src/a.js", body: "While reviewing" }], true],
		);
		const onTitle = require("../package.json").contributes.menus["editor/title"].find((m) => m.command === "reviewComments.text.commentOnFile");
		check(
			"Comment on File is a button in a pull request diff's title bar, as on the rendered page",
			onTitle && [onTitle.when, onTitle.group.startsWith("navigation")],
			["(isInDiffEditor || pullRequests.inFileView) && reviewComments.textPrFile", true],
		);
	}

	// Your pending review, finished from a thread's title bar
	{
		const fake6 = fakeVscode();
		const vs = fake6.vscode;
		const asked = [];
		const at = {
			id: "PR7",
			head: "head1",
			pendingReview: "R1",
			viewer: { login: "me" },
			threads: [{ ...threads()[0], comments: { nodes: [comment("C1", "me", "Draft", { state: "PENDING" })] } }],
		};
		const file = vs.Uri.file("/repo/src/a.js");
		const opened = textDocument(file, "one\ntwo\nthree\n");
		vs.workspace.textDocuments.push(opened);
		const boxes = new TextComments(vs, {
			placeOf: async () => ({ folder: "/repo", owner: "o", repo: "r", number: 7, path: "src/a.js", side: "right", canAdd: true, hunks: [[1, 3]] }),
			saved: () => at,
			load: async () => at,
			run: () => async () => "",
			watchers: new Set(),
			keyOf: () => "o/r#7",
			review: {
				submit: async (run, r, event, body) => asked.push(["submit", r.pendingReview, event, body]),
				discard: async (run, r) => asked.push(["discard", r.pendingReview]),
			},
			postSingle: async () => {},
			applySuggestion: async () => {},
		});
		vs.window.visibleTextEditors = [{ document: opened }];
		boxes.start(fakeContext());
		await settle();
		const thread = fake6.commentControllers[0].threads.find((t) => !t.disposed);
		fake6.answers.push((items) => items.find((i) => i.event === "APPROVE"), "  Ship it  ");
		await fake6.run("reviewComments.text.submitReview", thread);
		fake6.answers.push(undefined);
		await fake6.run("reviewComments.text.submitReview", thread);
		fake6.answers.push((items) => items[0], undefined);
		await fake6.run("reviewComments.text.submitReview", thread);
		check(
			"Finish Review in a thread offers what it does everywhere - Comment, Approve, Request changes and Discard review - takes a comment on the whole review, and submits your pending review, sending nothing when either box is closed",
			[fake6.messages.filter((m) => m.level === "quickPick")[0].items.map((i) => i.label), asked],
			[
				["Comment", "Approve", "Request changes", "Discard review"],
				[["submit", "R1", "APPROVE", "Ship it"]],
			],
		);
		at.yours = true;
		fake6.answers.push(undefined);
		await fake6.run("reviewComments.text.submitReview", thread);
		check(
			"and on your own pull request offers only Comment, as GitHub refuses the others there, and Discard review",
			fake6.messages.filter((m) => m.level === "quickPick").at(-1).items.map((i) => i.label),
			["Comment", "Discard review"],
		);
		asked.length = 0;
		fake6.answers.push((items) => items.find((i) => i.discard), "Discard Review");
		await fake6.run("reviewComments.text.submitReview", thread);
		check("Discard review there asks, then discards your pending review", asked, [["discard", "R1"]]);
		{
			let boxAsked;
			fake6.commandResults["pullRequests.finishReview"] = (arg) => ((boxAsked = arg), true);
			const picksBefore = fake6.messages.filter((m) => m.level === "quickPick").length;
			asked.length = 0;
			await fake6.run("reviewComments.text.submitReview", thread);
			check(
				"when this window's pull request is this one, Finish Review opens the overview's review box instead, asking nothing in a picker",
				[boxAsked && typeof boxAsked.number, boxAsked && typeof boxAsked.folder, fake6.messages.filter((m) => m.level === "quickPick").length - picksBefore, asked],
				["number", "string", 0, []],
			);
			delete fake6.commandResults["pullRequests.finishReview"];
		}
		delete at.yours;
		const title = require("../package.json").contributes.menus["comments/commentThread/title"];
		check(
			"Finish Review sits in a thread's title bar while you have a review in progress",
			title.find((m) => m.command === "reviewComments.text.submitReview").when,
			"commentController == reviewComments.text && reviewComments.reviewing",
		);
		asked.length = 0;
		fake6.answers.push(undefined);
		await fake6.run("reviewComments.text.discardReview", thread);
		const warned = fake6.messages.filter((m) => m.level === "warning").at(-1);
		fake6.answers.push("Discard Review");
		await fake6.run("reviewComments.text.discardReview", thread);
		check(
			"Discard Review asks first, saying how many comments go with it, and deletes your pending review only once you say so",
			[warned.text, asked],
			["Discard your pending review and its 1 comment?", [["discard", "R1"]]],
		);
		check(
			"Discard Review sits in a thread's title bar while you have a review in progress",
			title.find((m) => m.command === "reviewComments.text.discardReview").when,
			"commentController == reviewComments.text && reviewComments.reviewing",
		);
	}

	// What the rendered page's comments have that VS Code's boxes take too:
	// reactions, a comment hidden on GitHub folded to a note, a file attached
	// from disk, and who's in the thread
	{
		const fake3 = fakeVscode();
		const vs = fake3.vscode;
		const asked = [];
		const posted = [];
		const at = {
			id: "PR7",
			viewer: { login: "me" },
			threads: [
				{
					...threads()[0],
					comments: {
						nodes: [
							comment("C1", "sam", "Rename this?", { reactionGroups: [{ content: "THUMBS_UP", viewerHasReacted: true, reactors: { totalCount: 2 } }] }),
							comment("C2", "me", "Buy now", { isMinimized: true, minimizedReason: "OFF_TOPIC", viewerCanMinimize: true }),
							comment("C3", "sam", "Thanks", { viewerCanMinimize: true, lastEditedAt: "2026-01-02T00:00:00Z" }),
						],
					},
				},
			],
		};
		const placed = { folder: "/repo", owner: "o", repo: "r", number: 7, path: "src/a.js", side: "right", canAdd: true, hunks: [[1, 4]] };
		const file = vs.Uri.file("/repo/src/a.js");
		const opened = textDocument(file, "one\ntwo\nthree\nfour\n");
		vs.workspace.textDocuments.push(opened);
		let filter = { resolved: false, unresolved: true };
		const boxes = new TextComments(vs, {
			placeOf: async () => placed,
			commentFilter: () => filter,
			saved: () => at,
			load: async () => at,
			run: () => async () => "",
			watchers: new Set(),
			keyOf: () => "o/r#7",
			review: {
				react: async (run, id, content, add) => asked.push(["react", id, content, add]),
				reply: async (run, r, thread, body) => asked.push(["reply", thread, body]),
				minimize: async (run, id, reason) => asked.push(["minimize", id, reason]),
				unminimize: async (run, id) => asked.push(["unminimize", id]),
				people: async () => (asked.push(["people"]), [{ login: "kim", name: "Kim Lee" }, { login: "sam", name: "Sam Park" }]),
			},
			postSingle: async (pr, c) => posted.push(c.attach ? { ...c, body: await c.attach.upload() } : c),
			upload: async (pr, f) => (asked.push(["upload", f.name, f.type, f.bytes.toString()]), `![${f.name}](https://uploads/${f.name})`),
			applySuggestion: async () => {},
		});
		vs.window.visibleTextEditors = [{ document: opened }];
		boxes.start(fakeContext());
		await settle();
		const drawn = fake3.commentControllers[0];
		const thread = () => drawn.threads.find((t) => !t.disposed);
		check("the thread's title names who's in it, each once, in the order they first wrote", thread().label, "sam and me");
		check("a comment edited since it was written says so beside its time, and one never edited doesn't", [thread().comments[2].label, thread().comments[0].label], ["edited", undefined]);

		// @-mentions while typing in a comment box
		{
			const { selector, provider, triggers } = fake3.completionProviders[0];
			const box = vs.Uri.from({ scheme: "comment", path: "/commentinput-1.md" });
			const at = async (text) => provider.provideCompletionItems(textDocument(box, text), new vs.Position(0, text.length));
			const items = await at("Thanks @s");
			await at("and @");
			check(
				"typing @ in a comment box offers the people in the pull request's threads first, then everyone who can be assigned, GitHub asked once",
				[selector, triggers, items.map((i) => [i.label.label, i.label.description, i.insertText]), [items[0].range.start.character, items[0].range.end.character], asked.filter((a) => a[0] === "people").length],
				[
					{ scheme: "comment" },
					["@"],
					[
						["sam", "Sam Park", "sam"],
						["me", undefined, "me"],
						["kim", "Kim Lee", "kim"],
					],
					[8, 9],
					1,
				],
			);
			check("and nothing away from an @, or inside an email address", [(await at("Thanks")).length, (await at("mail sam@ex")).length], [0, 0]);
		}

		const first = thread().comments[0];
		const thumbs = first.reactions.find((r) => r.label === "👍");
		check(
			"a comment offers every one of GitHub's reactions, with how many and whether you gave it",
			[first.reactions.map((r) => r.label), thumbs.count, thumbs.authorHasReacted, thumbs.iconPath.scheme === "data"],
			[["👍", "👎", "😄", "🎉", "😕", "❤️", "🚀", "👀"], 2, true, true],
		);
		await drawn.reactionHandler(first, thumbs);
		await drawn.reactionHandler(
			first,
			first.reactions.find((r) => r.label === "🚀"),
		);
		check("picking one you gave takes it away, and one you didn't adds it", asked.slice(-2), [
			["react", "C1", "THUMBS_UP", false],
			["react", "C1", "ROCKET", true],
		]);

		const hidden = () => thread().comments[1];
		check(
			"a comment hidden on GitHub folds to one line saying why, with Unhide, no reactions, and offers Show",
			[hidden().body.value, hidden().body.isTrusted, hidden().label, hidden().reactions, /(^| )folded/.test(hidden().contextValue)],
			["*This comment was marked as off topic.* · [Unhide](command:reviewComments.text.unminimize?%5B%22C2%22%5D)", { enabledCommands: ["reviewComments.text.unminimize"] }, "Hidden", [], true],
		);
		check(
			"a comment you can hide offers Hide, and a hidden one Unhide",
			[/canMinimize/.test(thread().comments[2].contextValue), /canUnminimize/.test(thread().comments[2].contextValue), /canUnminimize/.test(hidden().contextValue)],
			[true, false, true],
		);
		fake3.answers.push((items) => items.find((i) => i.label === "Off topic"));
		await fake3.run("reviewComments.text.minimize", thread().comments[2]);
		check(
			"Hide asks why, offering GitHub's reasons, and hides it on GitHub with the one picked",
			[fake3.messages.filter((m) => m.level === "quickPick").at(-1).items.map((i) => i.label), asked.at(-1)],
			[["Spam", "Abuse", "Off topic", "Outdated", "Duplicate", "Resolved"], ["minimize", "C3", "OFF_TOPIC"]],
		);
		const beforeHide = asked.length;
		fake3.answers.push(undefined);
		await fake3.run("reviewComments.text.minimize", thread().comments[2]);
		check("closing the reasons hides nothing", asked.length, beforeHide);
		await fake3.run("reviewComments.text.unminimize", "C2");
		check("the note's Unhide shows it again on GitHub", asked.at(-1), ["unminimize", "C2"]);
		const menu = require("../package.json").contributes.menus["comments/comment/title"];
		check(
			"Hide and Unhide sit in a comment's ... menu, each only where it applies",
			["reviewComments.text.minimize", "reviewComments.text.unminimize"].map((id) => menu.find((m) => m.command === id).when),
			["commentController == reviewComments.text && comment =~ /canMinimize/", "commentController == reviewComments.text && comment =~ /canUnminimize/"],
		);
		const titles = Object.fromEntries(require("../package.json").contributes.commands.map((c) => [c.command, c.title]));
		check(
			"a hidden comment's actions read as the rendered page's: Show to me, and Unhide",
			[titles["reviewComments.text.showHidden"], titles["reviewComments.text.unminimize"]],
			["Show to me", "Unhide"],
		);
		check(
			"a code file's comment buttons read as the rendered page's: Add Comment, and Unresolve",
			[titles["reviewComments.text.addSingleComment"], titles["reviewComments.text.reopen"]],
			["Add Comment", "Unresolve"],
		);
		await fake3.run("reviewComments.text.showHidden", hidden());
		check("Show puts its text in place of the note, and offers to fold it again", [hidden().body.value, /unfolded/.test(hidden().contextValue)], ["Buy now", true]);
		await fake3.run("reviewComments.text.hideHidden", hidden());
		check("and folding it brings the note back", hidden().body.value.startsWith("*This comment was marked as off topic.*"), true);

		const fs = require("fs");
		const os = require("os");
		const path = require("path");
		const folder = fs.mkdtempSync(path.join(os.tmpdir(), "text-comments-"));
		const picture = path.join(folder, "shot.png");
		fs.writeFileSync(picture, "picture bytes");
		fake3.answers.push([vs.Uri.file(picture)]);
		await fake3.run("reviewComments.text.attach", { thread: thread(), text: "Look " });
		check(
			"Attach File uploads the file picked, as an image, and replies with the box's text and its link",
			asked.slice(-2),
			[
				["upload", "shot.png", "image/png", "picture bytes"],
				["reply", "T1", "Look\n\n![shot.png](https://uploads/shot.png)"],
			],
		);
		const box = drawn.createCommentThread(file, new vs.Range(2, 0, 2, 0), []);
		fake3.answers.push([vs.Uri.file(picture)]);
		await fake3.run("reviewComments.text.attach", { thread: box, text: "" });
		check("on a new box it posts a new comment of the link alone", posted.at(-1).body, "![shot.png](https://uploads/shot.png)");
		const before = asked.length;
		fake3.answers.push(undefined);
		await fake3.run("reviewComments.text.attach", { thread: thread(), text: "Never mind" });
		check("closing the file picker sends nothing", asked.length, before);
		fs.rmSync(folder, { recursive: true, force: true });

		// A picture pasted or dropped into a box, uploaded as Attach File does
		{
			const paste = fake3.pasteProviders[0];
			const drop = fake3.dropProviders[0];
			const box = textDocument(vs.Uri.from({ scheme: "comment", authority: "reviewcomments.text", path: "/justinkek.review-comments-kek/commentinput-2.md" }), "Look ");
			const theirs = textDocument(vs.Uri.from({ scheme: "comment", authority: "github-browse", path: "/other/commentinput-3.md" }), "");
			const clipboard = (...files) => files.map(([mime, name, text]) => [mime, { asFile: () => ({ name, data: async () => new TextEncoder().encode(text) }) }]);
			const token = { isCancellationRequested: false };
			const pasted = await paste.provider.provideDocumentPasteEdits(box, [new vs.Range(0, 5, 0, 5)], clipboard(["image/png", "image.png", "screenshot bytes"]), {}, token);
			check(
				"pasting a picture into a box uploads it and puts in its GitHub link, of the kind VS Code's own Markdown paste gives way to",
				[paste.selector, paste.metadata.providedPasteEditKinds.map((k) => k.value), paste.metadata.pasteMimeTypes, asked.at(-1), pasted.map((e) => [e.insertText, e.kind.value])],
				[{ scheme: "comment" }, ["markdown.link.image.attachment"], ["files", "image/*"], ["upload", "image.png", "image/png", "screenshot bytes"], [["![image.png](https://uploads/image.png)", "markdown.link.image.attachment"]]],
			);
			const dropped = await drop.provider.provideDocumentDropEdits(box, new vs.Position(0, 5), clipboard(["files", "notes.pdf", "pdf bytes"]), token);
			check("dropping a file uploads it too, its type from its name", [asked.at(-1), dropped.insertText], [["upload", "notes.pdf", "application/pdf", "pdf bytes"], "![notes.pdf](https://uploads/notes.pdf)"]);
			const beforeOthers = asked.length;
			check(
				"a paste of text alone, or into another extension's box, is left to VS Code",
				[await paste.provider.provideDocumentPasteEdits(box, [], [["text/plain", { asFile: () => undefined }]], {}, token), await paste.provider.provideDocumentPasteEdits(theirs, [], clipboard(["image/png", "image.png", "x"]), {}, token), asked.length - beforeOthers],
				[undefined, undefined, 0],
			);
			const errors = [];
			const showError = vs.window.showErrorMessage;
			vs.window.showErrorMessage = async (message) => errors.push(message);
			const upload = boxes.deps.upload;
			boxes.deps.upload = async () => {
				throw new Error("offline");
			};
			const failed = await paste.provider.provideDocumentPasteEdits(box, [], clipboard(["image/png", "image.png", "x"]), {}, token);
			boxes.deps.upload = upload;
			vs.window.showErrorMessage = showError;
			check("an upload that fails says so and puts nothing in, so no broken link is left", [errors, failed.map((e) => e.insertText)], [["Couldn't upload image.png: offline"], [""]]);
		}
		check(
			"Attach File sits in every comment box, after the box's own buttons",
			require("../package.json").contributes.menus["comments/commentThread/context"].find((m) => m.command === "reviewComments.text.attach"),
			{ command: "reviewComments.text.attach", group: "inline@5", when: "commentController == reviewComments.text" },
		);

		await fake3.run("reviewComments.text.quoteReply", thread().comments[0]);
		const quoted = thread().comments.at(-1);
		check(
			"Quote reply adds a reply of yours being written, marked Draft, starting with the comment quoted",
			[quoted.draft, quoted.mode === vs.CommentMode.Editing, quoted.author.name, quoted.label, quoted.body, quoted.contextValue],
			[true, true, "me", "Draft", "> Rename this?\n\n", "draft"],
		);
		quoted.body = "> Rename this?\n\nYes, to count";
		await fake3.run("reviewComments.text.saveEdit", quoted);
		check(
			"and Save sends it as a reply, then takes the draft away",
			[asked.at(-1), thread().comments.includes(quoted)],
			[["reply", "T1", "> Rename this?\n\nYes, to count"], false],
		);
		const quoteMenu = require("../package.json").contributes.menus["comments/comment/title"].find((m) => m.command === "reviewComments.text.quoteReply");
		check(
			"Quote reply sits in a comment's ... menu, but not on a reply still being written",
			[quoteMenu && !quoteMenu.group.startsWith("inline"), ...["", "canEdit canDelete", "draft", "draft previewing", "previewing"].map((v) => new RegExp(quoteMenu.when.match(/=~ \/(.*)\/$/)[1]).test(v))],
			[true, true, true, false, false, false],
		);

		const shownIds = () => drawn.threads.filter((t) => !t.disposed && t.comments.some((c) => c.prComment)).map((t) => t.comments[0].prComment.id);
		filter = { resolved: true, unresolved: false };
		boxes.redrawAll();
		const resolvedOnly = shownIds();
		filter = { resolved: false, unresolved: true };
		boxes.redrawAll();
		const filterWhen = (command) =>
			require("../package.json")
				.contributes.menus["editor/title"].filter((m) => m.command === command)
				.map((m) => m.when);
		check(
			"Filter Comments hides a code file's unresolved threads when only resolved ones are asked for, and brings them back, with its button in a pull request diff's title bar, grey with every comment shown and blue while filtered",
			[resolvedOnly, shownIds(), filterWhen("reviewComments.filterComments").includes("(isInDiffEditor || pullRequests.inFileView) && reviewComments.textPrFile && !reviewComments.commentsFiltered"), filterWhen("reviewComments.filterCommentsFiltered").includes("(isInDiffEditor || pullRequests.inFileView) && reviewComments.textPrFile && reviewComments.commentsFiltered")],
			[[], ["C1"], true, true],
		);
		const onCodeFile = require("../package.json").contributes.menus["editor/title"].filter((m) => /^(isInDiffEditor|\(isInDiffEditor \|\| pullRequests\.inFileView\)) && (reviewComments\.textPrFile|pullRequests\.inPullRequestDiff)/.test(m.when) && m.command !== "markdownDiff.show" && m.group.startsWith("navigation"));
		const order = (m) => Number(m.group.split("@")[1] || 0);
		check(
			"Filter Comments comes first in a code file's title bar, as on the rendered page",
			onCodeFile.sort((a, b) => order(a) - order(b))[0].command,
			"reviewComments.filterComments",
		);
		at.threads[0].isResolved = true;
		at.threads[0].comments.nodes.push(comment("C9", "me", "Still needed?", { state: "PENDING" }));
		boxes.redrawAll();
		check("a resolved thread holding a reply in your pending review stays shown while resolved ones are hidden, so a comment opened from a search lands on it", shownIds(), ["C1"]);
		at.threads[0].comments.nodes.pop();
		at.threads[0].isResolved = false;
		boxes.redrawAll();
		const openLabel = thread().label;
		at.threads[0].isResolved = true;
		filter = { resolved: true, unresolved: true };
		boxes.redrawAll();
		check(
			"a resolved thread's title reads as the rendered page's folded one: Resolved, who started it and the first line they wrote, and an open one's stays as it was",
			[openLabel, thread().label],
			["sam and me", "Resolved · sam - Rename this?"],
		);
	}
	check.done();
})();
