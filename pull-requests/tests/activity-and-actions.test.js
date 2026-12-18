// Checks the This Pull Request view's new-comment badge and its notices of
// new reviews, and the overview's checks, Re-run failed jobs, and reviewer
// and label pickers, against a stand-in for VS Code, git and gh.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");
const { restComments } = require("./rest-comments");

const check = checker();
const HOUR = 60 * 60 * 1000;
const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pull-requests-activity."));
const storage = path.join(storageRoot, "justinkek.pull-requests");
fs.mkdirSync(storage);
const seenPath = path.join(storageRoot, "justinkek.review-seen", "seen.json");
fs.watch = () => ({ close() {} });
global.fetch = async () => ({ ok: false, status: 404 });

// This branch's pull request, #7, as GitHub's GraphQL API lists it, with its
// latest reviews and comments
const pr = ({ reviews = [], comments = [] } = {}) => ({
	number: 7,
	title: "Checkout total",
	url: "https://github.com/owner/repo/pull/7",
	headRefName: "feature/cart",
	author: { login: "me" },
	isDraft: false,
	createdAt: iso(48),
	updatedAt: iso(1),
	reviewDecision: "",
	reviewRequests: { nodes: [] },
	latestReviews: { nodes: reviews },
	comments: { nodes: comments },
	commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
	files: { totalCount: 2, pageInfo: { hasNextPage: false }, nodes: [{ viewerViewedState: "UNVIEWED" }, { viewerViewedState: "UNVIEWED" }] },
});

// A window on /repo, on feature/cart, whose gh lists what list() gives
function start(list, globalState = {}) {
	const fake = fakeVscode({ folders: ["/repo"] });
	const { vscode } = fake;
	vscode.RelativePattern = class {};
	vscode.workspace.createFileSystemWatcher = () => ({ onDidChange: () => ({ dispose() {} }), onDidCreate: () => ({ dispose() {} }), dispose() {} });
	const page = () => ({
		visible: true,
		onDidChangeVisibility: () => ({ dispose() {} }),
		webview: { html: "", options: {}, cspSource: "vscode-resource:", posted: [], postMessage: async () => true, onDidReceiveMessage: () => ({ dispose() {} }), asWebviewUri: (uri) => vscode.Uri.parse(`webview:${uri.path}`) },
	});
	fake.listView = page();
	fake.currentView = page();
	fake.providers = {};
	vscode.window.registerWebviewViewProvider = (id, provider) => ((fake.providers[id] = provider), { dispose() {} });
	const child_process = {
		execFile(command, args, options, done) {
			const reply = (out) => setImmediate(() => done(null, out, ""));
			if (command === "git" && args.includes("get-url")) return reply("git@github.com:owner/repo.git\n");
			if (command === "git" && args.includes("--abbrev-ref")) return reply("feature/cart\n");
			if (command === "git" && args.includes("--absolute-git-dir")) return reply("/repo/.git\n");
			if (command === "gh" && args[1] === "user") return reply("me\n");
			const comments = command === "gh" && restComments(args, [list()]);
			if (comments) return reply(comments);
			const query = args.find((a) => a.startsWith("query=")) || "";
			if (command === "gh" && query.includes("pullRequests(states: OPEN")) return reply(JSON.stringify({ data: { repository: { pullRequests: { nodes: [list()] } } } }));
			reply(JSON.stringify({ data: {} }));
		},
	};
	const context = fakeContext({ globalState, globalStorage: storage });
	context.extensionUri = vscode.Uri.file("/ext");
	const extension = load(path.join(__dirname, ".."), vscode, { child_process });
	const activate = async () => {
		const tree = await extension.activate(context);
		fake.providers["pullRequests.list"].resolveWebviewView(fake.listView);
		fake.providers["pullRequests.block"].resolveWebviewView(fake.currentView);
		await settle(30);
		return tree;
	};
	return { fake, vscode, context, activate };
}

// The overview's pull request, as overviewOf() gives it, open and by ana,
// with a failed GitHub Actions check, a failed check of another app, sam who
// approved, lee and the qa team asked, and the cart label
const overview = {
	id: "PR7",
	number: 7,
	title: "Checkout total",
	url: "https://github.com/owner/repo/pull/7",
	state: "OPEN",
	conflict: false,
	created: iso(48),
	checksState: "FAILURE",
	reviewDecision: "",
	mergeState: "CLEAN",
	methods: ["SQUASH"],
	headRefId: "REF7",
	author: "ana",
	base: "main",
	head: "feature/cart",
	bodyHtml: "<p>Totals</p>",
	labels: [{ name: "cart", color: "0e8a16" }],
	reviewers: [
		{ login: "sam", state: "APPROVED" },
		{ login: "lee", state: "REQUESTED" },
		{ login: "qa", state: "REQUESTED", team: "qa" },
	],
	checks: [
		{ name: "tests", state: "fail", url: "https://github.com/owner/repo/actions/runs/42/job/1", conclusion: "Failed", title: "2 tests failed", summary: "cart.test.js: total is wrong", runId: 42 },
		{ name: "deploy", state: "fail", url: "https://ci.example/9", conclusion: "Failed", title: "", summary: "", runId: undefined },
		{ name: "lint", state: "pass", url: "", conclusion: "Succeeded", title: "", summary: "", runId: 43 },
	],
	comments: [],
};

(async () => {
	{
		// The GitHub source's new calls, against a stand-in for gh
		const { githubSource, overviewOf, summary, fromGraphql } = require("../source-github");
		const calls = [];
		const answers = {
			assignableUsers: { data: { repository: { assignableUsers: { nodes: [{ login: "ana" }, { login: "lee" }, { login: "kim" }] }, pullRequest: { suggestedReviewers: [{ reviewer: { login: "kim" } }] } } } },
			labels: { data: { repository: { labels: { nodes: [{ name: "cart", color: "0e8a16", description: "The cart" }, { name: "bug", color: "d73a4a", description: null }] } } } },
		};
		const run = async (command, args) => {
			calls.push([command, ...args].join(" "));
			const query = args.find((a) => a.startsWith("query=")) || "";
			if (query.includes("assignableUsers")) return { out: JSON.stringify(answers.assignableUsers) };
			if (query.includes("labels(first: 100)")) return { out: JSON.stringify(answers.labels) };
			if (args[1] === "orgs/owner/teams") return { out: "qa\nweb\n" };
			return { out: "" };
		};
		const source = githubSource({ run, dir: "/repo", repo: "owner/repo" });
		await source.rerunFailed(42);
		check("Re-run failed jobs runs gh run rerun with --failed in the repository", calls.pop(), "gh run rerun 42 --failed -R owner/repo");
		check(
			"who can review: those GitHub suggests first, then the people who can be assigned, and the owner's teams",
			await source.reviewerChoices(7),
			{ users: [{ login: "kim", suggested: true }, { login: "ana", suggested: false }, { login: "lee", suggested: false }], teams: ["qa", "web"] },
		);
		calls.length = 0;
		await source.setReviewers(7, { add: { users: ["kim"], teams: ["web"] }, remove: { users: ["lee"], teams: [] } });
		check(
			"new reviewers are asked, then the ones no longer asked taken off, through GitHub's requested reviewers",
			calls,
			[
				"gh api -X POST repos/owner/repo/pulls/7/requested_reviewers -f reviewers[]=kim -f team_reviewers[]=web",
				"gh api -X DELETE repos/owner/repo/pulls/7/requested_reviewers -f reviewers[]=lee",
			],
		);
		calls.length = 0;
		await source.setReviewers(7, { add: { users: [], teams: [] }, remove: { users: [], teams: [] } });
		check("with nobody added or taken off, gh isn't asked", calls, []);
		check("the repository's labels, with their descriptions", await source.labelChoices(), { labels: [{ name: "cart", color: "0e8a16", description: "The cart" }, { name: "bug", color: "d73a4a", description: "" }] });
		calls.length = 0;
		await source.setLabels(7, { add: ["cart", "bug"], remove: ["good first issue"] });
		check("labels ticked are put on, then those unticked taken off, and no others touched", calls, ["gh api -X POST repos/owner/repo/issues/7/labels -f labels[]=cart -f labels[]=bug", "gh api -X DELETE repos/owner/repo/issues/7/labels/good%20first%20issue"]);
		const node = {
			id: "PR7",
			number: 7,
			state: "OPEN",
			reviewRequests: { nodes: [{ requestedReviewer: { name: "QA", slug: "qa" } }] },
			commits: {
				nodes: [
					{
						commit: {
							statusCheckRollup: {
								state: "FAILURE",
								contexts: {
									nodes: [
										{ __typename: "CheckRun", name: "tests", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "u1", title: "2 failed", summary: "x".repeat(700), checkSuite: { app: { slug: "github-actions" }, workflowRun: { databaseId: 42 } } },
										{ __typename: "CheckRun", name: "deploy", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "u2", checkSuite: { app: { slug: "netlify" }, workflowRun: null } },
										{ __typename: "StatusContext", context: "ci/legacy", state: "SUCCESS", targetUrl: "u3", description: "Build passed" },
									],
								},
							},
						},
					},
				],
			},
		};
		const checks = overviewOf(node).checks.map(({ name, conclusion, title, summary: text, runId }) => [name, conclusion, title, text.length, runId]);
		check(
			"each check keeps what it concluded, its title and summary, cut short, and a GitHub Actions one its run",
			checks,
			[
				["tests", "Failed", "2 failed", 600, 42],
				["deploy", "Failed", "", 0, undefined],
				["ci/legacy", "Succeeded", "Build passed", 0, undefined],
			],
		);
		check("a team asked to review keeps its slug", overviewOf(node).reviewers, [{ login: "QA", avatar: undefined, state: "REQUESTED", team: "qa" }]);
		check(
			"the list keeps each pull request's latest reviews",
			summary(fromGraphql(pr({ reviews: [{ author: { login: "sam" }, state: "APPROVED", submittedAt: "2026-01-01T00:00:00Z" }] }))).reviews,
			[{ author: "sam", state: "APPROVED", at: "2026-01-01T00:00:00Z" }],
		);
	}
	{
		// The overview: its checks, Re-run failed jobs, and the pickers
		const { fake, vscode, context } = start(() => pr());
		const { Overviews, overviewBody } = require("../overview");
		const html = overviewBody(overview, Date.now(), "feature/cart", { login: "me" });
		const row = (name) => html.slice(html.indexOf(`data-key="check:${name}"`), html.indexOf("</details>", html.indexOf(`data-key="check:${name}"`)));
		check(
			"each check opens to what it concluded, its title and summary, and a link to it on GitHub",
			[/<summary><span class="mark" title="Failed">✗<\/span>tests<\/summary>/.test(row("tests")), /Failed <span class="muted">· 2 tests failed/.test(row("tests")), /cart\.test\.js: total is wrong/.test(row("tests")), /<a href="https:\/\/github.com\/owner\/repo\/actions\/runs\/42\/job\/1">Open on GitHub<\/a>/.test(row("tests"))],
			[true, true, true, true],
		);
		check(
			"Re-run failed jobs shows on a failed GitHub Actions check only",
			["tests", "deploy", "lint"].map((name) => /data-rerun="42"/.test(row(name)) || /data-rerun/.test(row(name))),
			[true, false, false],
		);
		check("an open one's Reviewers, Assignees and Labels have Edit; a merged one's don't", [[...html.matchAll(/data-edit="(\w+)"/g)].map((m) => m[1]), /data-edit/.test(overviewBody({ ...overview, state: "MERGED" }, Date.now(), "", {}))], [["reviewers", "assignees", "labels"], false]);
		const done = [];
		const source = {
			repo: "owner/repo",
			overview: async () => ({ overview }),
			rerunFailed: async (runId) => (done.push(["rerun", runId]), {}),
			reviewerChoices: async () => ({ users: [{ login: "kim", suggested: true }, { login: "ana", suggested: false }, { login: "sam", suggested: false }], teams: ["web"] }),
			setReviewers: async (number, change) => (done.push(["reviewers", number, change]), {}),
			labelChoices: async () => ({ labels: [{ name: "cart", description: "" }, { name: "bug", description: "Something's wrong" }] }),
			setLabels: async (number, names) => (done.push(["labels", number, names]), {}),
		};
		const overviews = new Overviews(context, () => source, () => "feature/cart", { login: () => "me" });
		await overviews.open(7);
		await settle();
		const panel = fake.panels.find((p) => p.viewType === "pullRequests.overview");
		const acted = () => panel.posted.filter((m) => m.type === "acted").at(-1);
		await panel.receive({ type: "rerun", runId: "42", name: "tests" });
		await settle();
		check("Re-run failed jobs asks first, and nothing runs when you don't say yes", [fake.messages.at(-1).text, fake.messages.at(-1).items, done, acted()], ["Re-run the failed jobs of tests?", ["Re-run"], [], { type: "acted", error: null, side: true }]);
		fake.answers.push("Re-run");
		await panel.receive({ type: "rerun", runId: "42", name: "tests" });
		await settle();
		check("once you say Re-run, that run's failed jobs run again", [done, acted(), fake.status.at(-1)], [[["rerun", "42"]], { type: "acted", side: true }, "Re-running the failed jobs of tests"]);
		done.length = 0;
		fake.answers.push(undefined);
		await panel.receive({ type: "editReviewers" });
		await settle();
		const picker = fake.messages.filter((m) => m.level === "quickPick").at(-1);
		check(
			"Edit beside Reviewers picks from those suggested, the people who can be assigned and the teams, those asked ticked, the author left out",
			[picker.options.canPickMany, picker.items.map((i) => [i.label, i.description, !!i.picked])],
			[
				true,
				[
					["lee", "", true],
					["kim", "suggested", false],
					["sam", "approved", false],
					["$(organization) qa", "team", true],
					["$(organization) web", "team", false],
				],
			],
		);
		check("closing the picker changes nothing", [done, acted()], [[], { type: "acted", error: null, side: true }]);
		fake.answers.push((items) => items.filter((i) => ["kim", "$(organization) qa"].includes(i.label)));
		await panel.receive({ type: "editReviewers" });
		await settle();
		check("kim and qa picked: kim is asked and lee no longer is, and qa stays", done, [["reviewers", 7, { add: { users: ["kim"], teams: [] }, remove: { users: ["lee"], teams: [] } }]]);
		done.length = 0;
		fake.answers.push((items) => items.filter((i) => i.picked));
		await panel.receive({ type: "editReviewers" });
		await settle();
		check("picking the same reviewers again sends nothing", done, []);
		fake.answers.push((items) => items.filter((i) => i.picked));
		await panel.receive({ type: "editLabels" });
		await settle();
		const labels = fake.messages.filter((m) => m.level === "quickPick").at(-1);
		check("Edit beside Labels picks from the repository's, its own ticked, and the same ones again send nothing", [labels.items.map((i) => [i.label, !!i.picked]), done], [[["cart", true], ["bug", false]], []]);
		fake.answers.push((items) => items.filter((i) => i.label === "bug"));
		await panel.receive({ type: "editLabels" });
		await settle();
		check("picking bug in place of cart puts bug on and takes cart off, and no label put on elsewhere", done, [["labels", 7, { add: ["bug"], remove: ["cart"] }]]);
		done.length = 0;
		source.labelChoices = async () => ({ labels: [{ name: "bug", description: "" }] });
		fake.answers.push((items) => items.filter((i) => i.picked || i.label === "bug"));
		await panel.receive({ type: "editLabels" });
		await settle();
		check("a label it has that isn't among those listed is ticked, and stays on", done, [["labels", 7, { add: ["bug"], remove: [] }]]);
		void vscode;
	}
	{
		// The badge: new comments on this branch's pull request, since you
		// last looked
		fs.mkdirSync(path.dirname(seenPath), { recursive: true });
		fs.writeFileSync(seenPath, JSON.stringify({ "owner/repo#7": { first: iso(10), threads: {} } }));
		const comments = [
			{ author: { login: "sam" }, createdAt: iso(2) },
			{ author: { login: "lee" }, createdAt: iso(1) },
			{ author: { login: "me" }, createdAt: iso(1) },
			{ author: { login: "sam" }, createdAt: iso(20) },
		];
		let reviews = [{ author: { login: "sam" }, state: "COMMENTED", submittedAt: iso(30) }];
		const { fake, activate } = start(() => pr({ comments, reviews }), { login: "me" });
		const tree = await activate();
		check(
			"the This Pull Request view's badge, which shows on its side bar icon, counts the comments others wrote since you last looked",
			fake.currentView.badge,
			{ value: 2, tooltip: "2 new comments on #7" },
		);
		check("the reviews there the first time this pull request is seen aren't told of", fake.messages.filter((m) => m.level === "info"), []);
		tree.opened(tree.current);
		check("opening the pull request clears the badge", fake.currentView.badge, undefined);
		// sam approves, lee asks for changes and you comment, then the list
		// is asked for again
		reviews = [
			{ author: { login: "sam" }, state: "APPROVED", submittedAt: iso(0.5) },
			{ author: { login: "lee" }, state: "CHANGES_REQUESTED", submittedAt: iso(0.4) },
			{ author: { login: "me" }, state: "COMMENTED", submittedAt: iso(0.3) },
		];
		fake.answers.push("Open Overview", undefined);
		await tree.refresh();
		await settle(30);
		check(
			"each new review someone else sent is told of once, with Open Overview",
			fake.messages.filter((m) => m.level === "info").map((m) => [m.text, m.items]),
			[
				["sam approved #7", ["Open Overview"]],
				["lee requested changes on #7", ["Open Overview"]],
			],
		);
		check("Open Overview opens its overview", fake.panels.filter((p) => p.viewType === "pullRequests.overview").length, 1);
		await tree.refresh();
		await settle(30);
		check("asking again tells of nothing already told", fake.messages.filter((m) => m.level === "info").length, 2);
	}
	fs.rmSync(storageRoot, { recursive: true, force: true });
	check.done();
})();
