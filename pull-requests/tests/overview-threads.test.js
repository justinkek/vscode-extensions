// Checks that the overview draws a review comment's conversation as GitHub's
// Conversation tab does, with the file's lines above it, its replies under
// it and a box to reply with Resolve Conversation and Reply and Resolve;
// that each comment's
// actions sit in a ... menu in GitHub's order; that every box you write in
// has Write and Preview and Attach File…; and that replying and resolving
// ask GitHub what they should. Against a stand-in for VS Code.
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewOf, githubSource } = require("../source-github");
const { timelineHtml, overviewBody, commentedLines, previewHtml, Overviews } = require("../overview");

const at = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString();
const user = (login) => ({ login, avatarUrl: `https://avatars/${login}` });
const HUNK = "@@ -10,4 +10,5 @@ function total(cart) {\n   let sum = 0;\n-  for (const item of cart) sum += item.price;\n+  for (const item of cart) {\n+    sum += item.price * item.count;\n+  }";
const comment = (id, body, extra = {}) => ({ id, url: `https://github.com/owner/repo/pull/7#discussion_${id}`, path: "src/total.js", body, bodyHTML: `<p>${body}</p>`, createdAt: at(60), author: user("lee"), ...extra });
const review = (id, comments, extra = {}) => ({
	__typename: "PullRequestReview",
	id,
	url: "u",
	state: "COMMENTED",
	body: "",
	bodyHTML: "",
	submittedAt: comments[0].createdAt,
	createdAt: comments[0].createdAt,
	author: comments[0].author,
	reactionGroups: [],
	comments: { totalCount: comments.length, nodes: comments },
	...extra,
});
const node = {
	id: "PR7",
	number: 7,
	title: "Cart",
	url: "https://github.com/owner/repo/pull/7",
	state: "OPEN",
	author: user("ana"),
	timelineItems: {
		pageInfo: { hasNextPage: false },
		nodes: [
			review("R1", [comment("C1", "Count the items too", { diffHunk: HUNK })]),
			review("R2", [comment("C2", "Done in the next push", { author: user("ana"), createdAt: at(30) })]),
			review("R3", [comment("C3", "Old wording", { path: "src/tax.js", diffHunk: "@@ -1,2 +1,2 @@\n-a\n+b" })]),
		],
	},
	reviewThreads: {
		nodes: [
			{ id: "T1", isResolved: false, isOutdated: false, viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true, line: 13, startLine: 12, diffSide: "RIGHT", resolvedBy: null, comments: { nodes: [{ id: "C1" }, { id: "C2" }] } },
			{ id: "T2", isResolved: true, isOutdated: false, viewerCanResolve: false, viewerCanUnresolve: true, viewerCanReply: true, line: 1, startLine: null, diffSide: "RIGHT", resolvedBy: { login: "ana" }, comments: { nodes: [{ id: "C3" }] } },
		],
	},
};
const overview = overviewOf(node);
const html = timelineHtml(overview, Date.now());
const thread = (id) => {
	const start = html.indexOf(`<div class="thread" data-thread="${id}"`);
	const next = html.indexOf("data-thread=", start + 40);
	return start < 0 ? "" : html.slice(start, next > 0 ? next : undefined);
};

// A review comment's conversation, as GitHub's Conversation tab draws it
check("a review comment is drawn as its conversation, named by GitHub's thread", html.includes('<div class="thread" data-thread="T1"'), true);
check(
	"the conversation shows its file and the last lines of the diff above the comment, with their numbers",
	[thread("T1").includes('<code class="path">src/total.js</code>'), (thread("T1").match(/<tr class="(added|removed|same)">/g) || []).length, /<td class="n"><\/td><td class="n">13<\/td><td class="sign">\+<\/td><td class="code">  }<\/td>/.test(thread("T1"))],
	[true, 4, true],
);
check(
	"a reply in a later review is drawn under the comment it answers, and its review isn't shown again on its own",
	[/data-thread="T1"[\s\S]*data-id="C1"[\s\S]*data-id="C2"/.test(html), (html.match(/data-id="C2"/g) || []).length, (html.match(/class="review-item"/g) || []).length],
	[true, 1, 2],
);
check(
	"an open conversation has a reply box with Write and Preview, Attach File…, Suggest Change, Resolve Conversation, Reply and Resolve, and Reply, as the rendered page's",
	["write-tabs", 'placeholder="Reply..."', 'class="quiet attach"', 'class="quiet suggest"', ">Resolve Conversation<", 'class="reply-resolve"', ">Reply and Resolve<", 'class="primary reply-post"'].map((s) => thread("T1").includes(s)),
	[true, true, true, true, true, true, true, true],
);
check("Suggest Change has the commented lines as the file has them", [commentedLines(overview.timeline[0].comments[0]), /data-start="12" data-end="13"/.test(thread("T1"))], [["    sum += item.price * item.count;", "  }"], true]);
check("a resolved conversation offers Unresolve Conversation and no Reply and Resolve, folded as before", [thread("T2").includes(">Unresolve Conversation<"), thread("T2").includes("reply-resolve"), /folded resolved" data-key="fold-C3"[\s\S]*data-thread="T2"/.test(html)], [true, false, true]);
check("a conversation on removed lines has no Suggest Change", commentedLines({ ...overview.timeline[0].comments[0], conversation: { ...overview.timeline[0].comments[0].conversation, side: "left" } }), undefined);

// A conversation's replies come from the conversation itself, as GitHub
// keeps them: a reply whose review isn't in the timeline, such as one in
// your pending review, shows under the comment it answers, image and all
{
	const image = '<p>Masked now</p><p><img src="https://private-user-images.githubusercontent.com/1/shot.png?jwt=x" alt="image.png"></p>';
	const replied = {
		...node,
		timelineItems: { pageInfo: { hasNextPage: false }, nodes: [review("R1", [comment("C1", "Count the items too", { diffHunk: HUNK })])] },
		reviewThreads: {
			nodes: [
				{
					...node.reviewThreads.nodes[0],
					comments: {
						nodes: [
							comment("C1", "Count the items too", { diffHunk: HUNK }),
							comment("C5", "Also the tax", { createdAt: at(20) }),
							{ ...comment("C6", "Masked now", { author: user("ana"), createdAt: at(10), bodyHTML: image }), pullRequestReview: { state: "PENDING" } },
						],
					},
				},
			],
		},
	};
	const drawn = timelineHtml(overviewOf(replied), Date.now());
	const t1 = drawn.slice(drawn.indexOf('<div class="thread" data-thread="T1"'));
	check(
		"every reply GitHub has in a conversation shows under its first comment, in the order written, even with no review of its own in the timeline",
		[...t1.matchAll(/data-id="(C\d)"/g)].map((m) => m[1]),
		["C1", "C5", "C6"],
	);
	check("an image in a reply shows in the overview", t1.includes('<img src="https://private-user-images.githubusercontent.com/1/shot.png?jwt=x"'), true);
	check("a reply in your pending review is marked Pending", /data-id="C6"[\s\S]*badge pending">Pending</.test(t1), true);
}

// Each comment's actions in its ... menu, in GitHub's order
const mine = { kind: "comment", id: "IC1", url: "https://github.com/owner/repo/pull/7#issuecomment-1", author: "ana", body: "hi", bodyHtml: "<p>hi</p>", at: at(5), reactions: [], canEdit: true, canDelete: true, canMinimize: true };
const page = overviewBody({ ...overview, checks: [], reviewers: [], labels: [], timeline: [mine], canEdit: true }, Date.now(), "", {});
const article = page.slice(page.indexOf('<article class="comment" data-id="IC1"'), page.indexOf("</article>"));
const menu = article.slice(article.indexOf('<span class="menu"'), article.indexOf("</span></span>"));
check("a comment's actions are in its ... menu, in GitHub's order: Copy link, Copy Markdown, Quote reply, Reference in new issue, then Open on GitHub; below a line, Edit, Hide, Delete", [...menu.matchAll(/<(?:button class="([\w-]+)"|(hr))/g)].map((m) => m[1] || m[2]), ["copy-link", "copy-markdown", "quote-reply", "reference-issue", "open-link", "hr", "edit-comment", "hide-comment", "delete-comment"]);
check(
	"Reference in new issue opens a new issue on the comment's repository, quoting it and where it was posted, as GitHub's does",
	decodeURIComponent((/<button class="reference-issue" data-url="([^"]+)"/.exec(menu)?.[1] || "").replace(/&amp;/g, "&")),
	"https://github.com/owner/repo/issues/new?body=> hi\n\n_Originally posted by @ana in https://github.com/owner/repo/pull/7#issuecomment-1_",
);
{
	const theirs = overviewBody({ ...overview, checks: [], reviewers: [], labels: [], timeline: [{ ...mine, id: "IC2", canEdit: false, canDelete: false, canMinimize: false }], canEdit: true }, Date.now(), "", {});
	const their = theirs.slice(theirs.indexOf('<article class="comment" data-id="IC2"'));
	check("someone else's comment has no Edit or Delete, and no line with nothing below it", [/edit-comment|delete-comment/.test(their.slice(0, their.indexOf("</article>"))), /<hr class="menu-line"/.test(their.slice(0, their.indexOf("</article>")))], [false, false]);
}
check("Open on GitHub opens the comment's own address", /<button class="open-link" data-url="([^"]+)"/.exec(menu)?.[1], "https://github.com/owner/repo/pull/7#issuecomment-1");
check("the only button beside the comment's name is the ... menu", (article.slice(0, article.indexOf('<span class="menu"')).match(/<button class="[^"]*"/g) || []), ['<button class="more"']);
check("Reply is called Quote reply, which is what it does", [/>Quote reply</.test(menu), /class="reply"/.test(article)], [true, false]);

// Every box you write in has Write and Preview and Attach File…
for (const [name, id] of [["the conversation's box", "text"], ["the review box", "reviewText"], ["the description's edit box", "editBody"]]) {
	const box = page.slice(page.lastIndexOf('<div class="box">', page.indexOf(`id="${id}"`)), page.indexOf("</form>", page.indexOf(`id="${id}"`)) > 0 ? page.indexOf("</section>", page.indexOf(`id="${id}"`)) : undefined);
	check(`${name} has Write and Preview and Attach File…`, [box.includes('class="write-tabs"'), box.includes('class="preview"'), box.includes('class="quiet attach"')], [true, true, true]);
}

(async () => {
	// Preview: text rendered as VS Code renders Markdown, a suggestion as the
	// commented lines and the lines in their place
	const shown = await previewHtml(overview, { body: "Try this:\n```suggestion\n    sum += item.price * item.qty;\n  }\n```", thread: "T1" }, async (text) => `<p>${text.trim()}</p>`);
	check(
		"a preview renders the text and draws a suggestion as the commented lines and the lines in their place, numbered from the conversation's first line",
		[shown.startsWith("<p>Try this:</p>"), /<tr class="removed"><td class="n">12<\/td>/.test(shown), /<tr class="added"><td class="n">12<\/td>/.test(shown)],
		[true, true, true],
	);

	// An image pasted into the box shows in Preview from the copy kept when it
	// was uploaded, as GitHub's link opens only when signed in to GitHub
	const { uploadFile } = require("../../shared/upload");
	const answers = [
		{ ok: true, status: 201, json: async () => ({ form: {}, upload_url: "https://storage.example/up", asset_upload_url: "/upload/assets/1", asset: { name: "shot.png", href: "https://github.com/user-attachments/assets/pasted" } }) },
		{ ok: true, status: 204 },
		{ ok: true, status: 200 },
	];
	const markdown = await uploadFile({ token: "t", repositoryId: 1, name: "shot.png", type: "image/png", bytes: Buffer.from("png") }, async () => answers.shift());
	const pasted = await previewHtml(overview, { body: `sorted ${markdown}` }, async (text) => text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1">'));
	check("a pasted image shows in Preview from the copy kept when it was uploaded", pasted, `sorted <img src="data:image/png;base64,${Buffer.from("png").toString("base64")}" alt="shot.png">`);

	// Replying and resolving ask GitHub what they should
	const calls = [];
	const run = async (command, args) => (calls.push(args), { out: '{"data":{}}', err: "" });
	const source = githubSource({ repo: "owner/repo", dir: "/repo", run });
	await source.replyToThread("T1", "Thanks");
	await source.resolveThread("T1", true);
	await source.resolveThread("T2", false);
	const query = (args) => (args.find((a) => a.startsWith("query=")) || "").replace(/\s+/g, " ");
	check(
		"a reply is added to the conversation, and resolving and unresolving ask GitHub to",
		[/addPullRequestReviewThreadReply\(input: \{ pullRequestReviewThreadId: \$id, body: \$body \}\)/.test(query(calls[0])), calls[0].includes("id=T1") && calls[0].includes("body=Thanks"), /resolveReviewThread\(input: \{ threadId: \$id \}\)/.test(query(calls[1])), /unresolveReviewThread/.test(query(calls[2]))],
		[true, true, true, true],
	);

	// The overview's own handling: a reply needs text, a conversation you
	// can't resolve isn't, and an answer goes to GitHub
	const asked = [];
	const fakeSource = { replyToThread: async (id, body) => (asked.push(["reply", id, body]), {}), resolveThread: async (id, on) => (asked.push(["resolve", id, on]), {}) };
	const overviews = Object.create(Overviews.prototype);
	overviews.source = () => fakeSource;
	const at7 = { overview };
	check("an empty reply isn't sent", await overviews.onThread(at7, { type: "replyThread", thread: "T1", body: "  " }), "A reply needs some text");
	check("a conversation you can't resolve isn't", await overviews.onThread(at7, { type: "resolveThread", thread: "T2", on: true }), "you can't resolve this conversation");
	check("a reply and a resolve go to GitHub", [await overviews.onThread(at7, { type: "replyThread", thread: "T1", body: "Thanks" }), await overviews.onThread(at7, { type: "resolveThread", thread: "T1", on: true }), asked], [undefined, undefined, [["reply", "T1", "Thanks"], ["resolve", "T1", true]]]);
	asked.length = 0;
	check("Reply and Resolve sends the reply, then resolves the conversation", [await overviews.onThread(at7, { type: "replyThread", thread: "T1", body: "Done", resolve: true }), asked], [undefined, [["reply", "T1", "Done"], ["resolve", "T1", true]]]);
	asked.length = 0;
	check("Reply and Resolve on a conversation you can't resolve sends nothing", [await overviews.onThread(at7, { type: "replyThread", thread: "T2", body: "Done", resolve: true }), asked], ["you can't resolve this conversation", []]);
	const refused = Object.create(Overviews.prototype);
	refused.source = () => ({ replyToThread: async () => ({ error: "no" }), resolveThread: async () => (asked.push(["resolve"]), {}) });
	check("a reply GitHub refuses isn't followed by a resolve", [await refused.onThread(at7, { type: "replyThread", thread: "T1", body: "Done", resolve: true }), asked], ["GitHub didn't take the reply: no", []]);

	// Past a hundred checks or a hundred comments in a thread, the rest are
	// asked for page by page, as GitHub's page lists them all
	{
		const checkRun = (i) => ({ __typename: "CheckRun", name: `job ${i}`, status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: `https://ci/${i}` });
		const many = Array.from({ length: 130 }, (_, i) => comment(`M${i}`, `reply ${i}`, { diffHunk: HUNK }));
		const paged = {
			...node,
			timelineItems: { pageInfo: { hasNextPage: false }, nodes: [review("RM", [many[0]])] },
			reviewThreads: {
				nodes: [{ id: "TM", isResolved: false, isOutdated: false, viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true, line: 13, startLine: 12, diffSide: "RIGHT", resolvedBy: null, comments: { totalCount: 130, pageInfo: { hasNextPage: true, endCursor: "CM" }, nodes: many.slice(0, 100) } }],
			},
			commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", contexts: { totalCount: 120, pageInfo: { hasNextPage: true, endCursor: "CK" }, nodes: Array.from({ length: 100 }, (_, i) => checkRun(i)) } } } }] },
		};
		const pages = [];
		const pagedRun = async (command, args) => {
			const query = args.find((a) => a.startsWith("query=")) || "";
			const after = (args.find((a) => a.startsWith("after=")) || "").slice(6);
			if (after) pages.push(after);
			if (after === "CK") return { out: JSON.stringify({ data: { repository: { pullRequest: { commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { totalCount: 120, pageInfo: { hasNextPage: false }, nodes: Array.from({ length: 20 }, (_, i) => checkRun(100 + i)) } } } }] } } } } }) };
			if (after === "CM") return { out: JSON.stringify({ data: { node: { comments: { totalCount: 130, pageInfo: { hasNextPage: false }, nodes: many.slice(100) } } } }) };
			if (query.includes("bodyHTML")) return { out: JSON.stringify({ data: { repository: { pullRequest: paged } } }) };
			return { out: '{"data":{}}' };
		};
		const { overview: all } = await githubSource({ repo: "owner/repo", dir: "/repo", run: pagedRun }).overview(7);
		const first = all.timeline.find((i) => i.kind === "review").comments[0];
		check("a pull request with more than a hundred checks has the rest asked for, and lists all of them", [pages.includes("CK"), all.checks.length, all.checksMore], [true, 120, 0]);
		check("a thread with more than a hundred comments has the rest asked for, and shows every reply", [pages.includes("CM"), first.replies.length, first.conversation.more], [true, 129, 0]);
		const cut = overviewOf({ ...paged, commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", contexts: { totalCount: 3200, nodes: [checkRun(0)] } } } }] } });
		check("checks past what was asked for say how many more GitHub has, with a link to them", overviewBody(cut, Date.now(), "", {}).includes(`<a href="https://github.com/owner/repo/pull/7/checks">3199 more checks on GitHub</a>`), true);
		const cutThread = overviewOf({ ...paged, reviewThreads: { nodes: [{ ...paged.reviewThreads.nodes[0], comments: { totalCount: 3500, nodes: many.slice(0, 2) } }] } });
		check("a thread cut short says how many more replies GitHub has", timelineHtml(cutThread, Date.now()).includes("3498 more replies on GitHub"), true);
	}
	check.done();
})();
