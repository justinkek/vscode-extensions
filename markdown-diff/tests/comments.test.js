// Checks which pull request a diff shows and where its comments sit
const { suggestionHtml, wordMarks, suggestionParts, lineBreaks } = require("../../shared/suggestion");
const { threadHtml } = require("../../shared/review/thread-html");
const { pullRequestOf, threadsOf, placeThreads, commentList, summaryOf, byTreeOrder, unresolvedInOrder } = require("../../shared/review/comments");

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	ok ? pass++ : fail++;
	console.log(
		`  ${ok ? "OK" : "KO"}  ${name}${ok ? "" : ` - got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`}`,
	);
}

const uri = (scheme, query) => ({ scheme, query: JSON.stringify(query) });
check(
	"a pull request not checked out names its number and file",
	pullRequestOf(uri("pr", { prNumber: 29, fileName: "docs/a.md", isBase: true }), uri("pr", { prNumber: 29 })),
	{ number: 29, path: "docs/a.md" },
);
check(
	"one checked out names its file and folder; the branch gives the number",
	pullRequestOf(uri("review", { path: "docs/a.md", rootPath: "/repo" }), { scheme: "file", query: "" }),
	{ path: "docs/a.md", root: "/repo" },
);
check(
	"a renamed file checked out goes by its new name, the file on disk",
	pullRequestOf(uri("review", { path: "docs/old.md", rootPath: "/repo" }), { scheme: "file", path: "/repo/docs/new.md", query: "" }),
	{ path: "docs/new.md", root: "/repo" },
);
check(
	"and one not checked out by the new side's name",
	pullRequestOf(uri("pr", { prNumber: 29, fileName: "docs/old.md", isBase: true }), uri("pr", { prNumber: 29, fileName: "docs/new.md" })),
	{ number: 29, path: "docs/new.md" },
);
check(
	"a plain git diff has no pull request",
	pullRequestOf({ scheme: "git", query: "{}" }, { scheme: "file", query: "" }),
	undefined,
);

const node = (id, line, side, comments, extra = {}) => ({
	id,
	path: "a.md",
	line,
	originalLine: line || 3,
	diffSide: side,
	isResolved: false,
	isOutdated: !line,
	comments: { nodes: comments },
	...extra,
});
const comment = (id, body, extra = {}) => ({
	id,
	body,
	createdAt: "t",
	author: { login: "robin" },
	viewerCanUpdate: false,
	viewerCanDelete: false,
	state: "SUBMITTED",
	...extra,
});
const threads = threadsOf(
	[
		node("T1", 7, "RIGHT", [
			comment("C1", "Is this true?"),
			comment("C2", "Yes", { viewerCanUpdate: true, state: "PENDING" }),
		]),
		node("T3", null, "LEFT", [comment("C3", "Old")], { isResolved: true }),
		{ ...node("T4", 1, "RIGHT", [comment("C4", "Other file")]), path: "b.md" },
	],
	"a.md",
);
check(
	"the file's threads in line order, resolved and outdated ones marked",
	threads.map((t) => [t.id, t.side, t.end, t.resolved, t.outdated, t.comments.map((c) => c.body)]),
	[
		["T3", "left", 3, true, true, ["Old"]],
		["T1", "right", 7, false, false, ["Is this true?", "Yes"]],
	],
);
check(
	"each comment says whether you can edit it and whether it's pending",
	threads[1].comments.map((c) => [c.canEdit, c.pending]),
	[
		[false, false],
		[true, true],
	],
);
const rows = [
	{ before: { start: 1, end: 1 }, after: { start: 1, end: 1 } },
	{ before: { start: 3, end: 4 } },
	{ after: { start: 6, end: 8 } },
];
check(
	"each thread sits under the block holding its line, on its side",
	[...placeThreads(threads, rows)].map(([row, list]) => [row, list.map((t) => t.id)]),
	[
		[1, ["T3"]],
		[2, ["T1"]],
	],
);
{
	const onFile = { ...node("T5", null, "RIGHT", [comment("C5", "About the whole file")]), originalLine: null, isOutdated: false, subjectType: "FILE" };
	const withFile = threadsOf([onFile, node("T1", 7, "RIGHT", [comment("C1", "Is this true?")])], "a.md");
	check(
		"a comment on the whole file comes first, on no line, and sits above every block",
		[withFile.map((t) => [t.id, t.file || false, t.end]), [...placeThreads(withFile, rows)].map(([row, list]) => [row, list.map((t) => t.id)])],
		[
			[
				["T5", true, 0],
				["T1", false, 7],
			],
			[
				["file", ["T5"]],
				[2, ["T1"]],
			],
		],
	);
	check(
		"the Review Comments list has it at line 0, marked as on the file",
		commentList([onFile])[0].threads.map((t) => [t.line, t.file]),
		[[0, true]],
	);
	check(
		"a row of the Review Comments list carries its first comment's link",
		commentList([{ ...onFile, comments: { nodes: [{ ...onFile.comments.nodes[0], url: "https://github.com/o/r/pull/7#discussion_r1" }] } }])[0].threads[0].url,
		"https://github.com/o/r/pull/7#discussion_r1",
	);
}

check(
	"a file opened from an outdated comment names the old commit it shows",
	pullRequestOf(...Array(2).fill(uri("review", { path: "a.md", rootPath: "/repo", commit: "e6638b36abc", isOutdated: true }))),
	{ path: "a.md", root: "/repo", outdated: "e6638b36abc" },
);
{
	const on = (sha) => ({ originalCommit: { oid: sha } });
	const old = threadsOf(
		[
			node("T5", null, "RIGHT", [comment("C5", "Left on the old commit", on("e6638b36abc1"))], { originalLine: 92 }),
			node("T6", 40, "RIGHT", [comment("C6", "Left on a later commit", on("ffff0000"))], { originalLine: 38 }),
			node("T7", 50, "RIGHT", [comment("C7", "Moved since", on("e6638b36abc1"))], { originalLine: 12 }),
		],
		"a.md",
		"e6638b36",
	);
	check(
		"at an old commit, only the threads left on it, at the lines they were left on",
		old.map((t) => [t.id, t.end]),
		[
			["T7", 12],
			["T5", 92],
		],
	);
}

check(
	"a suggestion block is cut from the words around it, its lines kept, none for one that deletes",
	[
		suggestionParts("Try:\r\n```suggestion\r\na\r\nb\r\n```\r\nok"),
		suggestionParts("```suggestion\n```"),
		suggestionParts("```suggestion\n\n```"),
		suggestionParts("```js\nx\n```"),
	],
	[
		[{ text: "Try:\n" }, { suggestion: ["a", "b"] }, { text: "\nok" }],
		[{ suggestion: [] }],
		[{ suggestion: [""] }],
		[{ text: "```js\nx\n```" }],
	],
);
check(
	"a comment keeps each single line break, as GitHub shows it, and leaves code blocks, blank lines and breaks already marked alone",
	[
		lineBreaks("Apples -> basket 1\nPears -> basket 2"),
		lineBreaks("one\r\ntwo"),
		lineBreaks("para\n\nnext"),
		lineBreaks("```js\na\nb\n```\nafter\nend"),
		lineBreaks("~~~\na\n```\nb\n~~~\nx\ny"),
		lineBreaks("kept  \nback\\\nend"),
		lineBreaks("- a\n- b"),
	],
	[
		"Apples -> basket 1  \nPears -> basket 2",
		"one  \ntwo",
		"para\n\nnext",
		"```js\na\nb\n```\nafter  \nend",
		"~~~\na\n```\nb\n~~~\nx  \ny",
		"kept  \nback\\\nend",
		"- a  \n- b",
	],
);
check("a comment's summary names each suggestion", summaryOf("Try:\n```suggestion\na\n```\nok"), "Try: Suggested change ok");

check(
	"paths sort as the Files tree lists them: a folder's folders before its files, then by name",
	["README.md", "src/cart/total.js", "src/app.js", "docs/old.md", "src/cart/tax.js"].sort(byTreeOrder),
	["docs/old.md", "src/cart/tax.js", "src/cart/total.js", "src/app.js", "README.md"],
);
{
	const at = (id, file, line, resolved = false) => ({ id, path: file, line, isResolved: resolved, comments: { nodes: [{ author: { login: "a" }, body: "b" }] } });
	check(
		"the unresolved threads come file by file in that order, then by line, resolved ones left out",
		unresolvedInOrder([at("T1", "README.md", 3), at("T2", "src/a/x.js", 9), at("T3", "src/a/x.js", 2), at("T4", "src/b.js", 1), at("T5", "src/b.js", 5, true)]).map((t) => [
			t.id,
			t.path,
			t.line,
		]),
		[
			["T3", "src/a/x.js", 2],
			["T2", "src/a/x.js", 9],
			["T4", "src/b.js", 1],
			["T1", "README.md", 3],
		],
	);
}

// A suggested change marks the words that changed inside each pair of lines
check(
	"a one-word change marks that word on each side, the rest of the line left as it is",
	wordMarks("each run starts from known data", "each run starts from minimal data"),
	{ before: 'each run starts from <span class="word">known</span> data', after: 'each run starts from <span class="word">minimal</span> data' },
);
check(
	"two changed words with a space between them are one mark",
	wordMarks("the quick brown fox", "the slow red fox").after,
	'the <span class="word">slow red</span> fox',
);
check(
	"a line that kept less than a third of its words is left without word marks",
	wordMarks("one two three four", "five six seven four"),
	{ before: "one two three four", after: "five six seven four" },
);
check("an unchanged pair has no marks", wordMarks("same line", "same line").after, "same line");
check(
	"text around the marks is escaped",
	wordMarks("a <b> & old", "a <b> & new"),
	{ before: 'a &lt;b&gt; &amp; <span class="word">old</span>', after: 'a &lt;b&gt; &amp; <span class="word">new</span>' },
);
{
	const html = suggestionHtml(["keep this old", "only removed"], 4, ["keep this new"]);
	check(
		"the box pairs lines by position, and a removed line with no partner has no word marks",
		[html.includes('<td class="n">4</td><td class="sign">-</td><td>keep this <span class="word">old</span>'), html.includes('<td class="n">5</td><td class="sign">-</td><td>only removed</td>'), html.includes('<td class="n">4</td><td class="sign">+</td><td>keep this <span class="word">new</span>')],
		[true, true, true],
	);
}
{
	const html = suggestionHtml(["a line"], 1, ["a line", "added after"]);
	check("an added line with no partner shows whole", html.includes('<td class="sign">+</td><td>added after</td>'), true);
}

const reactable = (pending) =>
	threadHtml({ id: "T1", comments: [{ id: "C1", author: "amy", body: "b", pending, reactions: [{ content: "THUMBS_UP", count: 1, mine: false }] }] }, ["<p>b</p>"]).includes('class="icon react"');
check("a comment in your pending review offers no reactions, as a code file's comment box doesn't; a submitted one does", [reactable(true), reactable(false)], [false, true]);

{
	// A comment edited since it was written says so beside its time, as on
	// GitHub; GitHub is asked when each was last edited
	const [t] = threadsOf(
		[{ id: "T1", path: "a.md", line: 1, diffSide: "RIGHT", comments: { nodes: [{ id: "C1", body: "b", createdAt: "2026-11-01T10:00:00Z", lastEditedAt: "2026-11-02T10:00:00Z", author: { login: "amy" } }, { id: "C2", body: "c", createdAt: "2026-11-01T11:00:00Z", lastEditedAt: null, author: { login: "kim" } }] } }],
		"a.md",
	);
	const html = threadHtml(t, ["<p>b</p>", "<p>c</p>"]);
	const second = html.slice(html.indexOf('data-id="C2"'));
	check(
		"an edited comment shows \"edited\", with when, after its time; one never edited doesn't",
		[t.comments.map((c) => [c.edited, c.editedAt]), html.includes(`<span class="edited" title="Edited ${require("../../shared/ago").at("2026-11-02T10:00:00Z")}">edited</span>`), second.includes('class="edited"'), require("../../shared/review/review").QUERIES.THREADS.includes("lastEditedAt")],
		[[[true, "2026-11-02T10:00:00Z"], [false, undefined]], true, false, true],
	);
}

{
	// A reply box's buttons are a code file's, with the same labels in the
	// same order: VS Code draws its menu's buttons highest group first, so
	// the main one is last. With no review pending; the page hides Start
	// Review, and Reply reads Add Review Comment, while one is. A code
	// file's Preview button is the page's Preview tab.
	const pkg = require("../../test-support/fake-vscode").manifest(require("path").join(__dirname, ".."));
	const titles = Object.fromEntries(pkg.contributes.commands.map((c) => [c.command, c.title]));
	const on = (key, when) => new RegExp("(^|&& )" + key.replace(".", "\\.") + "( |$)").test(when);
	const group = (m) => Number(m.group.split("@")[1]);
	const native = pkg.contributes.menus["comments/commentThread/context"]
		.filter((m) => m.command !== "reviewComments.text.previewReply")
		.filter((m) => !on("commentThreadIsEmpty", m.when) && !on("reviewComments.reviewing", m.when))
		.sort((x, y) => group(y) - group(x))
		.map((m) => titles[m.command]);
	const html = threadHtml({ id: "T1", side: "right", start: 2, end: 2, comments: [{ id: "C1", author: "amy", body: "b", reactions: [] }] }, ["<p>b</p>"]);
	const row = html.slice(html.indexOf('<div class="reply-buttons">'), html.indexOf("</div>", html.indexOf('<div class="reply-buttons">')));
	const labels = [...row.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<span class="in-review">.*?<\/span>/, "").replace(/<[^>]+>/g, ""));
	check("a reply box offers a code file's buttons, labelled and ordered as there", labels, native);
	const resolved = threadHtml({ id: "T2", side: "right", start: 2, resolved: true, comments: [{ id: "C1", author: "amy", body: "b", reactions: [] }] }, ["<p>b</p>"]);
	check("a resolved thread's reply box offers no Resolve, as a code file's doesn't", [/class="quiet resolve"/.test(resolved), /reply-resolve/.test(resolved)], [false, false]);
	{
		const withPending = threadHtml({ id: "T3", side: "right", start: 2, resolved: true, comments: [{ id: "C1", author: "amy", body: "b", reactions: [] }, { id: "C2", author: "me", body: "c", pending: true, reactions: [] }] }, ["<p>b</p>", "<p>c</p>"]);
		const css = require("fs").readFileSync(require("path").join(__dirname, "../page.js"), "utf8");
		const hideRule = (css.match(/body\.hide-resolved[^{]*\{[^}]*\}/) || [""])[0];
		check(
			"a resolved thread holding a reply in your pending review is marked, and Filter Comments' hiding of resolved threads leaves it shown, so a comment opened from a search lands on it",
			[/class="thread resolved has-pending"/.test(withPending), hideRule.includes(".thread.resolved:not(.has-pending)")],
			[true, true],
		);
	}
	// The title bar's icons, as a code file's thread has them, Collapse last
	const tools = html.slice(html.indexOf('<span class="tools">'), html.indexOf("</span></div>", html.indexOf('<span class="tools">')));
	check(
		"a thread's title offers Finish Review, Go to Review, Discard Review, Resolve, Refresh, Collapse All and Collapse, as a code file's does",
		[...tools.matchAll(/title="([^"]*)"/g)].map((m) => m[1]),
		["Finish Review…", "Go to Review", "Discard Review…", "Resolve Conversation", "Refresh", "Collapse All Comments", "Collapse"],
	);
	check("a resolved thread's title offers Unresolve in place of Resolve", /title="Unresolve"/.test(resolved) && !/title="Resolve Conversation"/.test(resolved), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
