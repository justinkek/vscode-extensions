// Checks that a cancelled, timed out or unstarted check counts as failed on
// the overview, the pull request list, the Actions page and the shared check
// states, as GitHub counts it; against a stand-in for VS Code.
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewOf, checksOf } = require("../source-github");
const { statusLine, overviewBody } = require("../overview");
const { stateOf } = require("../actions");
const { stateKey } = require("../../shared/check-states");

const run = (conclusion) => ({ __typename: "CheckRun", name: conclusion.toLowerCase(), status: "COMPLETED", conclusion, checkSuite: { app: { slug: "github-actions" }, workflowRun: { databaseId: 9 } } });
const pullRequest = (conclusion) =>
	overviewOf({
		number: 1,
		title: "Fix",
		state: "OPEN",
		mergeable: "MERGEABLE",
		mergeStateStatus: "BLOCKED",
		reviewDecision: "APPROVED",
		commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { nodes: [run("SUCCESS"), run(conclusion)] } } } }] },
	});
const plain = (html) => html.replace(/<[^>]+>/g, "");
const page = (o) => overviewBody({ ...o, timeline: [], reviewers: [], assignees: [], labels: [], issues: [], body: "", author: "ana", url: "u" }, Date.now(), "main", { open: true });

for (const conclusion of ["CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]) {
	const o = pullRequest(conclusion);
	check(`a ${conclusion} check's row is failed`, o.checks.map((c) => c.state), ["pass", "fail"]);
	check(`and the status line counts it failing`, plain(statusLine(o)).includes("1 failing check"), true);
	check(`and its row offers Re-run failed jobs`, /data-rerun="9"/.test(page(o)), true);
	check(`the pull request list calls a ${conclusion} check failing`, checksOf([{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "COMPLETED", conclusion }]), "failing");
	check(`the Actions page marks a ${conclusion.toLowerCase()} run failed`, stateOf({ status: "completed", conclusion: conclusion.toLowerCase() }), "fail");
	check(`the shared states read ${conclusion.toLowerCase()} as failed`, stateKey(conclusion.toLowerCase()), "fail");
}
check("a skipped check stays skipped", pullRequest("SKIPPED").checks[1].state, "skipped");

check.done();
