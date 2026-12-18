// Checks the overview's deployments: each environment's latest deployment
// read from GitHub's GraphQL answer, drawn above the merge box as GitHub's
// page shows it, and the timeline's deployed rows with their state and
// address; against a stand-in for VS Code.
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const MINUTE = 60 * 1000;
const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * MINUTE).toISOString();

const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewOf } = require("../source-github");
const { overviewBody, timelineHtml, deploymentsHtml } = require("../overview");

const deployment = (environment, state, minutesAgo, extra = {}) => ({
	environment,
	createdAt: iso(minutesAgo + 1),
	creator: { login: "deploy-bot" },
	latestStatus: state ? { state, environmentUrl: `https://${environment}.example.test`, logUrl: `https://ci.example.test/${environment}`, createdAt: iso(minutesAgo) } : null,
	...extra,
});

// A pull request as GitHub's GraphQL API gives it: two deployments on its
// head commit, and older ones its timeline records
const node = {
	id: "PR9",
	number: 9,
	title: "Checkout total",
	url: "https://github.com/owner/repo/pull/9",
	state: "OPEN",
	headRefName: "feature/cart",
	baseRefName: "main",
	author: { login: "ana" },
	commits: {
		nodes: [
			{
				commit: {
					deployments: { nodes: [deployment("staging", "SUCCESS", 10), deployment("preview", "IN_PROGRESS", 2)] },
					statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [] } },
				},
			},
		],
	},
	timelineItems: {
		nodes: [
			{ __typename: "DeployedEvent", createdAt: iso(120), actor: { login: "deploy-bot" }, deployment: deployment("staging", "FAILURE", 120) },
			{ __typename: "DeployedEvent", createdAt: iso(90), actor: { login: "deploy-bot" }, deployment: deployment("qa", "INACTIVE", 90) },
		],
	},
};

const o = overviewOf(node);
check(
	"each environment's latest deployment, newest first: the head commit's beat the timeline's older ones",
	o.deployments.map((d) => [d.environment, d.state]),
	[
		["preview", "pending"],
		["staging", "success"],
		["qa", "inactive"],
	],
);
check(
	"a deployment keeps its address, log and who made it",
	[o.deployments[1].url, o.deployments[1].log, o.deployments[1].by],
	["https://staging.example.test", "https://ci.example.test/staging", "deploy-bot"],
);
check("a deployment with no status yet counts as in progress", overviewOf({ ...node, timelineItems: { nodes: [] }, commits: { nodes: [{ commit: { deployments: { nodes: [deployment("dev", null, 1)] } } }] } }).deployments.map((d) => d.state), ["pending"]);
check("with no deployments, there's none to show", overviewOf({ ...node, timelineItems: { nodes: [] }, commits: { nodes: [] } }).deployments, []);

const now = Date.now();
const box = deploymentsHtml(o, now);
check("one being deployed makes the line say so", /This branch is being deployed/.test(box), true);
check("the line opens to every environment", [/<details data-key="deployments">/.test(box), /Show environments \(3 environments\)/.test(box), (box.match(/<li /g) || []).length], [true, true, 3]);
check(
	"each environment's row has its state, when, by whom and View deployment",
	[/<b>staging<\/b> <span class="pass">Deployed<\/span>/.test(box), /10 minutes ago<\/time> by deploy-bot/.test(box), /href="https:\/\/staging\.example\.test">View deployment/.test(box), /href="https:\/\/ci\.example\.test\/staging">Log/.test(box)],
	[true, true, true, true],
);
const only = (state) => deploymentsHtml({ deployments: [{ environment: "staging", state, url: "", log: "", at: iso(5), by: "" }] }, now);
check(
	"the line says how they went: deployed, failed or inactive",
	[/successfully deployed/.test(only("success")), /a failed deployment/.test(only("failure")), /deployments are inactive/.test(only("inactive"))],
	[true, true, true],
);
check("no address, no View deployment", /View deployment/.test(only("success")), false);
check("no deployments, no box", deploymentsHtml({ deployments: [] }, now), "");

const body = overviewBody(o, now, "", {});
const at = (cls) => body.indexOf(`class="${cls}`);
check("the box sits between the review box and the merge box", [at("review") < at("deployments"), at("deployments") < at("merge")], [true, true]);
check("a merged one still shows where it was deployed", /class="deployments"/.test(overviewBody({ ...o, state: "MERGED" }, now, "", {})), true);

const rows = timelineHtml(o, now);
check(
	"the timeline's deployed rows say how it went and link to it",
	[/deployed to <b>staging<\/b> <span class="fail">failed<\/span> <a class="view-deployment" href="https:\/\/staging\.example\.test">View deployment/.test(rows), /deployed to <b>qa<\/b> <span class="muted">inactive<\/span>/.test(rows)],
	[true, true],
);
check(
	"a deployed row GitHub gave no deployment for still reads as before",
	((row) => [/deployed to <b>prod<\/b>/.test(row), /view-deployment|class="(pass|fail|pending)"/.test(row)])(
		timelineHtml({ timeline: [{ kind: "event", event: "DeployedEvent", actor: "ana", at: iso(3), environment: "prod" }] }, now),
	),
	[true, false],
);

check.done();
