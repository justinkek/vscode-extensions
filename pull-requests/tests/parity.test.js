// Checks the overview's title and description editing, auto-merge, Update
// branch, re-requesting a review and a failed check's log, against a
// stand-in for VS Code and gh.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pull-requests-parity."));
const storage = path.join(storageRoot, "justinkek.pull-requests");
fs.mkdirSync(storage);
fs.watch = () => ({ close() {} });

const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000).toISOString();

// The overview's pull request, as overviewOf() gives it: open, by ana, its
// checks running, sam who approved, lee asked, and you able to change it
const base = {
	id: "PR7",
	number: 7,
	title: "Checkout total",
	url: "https://github.com/owner/repo/pull/7",
	state: "OPEN",
	conflict: false,
	created: iso(48),
	checksState: "PENDING",
	reviewDecision: "REVIEW_REQUIRED",
	mergeState: "BLOCKED",
	methods: ["SQUASH", "MERGE"],
	headRefId: "REF7",
	author: "ana",
	base: "main",
	head: "feature/cart",
	body: "Totals the cart",
	bodyHtml: "<p>Totals the cart</p>",
	canEdit: true,
	canUpdateBranch: true,
	canAutoMerge: true,
	canStopAutoMerge: false,
	labels: [],
	reviewers: [
		{ login: "sam", state: "APPROVED" },
		{ login: "lee", state: "REQUESTED" },
		{ login: "qa", state: "COMMENTED", team: "qa" },
		{ login: "me", state: "COMMENTED" },
	],
	checks: [
		{ name: "tests", state: "fail", url: "https://github.com/owner/repo/actions/runs/42/job/1", conclusion: "Failed", title: "", summary: "", runId: 42 },
		{ name: "deploy", state: "fail", url: "https://ci.example/9", conclusion: "Failed", title: "", summary: "", runId: undefined },
	],
	timeline: [],
	comments: [],
};

(async () => {
	{
		// The GitHub source's new calls, against a stand-in for gh
		const { githubSource, overviewOf, tidyLog } = require("../source-github");
		const calls = [];
		const run = async (command, args) => {
			calls.push([command, ...args]);
			if (command === "gh" && args[0] === "run") return { out: "tests\tRun npm test\t2026-01-02T03:04:05.1234567Z FAIL cart.test.js\ntests\tRun npm test\t2026-01-02T03:04:05.2Z   total is wrong\n" };
			return { out: "{}" };
		};
		const source = githubSource({ run, dir: "/repo", repo: "owner/repo" });
		const fields = (call) => call.filter((a, i) => call[i - 1] === "-f" && !a.startsWith("query=") && !a.startsWith("owner=") && !a.startsWith("name="));
		const query = (call) => (call.find((a) => a.startsWith("query=")) || "").replace(/\s+/g, " ");
		await source.edit("PR7", { title: "Cart total", body: "Sums it" });
		check("Edit saves the title and description through GitHub's updatePullRequest", [/updatePullRequest\(input: \{ pullRequestId: \$id, title: \$title, body: \$body \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=PR7", "title=Cart total", "body=Sums it"]]);
		await source.currentText("PR7");
		check("what GitHub has now is read by the pull request's or comment's id", [/node\(id: \$id\) \{ \.\.\. on PullRequest \{ title body \} \.\.\. on IssueComment \{ body \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=PR7"]]);
		await source.enableAutoMerge("PR7", "SQUASH");
		check("Enable auto-merge asks GitHub to merge it with the method picked", [/enablePullRequestAutoMerge/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=PR7", "method=SQUASH"]]);
		await source.disableAutoMerge("PR7");
		check("Disable auto-merge turns it off", [/disablePullRequestAutoMerge/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=PR7"]]);
		await source.updateBranch("PR7");
		check("Update branch merges the base into its branch on GitHub", [/updatePullRequestBranch\(input: \{ pullRequestId: \$id, updateMethod: MERGE \}/.test(query(calls.at(-1))), fields(calls.at(-1))], [true, ["id=PR7"]]);
		const { log } = await source.failedLog(42);
		check("a failed run's log comes from gh run view --log-failed in the repository", calls.at(-1), ["gh", "run", "view", "42", "--log-failed", "-R", "owner/repo"]);
		check("the log is headed by its job and step, its lines without their times", log, "── tests › Run npm test ──\nFAIL cart.test.js\n  total is wrong");
		check("lines that aren't split by job and step stay as they are", tidyLog("no tabs here\n\n"), "no tabs here");
		const node = { id: "PR7", number: 7, state: "OPEN", body: "Raw **text**", viewerCanUpdate: true, viewerCanUpdateBranch: true, viewerCanEnableAutoMerge: false, viewerCanDisableAutoMerge: true, autoMergeRequest: { mergeMethod: "SQUASH", enabledBy: { login: "sam" } } };
		const o = overviewOf(node);
		check(
			"the overview keeps its description's text and what you can change",
			[o.body, o.canEdit, o.canUpdateBranch, o.canAutoMerge, o.canStopAutoMerge, o.autoMerge],
			["Raw **text**", true, true, false, true, { by: "sam", method: "SQUASH" }],
		);
		check("with no auto-merge set, it has none", overviewOf({ id: "PR7", state: "OPEN" }).autoMerge, undefined);
	}
	{
		// The page's HTML
		const fake = fakeVscode({ folders: ["/repo"] });
		const context = fakeContext({ globalStorage: storage });
		context.extensionUri = fake.vscode.Uri.file("/ext");
		load(path.join(__dirname, ".."), fake.vscode, {});
		const { overviewBody } = require("../overview");
		const html = overviewBody(base, Date.now(), "feature/cart", { login: "me" });
		check("an open one you can change has Edit beside its title and a hidden form with its title and description", [/class="edit-title"/.test(html), /<form id="editForm" hidden>/.test(html), /id="editTitle"[^>]*value="Checkout total"/.test(html), /<textarea id="editBody"[^>]*>Totals the cart<\/textarea>/.test(html)], [true, true, true, true]);
		check("one you can't change, or a merged one, has no Edit", [/edit-title/.test(overviewBody({ ...base, canEdit: false }, Date.now(), "", {})), /edit-title/.test(overviewBody({ ...base, state: "MERGED" }, Date.now(), "", {}))], [false, false]);
		check("waiting on checks and a review, its merge box offers Enable auto-merge", /data-act="enableAutoMerge"/.test(html), true);
		check("ready to merge, or with conflicts, it doesn't", [/enableAutoMerge/.test(overviewBody({ ...base, mergeState: "CLEAN", checksState: "SUCCESS", reviewDecision: "APPROVED" }, Date.now(), "", {})), /enableAutoMerge/.test(overviewBody({ ...base, conflict: true }, Date.now(), "", {}))], [false, false]);
		const on = overviewBody({ ...base, autoMerge: { by: "sam", method: "SQUASH" }, canStopAutoMerge: true }, Date.now(), "", {});
		check("with auto-merge on, the merge box says who set it and how, and offers Disable auto-merge", [/Auto-merge is on, set by sam: it will squash and merge once its requirements are met/.test(on), /data-act="disableAutoMerge"/.test(on), /data-act="enableAutoMerge"/.test(on)], [true, true, false]);
		check("behind its base, the merge box says so and offers Update branch", [/This branch is out-of-date with main/.test(html), /data-act="updateBranch"/.test(html)], [true, true]);
		check("up to date, it offers no Update branch", /updateBranch/.test(overviewBody({ ...base, canUpdateBranch: false }, Date.now(), "", {})), false);
		const asked = [...html.matchAll(/data-rerequest="([^"]+)"/g)].map((m) => m[1]);
		check("↻ asks again someone who reviewed: not one still asked, a team, the author or you", asked, ["sam"]);
		const row = (name) => html.slice(html.indexOf(`data-key="check:${name}"`), html.indexOf("</details>", html.indexOf(`data-key="check:${name}"`)));
		check("a failed GitHub Actions check offers its failed steps' log; another app's doesn't", [/data-log="42"/.test(row("tests")), /data-log/.test(row("deploy"))], [true, false]);
		check("a merged one's failed check still offers its log, without Re-run", [/data-log="42"/.test(overviewBody({ ...base, state: "MERGED" }, Date.now(), "", {})), /data-rerun/.test(overviewBody({ ...base, state: "MERGED" }, Date.now(), "", {}))], [true, false]);
	}
	{
		// The overview's tab: each action, confirmed first where it changes
		// the branch or merges it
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
			edit: async (id, change) => (done.push(["edit", id, change]), {}),
			enableAutoMerge: async (id, method) => (done.push(["auto", id, method]), {}),
			disableAutoMerge: async (id) => (done.push(["stop", id]), {}),
			updateBranch: async (id) => (done.push(["update", id]), {}),
			setReviewers: async (number, change) => (done.push(["reviewers", number, change]), {}),
			failedLog: async (runId) => (done.push(["log", runId]), { log: "── tests › Run npm test ──\nFAIL cart.test.js" }),
		};
		let changed = 0;
		const overviews = new Overviews(context, () => source, () => "feature/cart", { login: () => "me", changed: () => changed++ });
		await overviews.open(7);
		await settle();
		const panel = fake.panels.find((p) => p.viewType === "pullRequests.overview");
		const last = (type) => panel.posted.filter((m) => m.type === type).at(-1);

		await panel.receive({ type: "editPullRequest", title: "  ", body: "" });
		await settle();
		check("saving with no title sends nothing and says a title is needed", [done, last("edited")], [[], { type: "edited", error: "A title is needed" }]);
		await panel.receive({ type: "editPullRequest", title: "Checkout total", body: "Totals the cart" });
		await settle();
		check("saving what's already there sends nothing", [done, last("edited")], [[], { type: "edited", error: null }]);
		await panel.receive({ type: "editPullRequest", title: "Cart total ", body: "Sums it" });
		await settle();
		check("a new title and description are saved, trimmed, then the page is drawn again", [done, last("edited"), fake.status.at(-1), changed], [[["edit", "PR7", { title: "Cart total", body: "Sums it" }]], { type: "edited", error: undefined }, "#7 saved", 1]);
		done.length = 0;

		await panel.receive({ type: "enableAutoMerge", method: "SQUASH" });
		await settle();
		check("Enable auto-merge asks first, and nothing is sent without a yes", [fake.messages.at(-1).text, fake.messages.at(-1).options.detail, fake.messages.at(-1).items, done, last("acted")], ["Enable auto-merge for #7?", "GitHub will squash and merge once its checks and reviews are met.", ["Enable Auto-Merge"], [], { type: "acted", error: null }]);
		fake.answers.push("Enable Auto-Merge");
		await panel.receive({ type: "enableAutoMerge", method: "SQUASH" });
		await settle();
		check("with a yes, it's turned on with the method picked", [done, last("acted"), fake.status.at(-1)], [[["auto", "PR7", "SQUASH"]], { type: "acted" }, "#7 will merge once it can"]);
		done.length = 0;
		await panel.receive({ type: "disableAutoMerge" });
		await settle();
		check("Disable auto-merge turns it off at once", [done, fake.status.at(-1)], [[["stop", "PR7"]], "#7 no longer merges by itself"]);
		done.length = 0;

		await panel.receive({ type: "updateBranch" });
		await settle();
		check("Update branch asks first, naming both branches", [fake.messages.at(-1).text, fake.messages.at(-1).options.detail, fake.messages.at(-1).items, done], ["Update feature/cart with the latest main?", "GitHub merges main into feature/cart, adding a merge commit. Pull it here afterwards.", ["Update Branch"], []]);
		fake.answers.push("Update Branch");
		await panel.receive({ type: "updateBranch" });
		await settle();
		check("with a yes, GitHub merges the base into the branch", [done, fake.status.at(-1)], [[["update", "PR7"]], "feature/cart is up to date with main"]);
		done.length = 0;

		const before = panel.posted.length;
		await panel.receive({ type: "resolveConflicts" });
		await settle();
		check("Resolve in VS Code reaches its handler, and the page gets an answer that gives its buttons back", [panel.posted.slice(before).some((m) => m.type === "acted"), done], [true, []]);

		await panel.receive({ type: "rerequest", login: "sam" });
		await settle();
		check("↻ asks sam to review again, and its answer goes to the side column", [done, last("acted"), fake.status.at(-1)], [[["reviewers", 7, { add: { users: ["sam"], teams: [] }, remove: { users: [], teams: [] } }]], { type: "acted", side: true }, "Asked sam to review again"]);
		done.length = 0;

		await panel.receive({ type: "log", runId: "42", name: "tests" });
		await settle();
		const shown = fake.shown.at(-1);
		const provider = fake.contentProviders.find((c) => c.scheme === "pullRequests-log");
		check("View failed log opens the log in a tab of its own, which can't be edited", [done, shown.uri.scheme, shown.uri.path, provider && (await provider.provider.provideTextDocumentContent(shown.uri))], [[["log", "42"]], "pullRequests-log", "/#7 tests.log", "── tests › Run npm test ──\nFAIL cart.test.js"]);
		done.length = 0;
		await provider.provider.provideTextDocumentContent(shown.uri);
		check("while the tab is open its log is kept", done, []);
		fake.fireClosed({ uri: shown.uri });
		const again = await provider.provider.provideTextDocumentContent(shown.uri);
		check("once closed it isn't, and the tab opened again, as after a reload, asks for it", [done, again], [[["log", "42"]], "── tests › Run npm test ──\nFAIL cart.test.js"]);
		source.failedLog = async () => ({ error: "run 42 is still in progress" });
		check("and says why when GitHub can't give it", await provider.provider.provideTextDocumentContent(shown.uri), "Couldn't load the log: run 42 is still in progress\n");
		await panel.receive({ type: "log", runId: "42", name: "tests" });
		await settle();
		check("a log GitHub can't give says why", fake.messages.at(-1).text, "Couldn't load the log of tests: run 42 is still in progress");
		void overview;
	}
	fs.rmSync(storageRoot, { recursive: true, force: true });
	check.done();
})();
