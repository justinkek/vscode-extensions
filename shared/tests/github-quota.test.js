// The extensions' GitHub queries stay cheap of the 5,000 points an hour
// GitHub allows, and the limit used up is told with when it resets, with
// nothing asked of GitHub again before then
const fs = require("fs");
const path = require("path");
const { fakeVscode, load } = require("../../test-support/fake-vscode");
fs.watch = () => ({ close() {} });
load(path.join(__dirname, "../../pull-requests"), fakeVscode());
const { queryCost } = require("../query-cost");
const limit = require("../github-limit");
const { QUERIES: PR_QUERIES, githubSource } = require("../../pull-requests/source-github");
const review = require("../review/review");

let failed = 0;
const check = (name, actual, expected) => {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (!ok) failed++;
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `\n  expected ${JSON.stringify(expected)}\n  got      ${JSON.stringify(actual)}`}`);
};

(async () => {
	// GitHub's own dry run said 101 for markdown-diff's review threads as they
	// were, a hundred threads of a hundred comments with their reactors
	check(
		"the cost is worked out as GitHub does",
		queryCost("query { a { threads(first: 100) { nodes { comments(first: 100) { nodes { reactors(first: 3) { nodes { login } } } } } } } }"),
		101,
	);
	check("a query with no connection costs a point", queryCost("query { viewer { login } }"), 1);

	const costs = Object.fromEntries(Object.entries(review.QUERIES).map(([name, query]) => [name, queryCost(query)]));
	check(
		"markdown-diff's review loads, asked on every page and editor that shows a pull request's file, cost at most 25 points",
		["THREADS", "PULL_BY_NUMBER", "PULL_BY_BRANCH"].map((name) => costs[name] <= 25),
		[true, true, true],
	);
	const dearest = Object.entries({ ...Object.fromEntries(Object.entries(PR_QUERIES).map(([k, q]) => [`pull-requests ${k}`, queryCost(q)])), ...Object.fromEntries(Object.entries(costs).map(([k, c]) => [`markdown-diff ${k}`, c])) })
		.filter(([, cost]) => cost > 25)
		.map(([name]) => name);
	check("no query costs more than 25 points", dearest, []);
	check("the pull requests list, asked on every coming back to the window, costs a point a page of 25", queryCost(PR_QUERIES.QUERY), 1);
	{
		// 30 open: a second page asked for the last 5
		const pages = [];
		const prs = Array.from({ length: 30 }, (_, i) => ({ number: i + 1, title: `#${i + 1}`, files: { totalCount: 0, nodes: [] } }));
		const run = async (command, args) => {
			if (args[1] !== "graphql") return { out: "[]" };
			const after = (args.find((a) => a.startsWith("page=")) || "").slice(5);
			pages.push(after || "first");
			const nodes = after ? prs.slice(25) : prs.slice(0, 25);
			return { out: JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: !after, endCursor: "c25" }, nodes } } } }) };
		};
		const { list } = await githubSource({ run, dir: "/repo", repo: "o/r" }).openPullRequests();
		check("past 25 open pull requests, the next page is asked for, so all of them are listed", [pages, list.length], [["first", "c25"], 30]);
	}

	// The limit used up, through a runner answering { err, out }
	const at = new Date(2026, 10, 16, 12, 45).getTime();
	const asked = [];
	const limited = async (command, args) => {
		asked.push(args.filter((a) => a !== "-i").slice(0, 2).join(" "));
		if (args[1] === "rate_limit") return { out: `${at / 1000}\n` };
		return { err: "gh: API rate limit already exceeded for user ID 1.", out: "" };
	};
	const realNow = Date.now;
	Date.now = () => at - 10 * 60000;
	limit.forget();
	const run = limit.guardRun(limited);
	const first = await run("gh", ["api", "graphql", "-f", "query=query { viewer { login } }"]);
	check("a call refused for the limit says when it resets", first.err.message, `GitHub's hourly API limit is used up until 16 Nov 2026, 12:45, so GitHub isn't asked again before then`);
	check("when, asked of gh api rate_limit, which the limit doesn't count", asked, ["api graphql", "api rate_limit"]);
	asked.length = 0;
	const again = await run("gh", ["api", "graphql", "-f", "query=query { viewer { login } }"]);
	check("until then, a GraphQL call is answered without asking GitHub", [asked, !!again.err], [[], true]);
	const rest = await run("gh", ["api", "repos/o/r/actions/runs"]);
	check("a call that isn't GraphQL still goes, as it has a limit of its own", asked, ["api repos/o/r/actions/runs"]);
	check("and its own error is left as it is", rest.err, "gh: API rate limit already exceeded for user ID 1.");
	asked.length = 0;
	Date.now = () => at + 1000;
	await run("gh", ["api", "graphql", "-f", "query=query { viewer { login } }"]);
	check("once the limit resets, GitHub is asked again", asked[0], "api graphql");

	// The pull-requests source: the overview's error is the reset's
	limit.forget();
	Date.now = () => at - 10 * 60000;
	asked.length = 0;
	const source = githubSource({ run: limited, dir: "/repo", repo: "o/r" });
	const overview = await source.overview(7);
	check("a pull request's overview refused for the limit says when it resets", /used up until/.test(overview.error), true);
	asked.length = 0;
	await source.close("PR_1");
	check("and closing it then doesn't ask GitHub", asked, []);

	// markdown-diff's review
	limit.forget();
	asked.length = 0;
	const textRun = async (args) => {
		asked.push(args.slice(0, 2).join(" "));
		if (args[1] === "rate_limit") return `${at / 1000}\n`;
		throw new Error("gh: API rate limit already exceeded for user ID 1.");
	};
	const loading = await review.loadReview(textRun, { owner: "o", repo: "r", number: 7 }).catch((err) => err.message);
	check("a review refused for the limit says when it resets", /used up until/.test(loading), true);
	asked.length = 0;
	await review.loadReview(textRun, { owner: "o", repo: "r", number: 7 }).catch(() => {});
	check("and loading it again then doesn't ask GitHub", asked, []);

	Date.now = realNow;
	limit.forget();

	// What's left, read from the answers already asked for
	{
		const reset = Date.now() + 30 * 60000;
		const query = limit.tracked(["api", "graphql", "-f", "query=query($n: Int!) { viewer { login } }", "-F", "n=1"]);
		check("a GraphQL query asks for what's left of its limit too, which costs nothing", query.args[3], "query=query($n: Int!) { rateLimit { remaining limit resetAt } viewer { login } }");
		query.read(JSON.stringify({ data: { rateLimit: { remaining: 4200, limit: 5000, resetAt: new Date(reset).toISOString() }, viewer: {} } }));
		check("and its answer's count is kept", limit.leftOf("graphql"), { remaining: 4200, limit: 5000, reset: Math.floor(reset / 1000) * 1000 + (reset % 1000) });
		const mutation = limit.tracked(["api", "graphql", "-f", "query=mutation { a }"]);
		check("a mutation, which can't ask, is left as it is", mutation.args, ["api", "graphql", "-f", "query=mutation { a }"]);
		const read = limit.tracked(["api", "repos/o/r/pulls/7/comments?per_page=100"]);
		check("a REST call is asked for its headers", read.args, ["api", "-i", "repos/o/r/pulls/7/comments?per_page=100"]);
		const body = read.read(`HTTP/2.0 200 OK\nX-Ratelimit-Limit: 5000\nX-Ratelimit-Remaining: 4900\nX-Ratelimit-Reset: ${Math.floor(reset / 1000)}\nX-Ratelimit-Resource: core\n\n[{"id":1}]`);
		check("and gets back only the body, the count kept", [body, limit.leftOf("core").remaining], ['[{"id":1}]', 4900]);
		check("a REST call whose output gh shapes itself is left as it is", limit.tracked(["api", "user", "-q", ".login"]).args, ["api", "user", "-q", ".login"]);
		check("with plenty left, refreshes nobody asked for still go", limit.quiet(), false);
		query.read(JSON.stringify({ data: { rateLimit: { remaining: 900, limit: 5000, resetAt: new Date(reset).toISOString() } } }));
		check("below 1,000 left, they wait", limit.quiet(), true);
		check("an older answer saying more is left doesn't undo it", (query.read(JSON.stringify({ data: { rateLimit: { remaining: 3000, limit: 5000, resetAt: new Date(reset).toISOString() } } })), limit.leftOf("graphql").remaining), 900);
		const realNow2 = Date.now;
		Date.now = () => reset + 1000;
		check("once the hour it was told for is over, it no longer counts", [limit.leftOf("graphql"), limit.quiet()], [undefined, false]);
		Date.now = realNow2;
		limit.forget();

		// Every window keeps the counts in one file
		const os = require("os");
		const storage = fs.mkdtempSync(path.join(os.tmpdir(), "limit-"));
		const context = { globalStorageUri: { fsPath: path.join(storage, "justinkek.pull-requests") } };
		limit.useLimitStore(context);
		limit.noteRateLimit(JSON.stringify({ resources: { graphql: { remaining: 800, limit: 5000, reset: Math.floor(reset / 1000) }, core: { remaining: 4000, limit: 5000, reset: Math.floor(reset / 1000) } } }));
		const file = path.join(storage, "justinkek.github-limit", "left.json");
		check("the counts are written to a file beside the extensions' storage", JSON.parse(fs.readFileSync(file, "utf8")).graphql.remaining, 800);
		limit.forget();
		check("another window, with nothing asked yet, reads them from it", (limit.useLimitStore(context), limit.leftOf("graphql").remaining), 800);
		const { limitText } = require("../../pull-requests/limit-item");
		check("the status bar says the average share used of GraphQL and REST, yellow when one is low", [limitText().text, limitText().state], ["$(github) GitHub 52% used", "low"]);
		check("its hover breaks it down and says when each resets", /GraphQL: 4,200 of 5,000 used \(84%\), 800 left, resets at .*\nREST: 1,000 of 5,000 used \(20%\), 4,000 left, resets at /.test(limitText().tooltip), true);
		limit.noteRateLimit(JSON.stringify({ resources: { graphql: { remaining: 0, limit: 5000, reset: Math.floor(reset / 1000) } } }));
		check("and red once one is used up, whatever the average", [limitText().text, limitText().state], ["$(github) GitHub 60% used", "used"]);
		limit.forget();
		check("with nothing known it shows a dash", limitText().text, "$(github) GitHub –");
		limit.noteRateLimit(JSON.stringify({ resources: { core: { remaining: 4750, limit: 5000, reset: Math.floor(reset / 1000) } } }));
		check("with only one known it shows that one's share", limitText().text, "$(github) GitHub 5% used");
		limit.forget();
		fs.rmSync(storage, { recursive: true, force: true });
		globalThis[Symbol.for("dotfiles.shared.githubLimit")].file = undefined;
	}

	// The pull requests' actions go over REST once the page named what REST needs
	{
		limit.forget();
		const reset = Date.now() + 30 * 60000;
		const calls = [];
		const node = {
			id: "PR_9",
			number: 9,
			headRefName: "topic",
			headRef: { id: "REF_9" },
			headRepository: { nameWithOwner: "o/r" },
			timelineItems: { nodes: [{ __typename: "IssueComment", id: "IC_1", databaseId: 101 }] },
			reviewThreads: { nodes: [{ id: "TH_1", comments: { nodes: [{ id: "RC_1", databaseId: 201 }] } }] },
			latestReviews: { nodes: [{ id: "PRR_1", databaseId: 301 }] },
		};
		const run = async (command, args) => {
			calls.push(args.join(" "));
			if (args[1] === "user") return { out: "me\n" };
			if (args[1] === "graphql" && /OVERVIEW|pullRequest\(number/.test(args[3])) return { out: JSON.stringify({ data: { repository: { pullRequest: node } } }) };
			if (/reactions\?content=/.test(args.join(" "))) return { out: JSON.stringify([{ id: 77, user: { login: "someone" } }, { id: 78, user: { login: "me" } }]) };
			return { out: "{}" };
		};
		const source = githubSource({ run, dir: "/repo", repo: "o/r" });
		await source.overview(9);
		calls.length = 0;
		await source.merge("PR_9", "SQUASH");
		await source.close("PR_9");
		await source.reopen("PR_9");
		await source.addComment("PR_9", "hi");
		await source.submitReview("PR_9", "APPROVE", "ok");
		await source.edit("PR_9", { title: "T", body: "B" });
		await source.updateBranch("PR_9");
		await source.deleteBranch("REF_9");
		await source.editComment("IC_1", "new");
		await source.deleteComment("IC_1");
		await source.replyToThread("TH_1", "yes");
		await source.dismissReview("PRR_1", "stale");
		await source.react("IC_1", "THUMBS_UP", true);
		await source.react("RC_1", "HEART", false);
		check(
			"merge, close, reopen, comments, reviews, edits, the branch, replies and reactions go over REST, sending GraphQL nothing",
			calls,
			[
				"api -X PUT repos/o/r/pulls/9/merge -f merge_method=squash",
				"api -X PATCH repos/o/r/pulls/9 -f state=closed",
				"api -X PATCH repos/o/r/pulls/9 -f state=open",
				"api -X POST repos/o/r/issues/9/comments -f body=hi",
				"api -X POST repos/o/r/pulls/9/reviews -f event=APPROVE -f body=ok",
				"api -X PATCH repos/o/r/pulls/9 -f title=T -f body=B",
				"api -X PUT repos/o/r/pulls/9/update-branch",
				"api -X DELETE repos/o/r/git/refs/heads/topic",
				"api -X PATCH repos/o/r/issues/comments/101 -f body=new",
				"api -X DELETE repos/o/r/issues/comments/101",
				"api -X POST repos/o/r/pulls/9/comments/201/replies -f body=yes",
				"api -X PUT repos/o/r/pulls/9/reviews/301/dismissals -f message=stale -f event=DISMISS",
				"api -X POST repos/o/r/issues/comments/101/reactions -f content=+1",
				"api repos/o/r/pulls/comments/201/reactions?content=heart&per_page=100",
				"api user -q .login",
				"api -X DELETE repos/o/r/pulls/comments/201/reactions/78",
			],
		);
		calls.length = 0;
		const unknown = await source.close("PR_OTHER");
		check("a pull request no page has named yet still closes, through GraphQL", [calls.length, /closePullRequest/.test(calls[0]), unknown], [1, true, {}]);
		limit.noteRateLimit(JSON.stringify({ resources: { graphql: { remaining: 0, limit: 5000, reset: Math.floor(reset / 1000) } } }));
		calls.length = 0;
		const closed = await source.close("PR_9");
		check("with GraphQL used up, closing still works, over REST", [closed, calls], [{}, ["api -X PATCH repos/o/r/pulls/9 -f state=closed"]]);
		const ready = await source.markReady("PR_9");
		const resolved = await source.resolveThread("TH_1", true);
		check(
			"what only GraphQL does says it needs GraphQL's limit and when it's back, asking nothing",
			[/^This needs GitHub's GraphQL limit, back at \d+ \w+ \d{4}, \d\d:\d\d$/.test(ready.error), resolved.error === ready.error, calls.length],
			[true, true, 1],
		);
		limit.forget();
	}
	process.exit(failed ? 1 : 0);
})();
