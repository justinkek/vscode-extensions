// Checks that the overview's Reviewers column shows each reviewer's review as
// GitHub counts it: a later comment doesn't replace an approval or a request
// for changes, which can still be dismissed; against a stand-in for VS Code.
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewOf, QUERIES } = require("../source-github");
const { overviewBody } = require("../overview");

const review = (id, login, state) => ({ id, databaseId: Number(id.slice(1)), author: { login, avatarUrl: "" }, state, submittedAt: "2026-11-19T10:00:00Z" });
const node = {
	id: "P",
	number: 7,
	title: "Fix",
	state: "OPEN",
	baseRepository: { viewerPermission: "WRITE" },
	latestReviews: { nodes: [review("R3", "me", "COMMENTED"), review("R4", "sam", "COMMENTED"), review("R5", "kim", "APPROVED"), review("R6", "lee", "DISMISSED")] },
	latestOpinionatedReviews: { nodes: [review("R1", "me", "CHANGES_REQUESTED"), review("R5", "kim", "APPROVED"), review("R2", "lee", "DISMISSED")] },
	reviewRequests: { nodes: [] },
};
const o = overviewOf(node);
const states = Object.fromEntries(o.reviewers.map((r) => [r.login, [r.state, r.reviewId]]));
check(
	"a comment after a request for changes still shows the request, with that review's id; a comment alone shows commented; a dismissed one stays dismissed",
	states,
	{ me: ["CHANGES_REQUESTED", "R1"], sam: ["COMMENTED", "R4"], kim: ["APPROVED", "R5"], lee: ["DISMISSED", "R6"] },
);
check("the overview asks GitHub for the opinionated reviews", /latestOpinionatedReviews\(first: 20\) \{ nodes \{ id databaseId author \{ login avatarUrl \} state submittedAt \} \}/.test(QUERIES.OVERVIEW), true);
const html = overviewBody({ ...o, checks: [], timeline: [], labels: [], assignees: [], issues: [] }, Date.now(), "", { login: "me" });
check("your own standing request for changes reads requested changes and can be dismissed", [/<span class="who"[^>]*>me<\/span><span class="[^"]*">requested changes<\/span>/.test(html), [...html.matchAll(/data-dismiss="(\w+)"/g)].map((m) => m[1])], [true, ["R1", "R5"]]);

// Asked again after reviewing: waiting to review, as GitHub shows it, with
// the earlier review beside it and still dismissable when it approved
const again = overviewOf({
	...node,
	reviewRequests: { nodes: [{ requestedReviewer: { login: "kim", avatarUrl: "" } }, { requestedReviewer: { login: "sam", avatarUrl: "" } }, { requestedReviewer: { login: "ann", avatarUrl: "" } }] },
});
check(
	"a reviewer asked again is waiting to review, once, with their earlier review as previous; someone never reviewed is just waiting",
	again.reviewers.map((r) => [r.login, r.state, r.previous || ""]),
	[
		["me", "CHANGES_REQUESTED", ""],
		["sam", "REQUESTED", "COMMENTED"],
		["kim", "REQUESTED", "APPROVED"],
		["lee", "DISMISSED", ""],
		["ann", "REQUESTED", ""],
	],
);
const againHtml = overviewBody({ ...again, checks: [], timeline: [], labels: [], assignees: [], issues: [] }, Date.now(), "", { login: "me" });
check(
	"the row reads review requested, previously approved, and keeps its dismiss button",
	[/<span class="who"[^>]*>kim<\/span><span class="pending">review requested<\/span><span class="muted"> · previously approved<\/span>/.test(againHtml), [...againHtml.matchAll(/data-dismiss="(\w+)"/g)].map((m) => m[1])],
	[true, ["R1", "R5"]],
);
check.done();
