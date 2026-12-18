// Checks Hide and Unhide on a review thread's comments: what GitHub says of
// a hidden comment, the menu that offers them, how a hidden one is drawn,
// and the calls that hide and show one, against a stand-in for gh
const { threadsOf } = require("../../shared/review/comments");
const { threadHtml } = require("../../shared/review/thread-html");
const review = require("../../shared/review/review");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();

const comment = (id, extra) => ({ id, body: "b", bodyHTML: "<p>b</p>", createdAt: new Date().toISOString(), author: { login: "amy" }, viewerCanUpdate: false, viewerCanDelete: false, reactionGroups: [], ...extra });
const [thread] = threadsOf(
	[
		{
			id: "T1",
			path: "a.md",
			line: 3,
			diffSide: "RIGHT",
			comments: { nodes: [comment("C1", { isMinimized: true, minimizedReason: "OFF_TOPIC", viewerCanMinimize: true }), comment("C2", { isMinimized: false, viewerCanMinimize: true }), comment("C3", { url: "https://github.com/owner/repo/pull/1#discussion_r3" })] },
		},
	],
	"a.md",
);
check(
	"a hidden comment keeps why, in words, and whether you can hide or show it",
	thread.comments.map((c) => [c.canMinimize, c.minimized]),
	[
		[true, "off topic"],
		[true, undefined],
		[false, undefined],
	],
);

const html = threadHtml(thread, ["<p>first</p>", "<p>second</p>", "<p>third</p>"]);
const part = (id) => html.slice(html.indexOf(`data-id="${id}"`), html.indexOf('<div class="reactions">', html.indexOf(`data-id="${id}"`)));
check("a hidden comment's menu offers Unhide, a shown one's Hide, and one you can't hide neither", [/class="unhide"/.test(part("C1")), /class="hide"/.test(part("C2")), /class="(un)?hide"/.test(part("C3"))], [true, true, false]);
check("Unhide is worded as GitHub's", /<button class="unhide">Unhide<\/button>/.test(part("C1")), true);
check("every comment offers Copy link to its GitHub address, even one you can't change", /class="copy-link" data-url="https:\/\/github.com\/owner\/repo\/pull\/1#discussion_r3"[^>]*title="Copy a link/.test(part("C3")), true);
const [quoted] = threadsOf([{ id: "T2", path: "a.md", line: 3, diffSide: "RIGHT", isResolved: true, comments: { nodes: [comment("C9", { body: "> on a schedule\n\nThis **surprised** me, see [the notes](https://example.com)." })] } }], "a.md");
check("a resolved thread's line shows the first comment's words without its Markdown", threadHtml(quoted, ["<p>x</p>"]).match(/Resolved: [^<]*/)[0], "Resolved: amy - on a schedule This surprised me, see the notes.");
check("a hidden comment shows only why until opened, in GitHub's words", /<details class="minimized"><summary>This comment was marked as off topic\. <span class="link">Show comment<\/span><\/summary><div class="body"><p>first<\/p><\/div>/.test(part("C1")), true);
{
	const [liked] = threadsOf(
		[{ id: "T4", path: "a.md", line: 3, diffSide: "RIGHT", comments: { nodes: [comment("C7", { isMinimized: true, minimizedReason: "OUTDATED", reactionGroups: [{ content: "HEART", viewerHasReacted: false, reactors: { totalCount: 2 } }] })] } }],
		"a.md",
	);
	const drawn = threadHtml(liked, ["<p>old</p>"]);
	const folded = drawn.slice(drawn.indexOf("<details"), drawn.indexOf("</details>"));
	check(
		"a hidden comment's reactions fold away with its text, as a code file's box shows none, and come back when it's opened",
		[folded.includes('<div class="reactions">'), folded.includes('data-content="HEART"'), drawn.slice(drawn.indexOf("</details>")).includes("reaction")],
		[true, true, false],
	);
}
check("a shown comment's text is drawn as before", /<div class="body"><p>second<\/p><\/div>/.test(part("C2")) && !/minimized/.test(part("C2")), true);

// The thread drawn as VS Code draws its own comment boxes on a code file:
// the header names who's in it, the buttons are VS Code's icons, and Edit
// and Copy link sit beside the comment's name while Delete and Hide wait in
// its "..." menu
{
	const glyphs = { icon: (name) => `<span class="codicon">${name}</span>` };
	const [mine] = threadsOf(
		[
			{
				id: "T3",
				path: "a.md",
				line: 3,
				diffSide: "RIGHT",
				comments: {
					nodes: [
						comment("D1", { author: { login: "sam" } }),
						comment("D2", { viewerCanUpdate: true, viewerCanDelete: true, viewerCanMinimize: true, url: "https://github.com/owner/repo/pull/1#discussion_r9" }),
						comment("D3", { author: { login: "sam" } }),
						comment("D4", { author: { login: "kim" } }),
					],
				},
			},
		],
		"a.md",
	);
	const bodies = ["<p>1</p>", "<p>2</p>", "<p>3</p>", "<p>4</p>"];
	const drawn = threadHtml(mine, bodies, Date.now(), {}, glyphs);
	const start = drawn.indexOf('data-id="D2"');
	const own = drawn.slice(start, drawn.indexOf('<div class="body">', start));
	const menu = own.slice(own.indexOf('<span class="menu"'));
	const named = drawn.slice(drawn.indexOf('<span class="participants">') + '<span class="participants">'.length, drawn.indexOf("</span>", drawn.indexOf('<span class="participants">')));
	check("the thread's header names who's in it, each once, in the order they first wrote, as a code file's comments do", named, "sam, amy and kim");
	check(
		"its buttons are VS Code's icons: Refresh, Collapse, More actions and Add reaction",
		["refresh", "chevron-up", "ellipsis", "reactions"].map((name) => drawn.includes(`<span class="codicon">${name}</span>`)),
		[true, true, true, true],
	);
	check(
		"every action is in the comment's ... menu, in GitHub's order: Copy link, Copy Markdown, Quote reply, Reference in new issue, then Open on GitHub; below a line, Edit, Hide, Delete",
		[...menu.matchAll(/<(?:button class="([\w-]+)"|(hr))/g)].map((m) => m[1] || m[2]),
		["copy-link", "copy-markdown", "quote-reply", "reference-issue", "open-link", "hr", "edit", "hide", "delete"],
	);
	check("Open on GitHub opens the comment's own address", /<button class="open-link" data-url="([^"]+)"/.exec(menu)?.[1], /<button class="copy-link" data-url="([^"]+)"/.exec(menu)?.[1]);
	check("no action sits beside the comment's name but the ... menu", own.slice(0, own.indexOf('<span class="menu"')).match(/<button class="[^"]*"/g), ['<button class="icon more"']);
	const plain = threadHtml(mine, bodies);
	check("without VS Code's icon font each button shows its text", ["↻", "⌃", "⋯", "☺"].map((text) => plain.includes(text)), [true, true, true, true]);
}

(async () => {
	const calls = [];
	const run = async (args) => (calls.push(args), "{}");
	await review.minimize(run, "C2", "SPAM");
	const query = (args) => args.find((a) => a.startsWith("query=")).replace(/\s+/g, " ");
	check("Hide asks GitHub to minimize the comment with the reason picked", [/minimizeComment\(input: \{ subjectId: \$id, classifier: \$reason \}\)/.test(query(calls[0])), calls[0].filter((a) => /^(id|reason)=/.test(a))], [true, ["id=C2", "reason=SPAM"]]);
	await review.unminimize(run, "C1");
	check("Unhide asks GitHub to show it again", [/unminimizeComment\(input: \{ subjectId: \$id \}\)/.test(query(calls[1])), calls[1].filter((a) => /^id=/.test(a))], [true, ["id=C1"]]);
	check.done();
})();
