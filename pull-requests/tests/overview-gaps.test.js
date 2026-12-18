// Checks the overview's comment editing and deleting, reactions, assignees,
// Convert to draft, Reopen and linked issues, against a stand-in for VS Code
// and gh.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pull-requests-gaps."));
const storage = path.join(storageRoot, "justinkek.pull-requests");
fs.mkdirSync(storage);
fs.watch = () => ({ close() {} });

const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000).toISOString();

// Two conversation comments: yours, which you can change, and sam's, which
// you can only react to
const mine = { kind: "comment", id: "IC1", author: "me", body: "Looks fine", bodyHtml: "<p>Looks fine</p>", at: iso(2), reactions: [{ content: "THUMBS_UP", count: 2, mine: true }], canEdit: true, canDelete: true, canReact: true };
const theirs = { kind: "comment", id: "IC2", author: "sam", body: "Ship it", bodyHtml: "<p>Ship it</p>", at: iso(1), reactions: [], canEdit: false, canDelete: false, canReact: true };

// The overview's pull request, as overviewOf() gives it
const base = {
	id: "PR7",
	number: 7,
	title: "Checkout total",
	url: "https://github.com/owner/repo/pull/7",
	state: "OPEN",
	conflict: false,
	created: iso(48),
	checksState: "SUCCESS",
	reviewDecision: "",
	mergeState: "CLEAN",
	methods: ["SQUASH"],
	headRefId: "REF7",
	author: "ana",
	base: "main",
	head: "feature/cart",
	body: "Totals the cart",
	bodyHtml: "<p>Totals the cart</p>",
	canEdit: true,
	canReact: true,
	reactions: [{ content: "HEART", count: 1 }],
	labels: [],
	reviewers: [],
	assignees: [{ login: "ana" }],
	linkedIssues: [
		{ number: 12, title: "Totals are wrong", url: "https://github.com/owner/repo/issues/12", state: "open", repo: "owner/repo" },
		{ number: 3, title: "Shared cart", url: "https://github.com/owner/lib/issues/3", state: "closed", repo: "owner/lib" },
	],
	checks: [],
	timeline: [mine, theirs],
	comments: [mine, theirs],
};

(async () => {
	{
		// The GitHub source's new calls, against a stand-in for gh
		const { githubSource, overviewOf } = require("../source-github");
		const calls = [];
		const run = async (command, args) => {
			calls.push([command, ...args]);
			if (args.some((a) => a.startsWith("query=") && a.includes("assignableUsers"))) return { out: JSON.stringify({ data: { repository: { assignableUsers: { nodes: [{ login: "ana" }, { login: "lee" }] } } } }) };
			return { out: "{}" };
		};
		const source = githubSource({ run, dir: "/repo", repo: "owner/repo" });
		const fields = (call) => call.filter((a, i) => call[i - 1] === "-f" && !a.startsWith("query=") && !a.startsWith("owner=") && !a.startsWith("name="));
		const query = (call) => (call.find((a) => a.startsWith("query=")) || "").replace(/\s+/g, " ");
		await source.editComment("IC1", "Looks good");
		check("a comment's new text goes through updateIssueComment", [/updateIssueComment\(input: \{ id: \$id, body: \$body \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=IC1", "body=Looks good"]]);
		await source.deleteComment("IC1");
		check("Delete goes through deleteIssueComment", [/deleteIssueComment\(input: \{ id: \$id \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=IC1"]]);
		await source.editComment("PRRC_1", "Looks good");
		check("a review comment's new text goes through updatePullRequestReviewComment", [/updatePullRequestReviewComment\(input: \{ pullRequestReviewCommentId: \$id, body: \$body \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=PRRC_1", "body=Looks good"]]);
		await source.deleteComment("PRRC_1");
		check("and Delete on one goes through deletePullRequestReviewComment", [/deletePullRequestReviewComment\(input: \{ id: \$id \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=PRRC_1"]]);
		{
			const { QUERIES } = require("../source-github");
			const review = QUERIES.OVERVIEW.replace(/\s+/g, " ");
			check(
				"the overview asks whether you may edit or delete each review comment, as each conversation comment",
				[/comments\(first: 30\) \{ totalCount nodes \{[^}]*viewerCanUpdate viewerCanDelete/.test(review), /pullRequestReview \{ state \}/.test(review) && /diffHunk createdAt lastEditedAt authorAssociation viewerCanUpdate viewerCanDelete/.test(review)],
				[true, true],
			);
		}
		await source.react("IC2", "ROCKET", true);
		check("a reaction is added with addReaction", [/addReaction\(input: \{ subjectId: \$id, content: \$content \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=IC2", "content=ROCKET"]]);
		await source.react("IC2", "ROCKET", false);
		check("and taken off with removeReaction", /removeReaction\(input: \{ subjectId: \$id, content: \$content \}/.test(query(calls.at(-1))), true);
		await source.convertToDraft("PR7");
		check("Convert to draft goes through convertPullRequestToDraft", [/convertPullRequestToDraft\(input: \{ pullRequestId: \$id \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=PR7"]]);
		await source.reopen("PR7");
		check("Reopen goes through reopenPullRequest", [/reopenPullRequest\(input: \{ pullRequestId: \$id \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=PR7"]]);
		check("who can be assigned comes from the repository's assignable people", await source.assigneeChoices(), { users: [{ login: "ana", name: "" }, { login: "lee", name: "" }] });
		calls.length = 0;
		await source.setAssignees(7, { add: ["lee"], remove: ["ana"] });
		check(
			"assignees are added, then taken off, through the issue's assignees",
			calls,
			[
				["gh", "api", "-X", "POST", "repos/owner/repo/issues/7/assignees", "-f", "assignees[]=lee"],
				["gh", "api", "-X", "DELETE", "repos/owner/repo/issues/7/assignees", "-f", "assignees[]=ana"],
			],
		);
		{
			const sent = async (add, edit) => {
				const methods = [];
				const run2 = async (command, args) => (methods.push(args[2]), args[2] === "POST" ? add.shift() : { out: "" });
				const result = await edit(githubSource({ run: run2, dir: "/repo", repo: "owner/repo" }));
				return [methods.join(" "), result];
			};
			const assign = (s) => s.setAssignees(7, { add: ["Lee"], remove: ["ana"] });
			const ask = (s) => s.setReviewers(7, { add: { users: ["lee"], teams: ["web"] }, remove: { users: ["ana"], teams: [] } });
			const gave = (value) => ({ out: JSON.stringify(value) });
			check(
				"an assignee or reviewer GitHub had no room for is added again once the others are off, and one it took isn't",
				[
					await sent([gave({ assignees: [{ login: "ana" }] }), gave({})], assign),
					await sent([gave({ assignees: [{ login: "ana" }, { login: "lee" }] })], assign),
					await sent([gave({ requested_reviewers: [{ login: "lee" }], requested_teams: [] }), gave({})], ask),
					await sent([{ out: "", err: "gh: Validation Failed (HTTP 422)" }, gave({})], ask),
				],
				[["POST DELETE POST", {}], ["POST DELETE", {}], ["POST DELETE POST", {}], ["POST DELETE POST", {}]],
			);
			check(
				"an add that fails any other way takes nobody off",
				await sent([{ out: "", err: "gh: Server Error (HTTP 502)" }], assign),
				["POST", { error: "gh: Server Error (HTTP 502)" }],
			);
		}
		calls.length = 0;
		await source.setAssignees(7, { add: [], remove: [] });
		check("with nobody to change, gh isn't asked", calls, []);
		await source.minimize("IC2", "OFF_TOPIC");
		check("Hide goes through minimizeComment with the reason", [/minimizeComment\(input: \{ subjectId: \$id, classifier: \$reason \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=IC2", "reason=OFF_TOPIC"]]);
		await source.unminimize("IC2");
		check("Unhide goes through unminimizeComment", [/unminimizeComment\(input: \{ subjectId: \$id \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=IC2"]]);
		await source.dismissReview("R1", "Out of date");
		check("Dismiss goes through dismissPullRequestReview with the reason", [/dismissPullRequestReview\(input: \{ pullRequestReviewId: \$id, message: \$message \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=R1", "message=Out of date"]]);
		const asked = overviewOf({
			id: "PR7",
			state: "OPEN",
			baseRepository: { viewerPermission: "WRITE" },
			latestReviews: { nodes: [{ id: "R1", author: { login: "sam" }, state: "APPROVED" }] },
			timelineItems: { nodes: [{ __typename: "IssueComment", id: "IC5", body: "x", bodyHTML: "", createdAt: iso(1), author: { login: "kim" }, isMinimized: true, minimizedReason: "off-topic", viewerCanMinimize: true }] },
		});
		check("a review keeps its id, and who can write can dismiss one", [asked.reviewers[0].reviewId, asked.canDismiss, overviewOf({ id: "P", state: "OPEN", baseRepository: { viewerPermission: "READ" } }).canDismiss], ["R1", true, false]);
		check("a hidden comment keeps why, in words", [asked.timeline[0].minimized, asked.timeline[0].canMinimize], ["off topic", true]);

		const node = {
			id: "PR7",
			number: 7,
			state: "OPEN",
			viewerCanReact: true,
			reactionGroups: [
				{ content: "HEART", viewerHasReacted: true, reactors: { totalCount: 2 } },
				{ content: "EYES", viewerHasReacted: false, reactors: { totalCount: 0 } },
			],
			closingIssuesReferences: { nodes: [{ number: 12, title: "Totals are wrong", url: "u12", state: "OPEN", repository: { nameWithOwner: "owner/repo" } }, { number: 4, title: "Old", url: "u4", state: "CLOSED", stateReason: "NOT_PLANNED", repository: { nameWithOwner: "owner/repo" } }] },
			timelineItems: {
				nodes: [
					{ __typename: "IssueComment", id: "IC1", body: "x", bodyHTML: "<p>x</p>", createdAt: iso(1), viewerCanUpdate: true, viewerCanDelete: false, viewerCanReact: true, author: { login: "me" }, reactionGroups: [{ content: "THUMBS_UP", viewerHasReacted: true, reactors: { totalCount: 1 } }] },
				],
			},
		};
		const o = overviewOf(node);
		check("the description's reactions keep which are yours, and drop the ones nobody gave", [o.canReact, o.reactions], [true, [{ content: "HEART", count: 2, mine: true }]]);
		check(
			"its linked issues come with their state, a closed one's reason included",
			o.linkedIssues,
			[
				{ number: 12, title: "Totals are wrong", url: "u12", state: "open", repo: "owner/repo" },
				{ number: 4, title: "Old", url: "u4", state: "not planned", repo: "owner/repo" },
			],
		);
		const c = o.timeline[0];
		check("a comment says what you can do to it, and which reactions are yours", [c.canEdit, c.canDelete, c.canReact, c.reactions], [true, false, true, [{ content: "THUMBS_UP", count: 1, mine: true }]]);
	}
	{
		// The page's HTML
		const fake = fakeVscode({ folders: ["/repo"] });
		const context = fakeContext({ globalStorage: storage });
		context.extensionUri = fake.vscode.Uri.file("/ext");
		load(path.join(__dirname, ".."), fake.vscode, {});
		const { overviewBody } = require("../overview");
		const html = overviewBody(base, Date.now(), "feature/cart", { login: "me" });
		const article = (id) => html.slice(html.indexOf(`<article class="comment" data-id="${id}"`), html.indexOf("</article>", html.indexOf(`data-id="${id}"`)));
		check("your comment has Edit and Delete; sam's has neither", [/edit-comment/.test(article("IC1")), /delete-comment/.test(article("IC1")), /edit-comment|delete-comment/.test(article("IC2"))], [true, true, false]);
		check("a reaction you gave is a pressed button that takes it off", /<button class="reaction mine" data-react="THUMBS_UP" data-mine[^>]*aria-pressed="true">👍 2<\/button>/.test(article("IC1")), true);
		check("each comment you can react to has ☺ and the eight reactions to pick from", [(article("IC2").match(/<span class="picker"[^>]*hidden>(.*?)<\/span>/) || ["", ""])[1].match(/data-react=/g).length, /class="react-add"/.test(article("IC2"))], [8, true]);
		check("in the picker, a reaction you gave is marked yours", /<span class="picker"[^>]*hidden>[^]*data-react="THUMBS_UP" data-mine class="mine"/.test(article("IC1")), true);
		const description = html.slice(html.indexOf('<section class="description">'), html.indexOf("</section>", html.indexOf('<section class="description">')));
		check("the description's reactions can be given too, on the pull request itself", [/data-subject="PR7"/.test(description), /data-react="HEART"[^>]*>❤️ 1/.test(description)], [true, true]);
		check("where you can't react, reactions are only shown", /data-react/.test(overviewBody({ ...base, canReact: false, timeline: [{ ...theirs, canReact: false, reactions: [{ content: "LAUGH", count: 1 }] }] }, Date.now(), "", {}).slice(0, 99999).split('<section class="conversation">')[1].split("</section>")[0]), false);
		check("Assignees has Edit while it's open", /data-edit="assignees"/.test(html), true);
		check("an open one you can change offers Convert to draft; a draft doesn't", [/data-act="convertToDraft"/.test(html), /convertToDraft/.test(overviewBody({ ...base, state: "DRAFT" }, Date.now(), "", {}))], [true, false]);
		const closed = overviewBody({ ...base, state: "CLOSED" }, Date.now(), "", {});
		check("a closed one offers Reopen, only to who can change it", [/data-act="reopen"/.test(closed), /reopen/.test(overviewBody({ ...base, state: "CLOSED", canEdit: false }, Date.now(), "", {}))], [true, false]);
		check("a merged one offers neither", /data-act="(reopen|convertToDraft)"/.test(overviewBody({ ...base, state: "MERGED" }, Date.now(), "", {})), false);
		const issues = html.slice(html.indexOf('<ul class="issues">'), html.indexOf("</ul>", html.indexOf('<ul class="issues">')));
		check(
			"linked issues show with their state, another repository's named",
			[/href="https:\/\/github.com\/owner\/repo\/issues\/12">#12 Totals are wrong<\/a> <span class="muted">open/.test(issues), /href="https:\/\/github.com\/owner\/lib\/issues\/3">owner\/lib#3 Shared cart<\/a> <span class="muted">closed/.test(issues)],
			[true, true],
		);
		check("with none, it says it closes no issue", /Closes no issue/.test(overviewBody({ ...base, linkedIssues: [] }, Date.now(), "", {})), true);
		const hiding = overviewBody({ ...base, timeline: [{ ...mine, canMinimize: true }, { ...theirs, canMinimize: true, minimized: "off topic" }] }, Date.now(), "", {});
		const piece = (id) => hiding.slice(hiding.indexOf(`<article class="comment" data-id="${id}"`), hiding.indexOf("</article>", hiding.indexOf(`data-id="${id}"`)));
		check("a comment you can hide has Hide; a hidden one has Unhide", [/class="hide-comment"/.test(piece("IC1")), /class="unhide-comment"/.test(piece("IC2")), /hide-comment/.test(article("IC2"))], [true, true, false]);
		const linked = overviewBody({ ...base, timeline: [{ ...theirs, url: "https://github.com/owner/repo/pull/7#issuecomment-5" }, mine] }, Date.now(), "", {});
		check(
			"a comment with a GitHub address has Copy link, even one you can't change; one without has none",
			[/class="copy-link" data-url="https:\/\/github.com\/owner\/repo\/pull\/7#issuecomment-5" title="Copy a link to this comment on GitHub"/.test(linked), (linked.match(/class="copy-link"/g) || []).length],
			[true, 1],
		);
		check("a hidden comment shows only why, its text folded under it", /<details class="minimized" data-key="hidden-IC2"><summary>This comment was marked as off topic\. <span class="link">Show comment<\/span><\/summary><div class="body markdown collapsible" data-key="IC2"><p>Ship it<\/p><\/div><\/details>/.test(piece("IC2")), true);
		const reviewed = { ...base, canDismiss: true, reviewers: [{ login: "sam", state: "APPROVED", reviewId: "R1" }, { login: "kim", state: "CHANGES_REQUESTED", reviewId: "R2" }, { login: "lee", state: "COMMENTED", reviewId: "R3" }, { login: "ana2", state: "REQUESTED" }] };
		check("an approval or a request for changes can be dismissed; a comment or a request can't", [...overviewBody(reviewed, Date.now(), "", {}).matchAll(/data-dismiss="(\w+)"/g)].map((m) => m[1]), ["R1", "R2"]);
		check("without write access, or on a merged one, nothing can be dismissed", [/data-dismiss/.test(overviewBody({ ...reviewed, canDismiss: false }, Date.now(), "", {})), /data-dismiss/.test(overviewBody({ ...reviewed, state: "MERGED" }, Date.now(), "", {}))], [false, false]);
	}
	{
		// The overview's tab: each action, confirmed first where it can't be
		// undone or changes what can merge
		const fake = fakeVscode({ folders: ["/repo"] });
		const { vscode } = fake;
		const context = fakeContext({ globalStorage: storage });
		context.extensionUri = vscode.Uri.file("/ext");
		load(path.join(__dirname, ".."), vscode, {});
		const { Overviews } = require("../overview");
		let overview = { ...base };
		const done = [];
		const source = {
			repo: "owner/repo",
			overview: async () => ({ overview }),
			editComment: async (id, body) => (done.push(["edit", id, body]), {}),
			deleteComment: async (id) => (done.push(["delete", id]), {}),
			react: async (id, content, on) => (done.push(["react", id, content, on]), {}),
			convertToDraft: async (id) => (done.push(["draft", id]), {}),
			reopen: async (id) => (done.push(["reopen", id]), {}),
			assigneeChoices: async () => ({ users: [{ login: "ana" }, { login: "lee" }] }),
			setAssignees: async (number, change) => (done.push(["assignees", number, change]), {}),
		};
		let changed = 0;
		const overviews = new Overviews(context, () => source, () => "feature/cart", { login: () => "me", changed: () => changed++ });
		await overviews.open(7);
		await settle();
		const panel = fake.panels.find((p) => p.viewType === "pullRequests.overview");
		const last = (type) => panel.posted.filter((m) => m.type === type).at(-1);

		await panel.receive({ type: "editComment", id: "IC1", body: "Looks fine" });
		await settle();
		check("saving a comment unchanged sends nothing", [done, last("commentActed")], [[], { type: "commentActed", id: "IC1", kind: "editComment", error: null }]);
		await panel.receive({ type: "editComment", id: "IC1", body: "   " });
		await settle();
		check("an empty comment isn't saved", [done, last("commentActed").error], [[], "A comment needs some text"]);
		await panel.receive({ type: "editComment", id: "IC2", body: "Changed" });
		await settle();
		check("a comment you can't change isn't sent", [done, last("commentActed").error], [[], "you can't change this comment"]);
		await panel.receive({ type: "editComment", id: "IC1", body: "Looks good" });
		await settle();
		check("your comment's new text is saved, then the page is drawn again", [done, last("commentActed").error, fake.status.at(-1)], [[["edit", "IC1", "Looks good"]], undefined, "Comment saved"]);
		done.length = 0;

		const toldBefore = fake.messages.length;
		await panel.receive({ type: "deleteComment", id: "IC1" });
		await settle();
		check("Delete deletes the comment with no question asked", [done, fake.status.at(-1), fake.messages.length - toldBefore], [[["delete", "IC1"]], "Comment deleted", 0]);
		done.length = 0;

		{
			const reply = { kind: "comment", id: "PRRC_2", author: "me", body: "Fixed", bodyHtml: "<p>Fixed</p>", at: iso(1), reactions: [], canEdit: true, canDelete: true };
			const first = { kind: "comment", id: "PRRC_1", author: "sam", body: "Typo", bodyHtml: "<p>Typo</p>", at: iso(2), reactions: [], path: "a.js", replies: [reply] };
			const kept = overview;
			overview = { ...base, timeline: [{ kind: "review", id: "R1", author: "sam", state: "COMMENTED", body: "", bodyHtml: "", at: iso(2), reactions: [], comments: [first] }] };
			await panel.receive({ type: "retry" });
			await settle();
			await panel.receive({ type: "editComment", id: "PRRC_2", body: "Fixed it" });
			await settle();
			await panel.receive({ type: "deleteComment", id: "PRRC_2" });
			await settle();
			check("a reply in a review comment's conversation can be edited and deleted from the overview", done, [["edit", "PRRC_2", "Fixed it"], ["delete", "PRRC_2"]]);
			done.length = 0;
			overview = kept;
			await panel.receive({ type: "retry" });
			await settle();
		}

		await panel.receive({ type: "react", subject: "IC2", content: "ROCKET", add: true });
		await settle();
		check("a reaction picked is added to that comment", [done, last("commentActed")], [[["react", "IC2", "ROCKET", true]], { type: "commentActed", subject: "IC2", kind: "react", error: undefined }]);
		done.length = 0;
		await panel.receive({ type: "react", subject: "PR7", content: "HEART", add: false });
		await settle();
		check("your reaction on the description is taken off it", done, [["react", "PR7", "HEART", false]]);
		done.length = 0;
		await panel.receive({ type: "react", subject: "PR7", content: "BANANA", add: true });
		await settle();
		check("a reaction GitHub doesn't have isn't sent", [done, last("commentActed").error], [[], "unknown reaction"]);

		const asked = fake.messages.length;
		await panel.receive({ type: "convertToDraft" });
		await settle();
		check("Convert to draft asks nothing and makes it a draft", [fake.messages.length - asked, done, fake.status.at(-1), last("acted")], [0, [["draft", "PR7"]], "#7 is a draft", { type: "acted" }]);
		done.length = 0;

		await panel.receive({ type: "reopen" });
		await settle();
		check("an open one isn't reopened", [done, last("acted").error], [[], "it isn't closed"]);
		overview = { ...base, state: "CLOSED" };
		await panel.receive({ type: "refresh" });
		await overviews.open(7);
		await settle();
		await panel.receive({ type: "reopen" });
		await settle();
		check("a closed one is reopened at once", [done, fake.status.at(-1)], [[["reopen", "PR7"]], "#7 is open again"]);
		done.length = 0;
		overview = { ...base };
		await overviews.open(7);
		await settle();

		fake.answers.push([{ label: "lee" }]);
		await panel.receive({ type: "editAssignees" });
		await settle();
		check("picking lee alone assigns lee and unassigns ana, and the answer goes to the side column", [done, last("acted")], [[["assignees", 7, { add: ["lee"], remove: ["ana"] }]], { type: "acted", side: true }]);
		done.length = 0;
		fake.answers.push([{ label: "ana" }]);
		await panel.receive({ type: "editAssignees" });
		await settle();
		check("picking who's already assigned changes nothing", [done, last("acted").error], [[], null]);
		done.length = 0;

		overview = { ...base, canDismiss: true, reviewers: [{ login: "sam", state: "APPROVED", reviewId: "R1" }], timeline: [{ ...mine, canMinimize: true }, { ...theirs, canMinimize: false, minimized: "spam" }] };
		source.minimize = async (id, reason) => (done.push(["hide", id, reason]), {});
		source.unminimize = async (id) => (done.push(["unhide", id]), {});
		source.dismissReview = async (id, message) => (done.push(["dismiss", id, message]), {});
		await overviews.open(7);
		await settle();
		await panel.receive({ type: "minimize", id: "IC1" });
		await settle();
		check("Hide asks why, and nothing is sent without a reason", [fake.messages.at(-1).items.map((i) => i.reason), done, last("commentActed").error], [["SPAM", "ABUSE", "OFF_TOPIC", "OUTDATED", "DUPLICATE", "RESOLVED"], [], null]);
		fake.answers.push({ label: "Outdated", reason: "OUTDATED" });
		await panel.receive({ type: "minimize", id: "IC1" });
		await settle();
		check("with a reason picked, the comment is hidden for it", [done, fake.status.at(-1)], [[["hide", "IC1", "OUTDATED"]], "Comment hidden"]);
		done.length = 0;
		await panel.receive({ type: "unminimize", id: "IC2" });
		await settle();
		check("a comment you can't show again isn't sent", [done, last("commentActed").error], [[], "you can't show this comment"]);

		await panel.receive({ type: "copyLink", url: "https://github.com/owner/repo/pull/7#issuecomment-5" });
		await panel.receive({ type: "copyLink", url: "command:workbench.action.quit" });
		await settle();
		check("Copy link puts the comment's GitHub address on the clipboard and says so, and copies nothing else", [fake.clipboardText, fake.status.at(-1)], ["https://github.com/owner/repo/pull/7#issuecomment-5", "Link copied"]);

		await panel.receive({ type: "dismissReview", review: "R1" });
		await settle();
		check("Dismiss asks why, and nothing is sent without an answer", [done, last("acted")], [[], { type: "acted", error: null, side: true }]);
		fake.answers.push("   ");
		await panel.receive({ type: "dismissReview", review: "R1" });
		await settle();
		check("an empty reason isn't sent", [done, last("acted").error], [[], "A reason is needed to dismiss a review"]);
		fake.answers.push("The total changed since");
		await panel.receive({ type: "dismissReview", review: "R1" });
		await settle();
		check("with a reason, sam's review is dismissed", [done, fake.status.at(-1)], [[["dismiss", "R1", "The total changed since"]], "sam's review dismissed"]);
		void changed;
	}
	fs.rmSync(storageRoot, { recursive: true, force: true });
	check.done();
})();
