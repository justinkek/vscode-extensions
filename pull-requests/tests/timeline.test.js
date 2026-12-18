// Checks the overview's timeline: GitHub's timeline items read from its
// GraphQL answer, page after page, then drawn as GitHub's page draws them,
// with the mark of where you last looked and its View changes, and long
// comments folded; against a stand-in for VS Code and gh.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const MINUTE = 60 * 1000;
const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * MINUTE).toISOString();
const storage = fs.mkdtempSync(path.join(os.tmpdir(), "pull-requests-timeline."));

const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { githubSource, overviewOf } = require("../source-github");
const { Overviews, overviewBody, timelineHtml } = require("../overview");

const user = (login) => ({ login, avatarUrl: `https://avatars/${login}` });
const commit = (oid, headline, login, minutesAgo, extra = {}) => ({
	__typename: "PullRequestCommit",
	commit: { oid: oid.repeat(40), abbreviatedOid: oid.repeat(7), messageHeadline: headline, committedDate: iso(minutesAgo), url: `https://github.com/owner/repo/commit/${oid.repeat(40)}`, authors: { nodes: [{ name: login, user: user(login) }] }, signature: null, statusCheckRollup: null, ...extra },
});
// A pull request's timeline as GitHub's GraphQL API gives it
const items = [
	commit("1", "Add the cart total", "ana", 300, { signature: { isValid: true }, statusCheckRollup: { state: "SUCCESS" } }),
	commit("2", "Round the total", "kim", 290, { statusCheckRollup: { state: "FAILURE" } }),
	{ __typename: "ReviewRequestedEvent", createdAt: iso(280), actor: user("ana"), requestedReviewer: { login: "lee" } },
	{ __typename: "ReviewRequestedEvent", createdAt: iso(280), actor: user("ana"), requestedReviewer: { name: "qa" } },
	{ __typename: "LabeledEvent", createdAt: iso(279), actor: user("ana"), label: { name: "cart", color: "0e8a16" } },
	{ __typename: "IssueComment", id: "IC1", url: "u", body: "Looks <b>fine</b>", bodyHTML: "<p>Looks fine</p>", createdAt: iso(270), lastEditedAt: iso(260), authorAssociation: "MEMBER", author: user("lee"), reactionGroups: [{ content: "THUMBS_UP", reactors: { totalCount: 2 } }, { content: "EYES", reactors: { totalCount: 0 } }] },
	{
		__typename: "PullRequestReview",
		id: "R1",
		url: "https://github.com/owner/repo/pull/7#pullrequestreview-1",
		state: "CHANGES_REQUESTED",
		body: "",
		bodyHTML: "",
		submittedAt: iso(250),
		createdAt: iso(251),
		author: user("lee"),
		reactionGroups: [],
		comments: { totalCount: 3, nodes: [{ id: "RC1", url: "u", path: "src/cart/total.js", body: "Off by one", bodyHTML: "<p>Off by one</p>", createdAt: iso(250), author: user("lee") }] },
	},
	{ __typename: "PullRequestRevisionMarker", createdAt: iso(240), lastSeenCommit: { oid: "2".repeat(40), abbreviatedOid: "2222222" } },
	{ __typename: "HeadRefForcePushedEvent", createdAt: iso(200), actor: user("ana"), beforeCommit: { abbreviatedOid: "2222222" }, afterCommit: { abbreviatedOid: "3333333" } },
	{ __typename: "RenamedTitleEvent", createdAt: iso(190), actor: user("ana"), previousTitle: "Cart", currentTitle: "Cart <total>" },
	{ __typename: "CrossReferencedEvent", createdAt: iso(180), actor: user("kim"), willCloseTarget: false, source: { number: 9, title: "Tax", url: "https://github.com/owner/repo/issues/9" } },
	{ __typename: "PullRequestReview", id: "R2", url: "u", state: "APPROVED", body: "Ship it", bodyHTML: "<p>Ship it</p>", submittedAt: iso(120), createdAt: iso(120), author: user("lee"), reactionGroups: [], comments: { totalCount: 0, nodes: [] } },
	{ __typename: "MergedEvent", createdAt: iso(60), actor: user("ana"), mergeRefName: "main", commit: { abbreviatedOid: "4444444", url: "https://github.com/owner/repo/commit/4" } },
	{ __typename: "ClosedEvent", createdAt: iso(60), actor: user("ana") },
	{ __typename: "HeadRefDeletedEvent", createdAt: iso(59), actor: user("ana"), headRefName: "feature/cart" },
	{ __typename: "SubscribedEvent", createdAt: iso(58), actor: user("ana") },
];
const node = (timeline) => ({
	id: "PR7",
	number: 7,
	title: "Cart",
	url: "https://github.com/owner/repo/pull/7",
	state: "MERGED",
	headRefName: "feature/cart",
	headRefOid: "3".repeat(40),
	baseRefName: "main",
	author: user("ana"),
	additions: 12,
	deletions: 3,
	changedFiles: 2,
	commitCount: { totalCount: 2 },
	assignees: { nodes: [user("kim")] },
	milestone: { title: "Spring", url: "https://github.com/owner/repo/milestone/1" },
	timelineItems: timeline,
});

(async () => {
	{
		// The timeline past its first hundred items is asked for page by page
		const calls = [];
		const pages = [
			{ pageInfo: { hasNextPage: true, endCursor: "C1" }, nodes: items.slice(0, 8) },
			{ pageInfo: { hasNextPage: false, endCursor: "C2" }, nodes: items.slice(8) },
		];
		const run = async (command, args) => {
			calls.push(args.filter((a) => a.startsWith("after=")).join(""));
			const query = args.find((a) => a.startsWith("query=")) || "";
			const timelineItems = args.includes("after=C1") ? pages[1] : pages[0];
			if (query.includes("bodyHTML") && !args.includes("after=C1")) return { out: JSON.stringify({ data: { repository: { pullRequest: node(timelineItems) } } }) };
			return { out: JSON.stringify({ data: { repository: { pullRequest: { timelineItems } } } }) };
		};
		{
			// Past the newest 100 review threads, the older ones are asked for
			// too, so an old resolved thread's comment is still marked resolved
			const open = Array.from({ length: 100 }, (_, i) => ({ isResolved: false, isOutdated: false, resolvedBy: null, comments: { nodes: [{ id: `X${i}` }] } }));
			const asked = [];
			const threadsRun = async (command, args) => {
				const query = args.find((a) => a.startsWith("query=")) || "";
				const cursor = args.find((a) => a.startsWith("before="));
				if (cursor) asked.push(cursor);
				if (query.includes("timelineItems"))
					return { out: JSON.stringify({ data: { repository: { pullRequest: { ...node({ pageInfo: { hasNextPage: false }, nodes: items }), reviewThreads: { pageInfo: { hasPreviousPage: true, startCursor: "T1" }, nodes: open } } } } }) };
				const older = { pageInfo: { hasPreviousPage: false, startCursor: "T0" }, nodes: [{ isResolved: true, isOutdated: false, resolvedBy: user("lee"), comments: { nodes: [{ id: "RC1" }] } }] };
				return { out: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: older } } } }) };
			};
			const { overview: paged } = await githubSource({ run: threadsRun, dir: "/repo", repo: "owner/repo" }).overview(7);
			const comment = paged.timeline.find((i) => i.kind === "review" && i.comments.some((c) => c.id === "RC1")).comments.find((c) => c.id === "RC1");
			check("a pull request with more than 100 review threads has its older threads asked for, and their comments marked resolved", [asked, comment.resolved, comment.resolvedBy], [["before=T1"], true, "lee"]);
		}
		const { overview } = await githubSource({ run, dir: "/repo", repo: "owner/repo" }).overview(7);
		check("a timeline of more than one page is asked for again after the last item, until GitHub says there's no more", [calls, overview.timeline.length], [["", "after=C1"], items.length - 1]);
		check(
			"each item keeps what its row shows: commits with authors, signature and checks, comments, reviews with their file comments, the last-looked mark and events",
			[overview.timeline.map((i) => i.kind + (i.event ? `:${i.event}` : "")).slice(0, 9), overview.timeline[0], overview.timeline[6].comments[0].path, overview.timeline[6].more, overview.timeline[7]],
			[
				["commit", "commit", "event:ReviewRequestedEvent", "event:ReviewRequestedEvent", "event:LabeledEvent", "comment", "review", "marker", "event:HeadRefForcePushedEvent"],
				{ kind: "commit", oid: "1".repeat(40), short: "1111111", headline: "Add the cart total", url: `https://github.com/owner/repo/commit/${"1".repeat(40)}`, at: items[0].commit.committedDate, authors: [{ login: "ana", avatar: "https://avatars/ana" }], verified: true, checks: "pass" },
				"src/cart/total.js",
				2,
				{ kind: "marker", at: items[7].createdAt, since: "2".repeat(40) },
			],
		);
		check("a kind GitHub's page doesn't show, such as a subscription, is left out", overview.timeline.some((i) => i.event === "SubscribedEvent"), false);
		check("the conversation comments are still listed on their own, for Reply", overview.comments.map((c) => c.id), ["IC1"]);
		check(
			"its size, assignees and milestone are kept, for the header and the side column",
			[overview.commitCount, overview.changedFiles, overview.additions, overview.deletions, overview.assignees, overview.milestone, overview.headOid],
			[2, 2, 12, 3, [{ login: "kim", avatar: "https://avatars/kim" }], { title: "Spring", url: "https://github.com/owner/repo/milestone/1" }, "3".repeat(40)],
		);
	}
	const o = JSON.parse(JSON.stringify(overviewOf(node({ nodes: items }))));
	{
		// Drawn as GitHub's page draws it
		const html = timelineHtml(o, Date.now());
		const text = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
		check("commits pushed together are one block: who added how many, then a row each", /ana and others added 2 commits/.test(text) && (html.match(/<li class="commit">/g) || []).length, 2);
		check(
			"a commit row has its headline, a Verified badge when it's signed, how its checks went and its short SHA",
			[/Add the cart total<\/a><\/span><span class="verified">Verified<\/span><span class="dot pass"/.test(html), /Round the total<\/a><\/span><span class="dot fail"/.test(html), />1111111<\/a>/.test(html)],
			[true, true, true],
		);
		check("review requests by one person in the same minute are one row", /ana requested a review from lee and qa/.test(text), true);
		check("an added label shows as the label", /added <span class="label" style="--label: #0e8a16">cart<\/span> label/.test(html), true);
		check(
			"a comment says it's edited, its author's place in the repository and its reactions, and is folded when long",
			[/lee .*· edited/.test(text), /<span class="badge">Member<\/span>/.test(html), /👍 2/.test(html), /👀/.test(html), /class="body markdown collapsible" data-key="IC1"/.test(html)],
			[true, true, true, false, true],
		);
		check(
			"a review says what it did, then the comments it left on files under it, and how many more are on GitHub",
			[/lee requested changes/.test(text), /<code class="path">src\/cart\/total.js<\/code>/.test(html), /2 more comments in this review on GitHub/.test(text), /lee approved these changes/.test(text), /Ship it/.test(text)],
			[true, true, true, true, true],
		);
		check("where you last looked is marked, with View changes from the commit you last saw", /New changes since you last viewed/.test(text) && html.match(/class="view-changes" data-since="(\w+)"/)[1], "2".repeat(40));
		check(
			"events say what was done: a force-push, a new title, a mention, a merge and a deleted branch, and a merge's own closing isn't shown again",
			[/force-pushed the branch from 2222222 to 3333333/.test(text), /changed the title Cart Cart &lt;total&gt;/.test(text), /mentioned this in #9 Tax/.test(text), /merged commit 4444444 into main/.test(text), /closed this/.test(text), /deleted the feature\/cart branch/.test(text)],
			[true, true, true, true, false, true],
		);
		check("the timeline sits in time order, as GitHub gives it", ["added 2 commits", "requested a review", "Looks fine", "requested changes", "New changes", "force-pushed", "approved", "merged commit"].map((s) => text.indexOf(s)).every((at, i, all) => at >= 0 && (i === 0 || at > all[i - 1])), true);
		const page = overviewBody(o, Date.now(), "", {});
		check(
			"the header counts its commits, files and lines, and the side column shows its assignees and milestone",
			[/2 commits · 2 files changed · <span class="pass">\+12<\/span> <span class="fail">−3<\/span>/.test(page), /<h2>Assignees<\/h2><ul class="people"><li><img class="avatar" src="https:\/\/avatars\/kim" alt=""[^>]*><span class="who"[^>]*>kim<\/span>/.test(page), /<h2>Milestone<\/h2><div class="milestone"><a href="https:\/\/github.com\/owner\/repo\/milestone\/1">Spring<\/a>/.test(page)],
			[true, true, true],
		);
		check(
			"an overview saved before the timeline was read still draws its comments",
			/Looks good/.test(timelineHtml({ author: "ana", comments: [{ kind: "comment", id: "IC9", author: "sam", body: "Looks good", bodyHtml: "<p>Looks good</p>", at: iso(5) }] }, Date.now())),
			true,
		);
	}
	{
		// View changes: in VS Code on this window's branch, else GitHub's page
		const context = fakeContext({ globalStorage: storage });
		context.extensionUri = fake.vscode.Uri.file("/ext");
		const open = { ...o, state: "OPEN" };
		const source = { repo: "owner/repo", overview: async () => ({ overview: open }) };
		let branch = "feature/cart";
		const overviews = new Overviews(context, () => source, () => branch, { login: () => "me" });
		await overviews.open(7);
		await settle();
		const panel = fake.panels.find((p) => p.viewType === "pullRequests.overview");
		fake.commandResults["pullRequests.openChangesSince"] = () => true;
		await panel.receive({ type: "viewChanges", since: "2".repeat(40) });
		await settle();
		check("on this window's branch, View changes opens the changes since then here", [fake.executed.at(-1), fake.opened], [["pullRequests.openChangesSince", "2".repeat(40), "3".repeat(40), 7], []]);
		fake.commandResults["pullRequests.openChangesSince"] = () => false;
		await panel.receive({ type: "viewChanges", since: "2".repeat(40) });
		branch = "main";
		await panel.receive({ type: "viewChanges", since: "2".repeat(40) });
		await panel.receive({ type: "viewChanges", since: "not a commit" });
		await settle();
		check(
			"when git here lacks the commits, or it's another branch, GitHub's page of those changes opens; anything but a commit opens nothing",
			fake.opened,
			[`https://github.com/owner/repo/pull/7/files/${"2".repeat(40)}..${"3".repeat(40)}`, `https://github.com/owner/repo/pull/7/files/${"2".repeat(40)}..${"3".repeat(40)}`],
		);
	}
	{
		// Long comments fold; the page script and its styles
		const script = fs.readFileSync(path.join(__dirname, "..", "media", "overview.js"), "utf8");
		const css = fs.readFileSync(path.join(__dirname, "..", "media", "overview.css"), "utf8");
		check(
			"a long comment is folded to its first lines with Show more, kept open as the page is drawn again, and View changes is sent to the extension",
			[/FOLDED_HEIGHT = 320/.test(script), /unfolded\.has\(body\.dataset\.key\)/.test(script), /"Show less" : "Show more"/.test(script), /type: "viewChanges", since: changes\.dataset\.since/.test(script), /\.collapsible\.folded \{\s*max-height: 320px;\s*overflow: hidden;/.test(css)],
			[true, true, true, true, true],
		);
	}
	{
		// The line down the left runs behind a review's comments, folded or not
		const css = fs.readFileSync(path.join(__dirname, "..", "media", "overview.css"), "utf8");
		const rule = css.match(/([^{}]*)\{[^{}]*background: var\(--vscode-editor-background\);[^{}]*\}/g).find((r) => r.includes(".timeline > .comment")) || "";
		check("the timeline's line is hidden behind a review's comments and its resolved or outdated ones", [rule.includes(".review-item .nested > .comment"), rule.includes(".review-item .nested > details.folded")], [true, true]);
	}
	fs.rmSync(storage, { recursive: true, force: true });
	check.done();
})();
