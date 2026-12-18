// Checks that a comment in your pending review can be edited, deleted and
// replied to from the overview as a submitted one can: what GitHub has now is
// read for a review comment too, and what REST can't find in a pending review
// goes through GraphQL. The extension's side against a stand-in for VS Code
// and for gh, which answers as GitHub does.
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewOf, githubSource } = require("../source-github");
const { Overviews } = require("../overview");

const at = new Date().toISOString();
const me = { login: "me", avatarUrl: "https://avatars/me" };
const comment = (id, databaseId, body, state) => ({ id, databaseId, url: `https://github.com/owner/repo/pull/7#discussion_r${databaseId}`, path: "a.js", body, bodyHTML: `<p>${body}</p>`, diffHunk: "@@ -1 +1 @@\n-a\n+b", createdAt: at, author: me, viewerCanUpdate: true, viewerCanDelete: true, pullRequestReview: { state } });
const review = (id, databaseId, state, c) => ({ __typename: "PullRequestReview", id, databaseId, url: "u", state, body: "", bodyHTML: "", submittedAt: state === "PENDING" ? null : at, createdAt: at, author: me, reactionGroups: [], comments: { totalCount: 1, nodes: [c] } });
const pending = comment("PRRC_pending", 11, "Old pending", "PENDING");
const submitted = comment("PRRC_submitted", 12, "Old submitted", "COMMENTED");
const thread = (id, c) => ({ id, isResolved: false, isOutdated: false, viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true, line: 1, startLine: null, diffSide: "RIGHT", resolvedBy: null, comments: { nodes: [c] } });
const node = {
	id: "PR_7",
	number: 7,
	title: "Cart",
	url: "https://github.com/owner/repo/pull/7",
	state: "OPEN",
	headRefName: "feature/cart",
	author: me,
	timelineItems: { pageInfo: { hasNextPage: false }, nodes: [review("PRR_sent", 2, "COMMENTED", submitted), review("PRR_pending", 1, "PENDING", pending)] },
	reviewThreads: { nodes: [thread("PRRT_submitted", submitted), thread("PRRT_pending", pending)] },
};

// gh as GitHub answers it: a query's fragment on a type the node isn't gives
// nothing of it, and REST finds no comment of a pending review
const texts = { PRRC_pending: "Old pending", PRRC_submitted: "Old submitted" };
const calls = [];
const run = async (command, args) => {
	calls.push(args);
	const query = (args.find((a) => a.startsWith("query=")) || "").replace(/\s+/g, " ");
	const field = (name) => (args.find((a) => a.startsWith(`${name}=`)) || "").slice(name.length + 1);
	if (args[1] === "graphql" && query.startsWith("query=query($id: ID!) { node(id: $id)")) {
		const id = field("id");
		return { out: JSON.stringify({ data: { node: query.includes("... on PullRequestReviewComment { body }") && id in texts ? { body: texts[id] } : {} } }), err: "" };
	}
	if (args[1] === "graphql") return { out: '{"data":{}}', err: "" };
	const pendingRest = args.some((a) => /pulls\/comments\/11$|pulls\/7\/comments\/11\/replies$/.test(a));
	if (pendingRest) return { out: "", err: args.includes("POST") ? "gh: Validation Failed (HTTP 422)" : "gh: Not Found (HTTP 404)" };
	return { out: "{}", err: "" };
};
const known = [
	["PR_7", { kind: "pull", number: 7 }],
	["PRRC_pending", { kind: "reviewComment", number: 7, db: 11 }],
	["PRRC_submitted", { kind: "reviewComment", number: 7, db: 12 }],
	["PRRT_pending", { kind: "thread", number: 7, db: 11 }],
	["PRRT_submitted", { kind: "thread", number: 7, db: 12 }],
];
const source = Object.assign(githubSource({ run, dir: "/repo", repo: "owner/repo", known }), { overview: async () => ({ overview: overviewOf(node) }) });

(async () => {
	const context = Object.assign(fakeContext(), { extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file("/data") });
	await new Overviews(context, () => source, () => "feature/cart", {}).open(7, "Cart");
	await settle();
	const panel = fake.panels.filter((p) => p.viewType === "pullRequests.overview").pop();
	const told = async (msg, type) => {
		const before = panel.posted.length;
		calls.length = 0;
		await panel.receive({ ...msg, send: "s1" });
		await settle();
		return panel.posted.slice(before).filter((m) => m.type === type).pop() || {};
	};
	const graphqlMutation = (name) => calls.some((args) => args[1] === "graphql" && args.some((a) => a.includes(name)));
	const restCall = (method, endpoint) => calls.some((args) => args.includes(method) && args.includes(`repos/owner/repo/${endpoint}`));

	const editPending = await told({ type: "editComment", id: "PRRC_pending", body: "New pending" }, "commentActed");
	check("a comment of your pending review is saved, through GraphQL once REST can't find it", [editPending.error, graphqlMutation("updatePullRequestReviewComment"), calls.some((args) => args.includes("body=New pending"))], [undefined, true, true]);

	const editSubmitted = await told({ type: "editComment", id: "PRRC_submitted", body: "New submitted" }, "commentActed");
	check("a submitted review comment is still saved through REST", [editSubmitted.error, restCall("PATCH", "pulls/comments/12"), graphqlMutation("updatePullRequestReviewComment")], [undefined, true, false]);

	texts.PRRC_pending = "Changed on GitHub";
	const asks = [];
	fake.vscode.window.showWarningMessage = async (question) => (asks.push(question), undefined);
	const clash = await told({ type: "editComment", id: "PRRC_pending", body: "Mine", base: { body: "Old pending" } }, "commentActed");
	check("a pending comment changed on GitHub meanwhile is asked about, not overwritten", [asks, clash.error], [["Overwrite the comment on GitHub?"], "Not saved: the comment changed on GitHub after you started editing"]);

	const deleted = await told({ type: "deleteComment", id: "PRRC_pending" }, "commentActed");
	check("a comment of your pending review is deleted", [deleted.error, graphqlMutation("deletePullRequestReviewComment")], [undefined, true]);

	const replied = await told({ type: "replyThread", thread: "PRRT_pending", body: "And this" }, "threadActed");
	check("a reply in a conversation of your pending review goes into the review", [replied.error, graphqlMutation("addPullRequestReviewThreadReply")], [undefined, true]);
	check.done();
})();
