// Loads Pull Requests against a stand-in for VS Code, git and gh, and checks
// the page it draws from the cache and from gh, and what the page's messages
// and the right-click menu do.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, until, checker } = require("../../test-support/fake-vscode");
const { restComments } = require("./rest-comments");

const check = checker();
const HOUR = 60 * 60 * 1000;
const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
// The extension's storage folder inside a folder of the test's own, so the
// last-seen file kept beside it is the test's too
const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pull-requests."));
const storage = path.join(storageRoot, "justinkek.pull-requests");
fs.mkdirSync(storage);
const seenPath = path.join(storageRoot, "justinkek.review-seen", "seen.json");
// Folder watches are kept here and fired by the test, since how soon macOS
// reports a write varies with load and a test can't wait it out
const watches = [];
fs.watch = (folder, listener) => {
	const watch = { folder, listener, closed: false, close: () => (watch.closed = true) };
	watches.push(watch);
	return watch;
};
const changed = (folder) => Promise.all(watches.filter((w) => w.folder === folder && !w.closed).map((w) => w.listener("rename", "seen.json")));

// GitHub's pictures: alice's is there, everyone else's can't be fetched
const fetched = [];
global.fetch = async (url) => {
	fetched.push(url);
	if (!url.includes("/alice?")) return { ok: false, status: 404 };
	return { ok: true, headers: { get: () => "image/png" }, arrayBuffer: async () => Buffer.from("png") };
};

// A pull request as GitHub's GraphQL API gives it; `checks` is the rollup's
// state, `reviewers` the logins asked to review, `viewed` of `files` files
const pr = (number, { checks, reviewers = [], files = 4, viewed = 1, more, ...fields } = {}) => ({
	number,
	title: `Change ${number}`,
	url: `https://github.com/owner/repo/pull/${number}`,
	headRefName: `branch-${number}`,
	author: { login: "alice" },
	isDraft: false,
	createdAt: iso(48),
	updatedAt: iso(number),
	reviewDecision: "",
	reviewRequests: { nodes: reviewers.map((login) => ({ requestedReviewer: { login } })) },
	commits: { nodes: [{ commit: { statusCheckRollup: checks ? { state: checks } : null } }] },
	files: {
		totalCount: files,
		pageInfo: { hasNextPage: !!more, endCursor: more ? "c1" : null },
		nodes: Array.from({ length: Math.min(files, 100) }, (_, i) => ({ viewerViewedState: i < viewed ? "VIEWED" : "UNVIEWED" })),
	},
	...fields,
});

// A window on /repo, on `branch`, whose gh answers `list` (or fails with
// `fails`); `held` keeps gh's answer back until release() is called. The
// view is shown at once unless `hidden`.
// `merged` is the recently merged pull requests gh gives, `search(q)` what
// GitHub's search answers for q, as { nodes, delay, fails, held }, and `byNumber`
// each pull request asked for by its number.
function start({
	list = [],
	fails,
	branch = "main",
	globalState = {},
	held = false,
	login = "me",
	origin = "git@github.com:Owner/Repo.git",
	pages = {},
	appRoot,
	merged = [],
	search = () => ({}),
	byNumber = {},
	mergedTotal,
} = {}) {
	const fake = fakeVscode({ folders: ["/repo"], appRoot });
	const { vscode } = fake;
	const visibility = new vscode.EventEmitter();
	const received = new vscode.EventEmitter();
	// git's HEAD file, watched for the branch
	const head = new vscode.EventEmitter();
	vscode.RelativePattern = class {
		constructor(base, pattern) {
			Object.assign(this, { base, pattern });
		}
	};
	vscode.workspace.createFileSystemWatcher = (pattern) => {
		fake.watched = pattern;
		return { onDidChange: head.event, onDidCreate: () => ({ dispose() {} }), dispose() {} };
	};
	// The view's page, as VS Code hands it to the provider
	fake.view = {
		visible: true,
		show: (preserveFocus) => (fake.viewShown = { preserveFocus }),
		onDidChangeVisibility: visibility.event,
		webview: {
			html: "",
			options: {},
			cspSource: "vscode-resource:",
			posted: [],
			postMessage: async (msg) => (fake.view.webview.posted.push(msg), true),
			onDidReceiveMessage: received.event,
			asWebviewUri: (uri) => vscode.Uri.parse(`webview:${uri.path}`),
		},
	};
	// The This Pull Request view's page, shown by showCurrent()
	const currentReceived = new vscode.EventEmitter();
	fake.currentView = {
		visible: true,
		onDidChangeVisibility: new vscode.EventEmitter().event,
		webview: {
			html: "",
			options: {},
			cspSource: "vscode-resource:",
			posted: [],
			postMessage: async (msg) => (fake.currentView.webview.posted.push(msg), true),
			onDidReceiveMessage: currentReceived.event,
			asWebviewUri: (uri) => vscode.Uri.parse(`webview:${uri.path}`),
		},
	};
	fake.providers = {};
	vscode.window.registerWebviewViewProvider = (id, provider, options) => {
		fake.providers[id] = provider;
		if (id === "pullRequests.list") Object.assign(fake, { viewId: id, provider, providerOptions: options });
		return { dispose() {} };
	};
	fake.showCurrent = () => fake.providers["pullRequests.block"].resolveWebviewView(fake.currentView);
	fake.receiveCurrent = (msg) => currentReceived.fire(msg);
	fake.fireVisible = (visible) => ((fake.view.visible = visible), visibility.fire());
	// The page posting a message
	fake.receive = (msg) => received.fire(msg);
	// A checkout in the window: the branch changes and git rewrites HEAD
	fake.checkout = (name) => ((branch = name), head.fire({}));
	const calls = [];
	let release;
	const gate = held ? new Promise((r) => (release = r)) : Promise.resolve();
	const child_process = {
		execFile(command, args, options, done) {
			calls.push([command, ...args].join(" "));
			const reply = (out, err) => setImmediate(() => done(err ? Object.assign(new Error(err), {}) : null, out, err || ""));
			if (command === "git" && args.includes("get-url")) return reply(origin + "\n");
			if (command === "git" && args.includes("--abbrev-ref")) return reply(branch + "\n");
			if (command === "git" && args.includes("--absolute-git-dir")) return reply("/repo/.git\n");
			if (command === "gh" && args[0] === "api" && args[1] === "user") return reply(login + "\n");
			const comments = command === "gh" && restComments(args, typeof list === "function" ? list() : list);
			if (comments) return reply(comments);
			const query = args.find((a) => a.startsWith("query=")) || "";
			if (command === "gh" && query.includes("search(")) {
				const answer = search(args.find((a) => a.startsWith("q=")).slice(2)) || {};
				const send = () => {
					fake.searchAnswers = (fake.searchAnswers || 0) + 1;
					answer.fails ? reply("", answer.fails) : reply(JSON.stringify({ data: { search: { nodes: answer.nodes || [] } } }));
				};
				return void Promise.resolve(answer.held).then(() => setTimeout(send, answer.delay || 0));
			}
			if (command === "gh" && query.includes("states: [MERGED, CLOSED], first")) {
				const first = Number((args.find((a) => a.startsWith("first=")) || "first=100").slice(6));
				return reply(JSON.stringify({ data: { repository: { pullRequests: { nodes: merged.slice(0, first) } } } }));
			}
			// The overview page's actions over REST, recorded as method and path
			// with their fields, and answered as done
			if (command === "gh" && args[0] === "api" && args.includes("-X")) {
				const at = args.indexOf("-X");
				const call = `${args[at + 1]} ${args[at + 2]}`;
				fake.mutations = fake.mutations || [];
				fake.mutations.push([call, ...args.filter((a) => /^(body|event|merge_method|state|title|message|content)=/.test(a))]);
				if (call === "POST repos/owner/repo/issues/3/comments") fake.commented = args.find((a) => a.startsWith("body=")).slice(5);
				const fails = fake.mutationFails && fake.mutationFails[call];
				return fails ? reply("", fails) : reply("{}");
			}
			// The overview page's pull request, and a comment added to it
			// The merge and review boxes' calls, recorded and answered as done
			const mutation = ["mergePullRequest(", "closePullRequest(", "deleteRef(", "addPullRequestReview(", "markPullRequestReadyForReview(", "convertPullRequestToDraft("].find((m) => query.includes(m));
			if (command === "gh" && mutation) {
				fake.mutations = fake.mutations || [];
				fake.mutations.push([mutation.slice(0, -1), ...args.filter((a) => /^(id|method|event|body)=/.test(a))]);
				// A failure named for one pull request's id, or for every call
				const id = (args.find((a) => a.startsWith("id=")) || "").slice(3);
				const fails = fake.mutationFails && (fake.mutationFails[`${mutation.slice(0, -1)} ${id}`] || fake.mutationFails[mutation.slice(0, -1)]);
				return fails ? reply("", fails) : reply(JSON.stringify({ data: {} }));
			}
			if (command === "gh" && query.includes("bodyHTML")) {
				fake.overviewFetches = (fake.overviewFetches || 0) + 1;
				const number = Number(args.find((a) => a.startsWith("number=")).slice(7));
				const node = number === 3 ? overviewNode : mergedOverviewNode(number);
				return reply(JSON.stringify({ data: { repository: { pullRequest: node } } }));
			}
			if (command === "gh" && query.includes("addComment(")) {
				fake.commented = args.find((a) => a.startsWith("body=")).slice(5);
				return reply(JSON.stringify({ data: { addComment: { subject: { id: "PR3" } } } }));
			}
			if (command === "gh" && query.includes("pullRequest(number") && !query.includes("files(")) {
				const number = args.find((a) => a.startsWith("number=")).slice(7);
				return reply(JSON.stringify({ data: { repository: { pullRequest: byNumber[number] || null } } }));
			}
			if (command === "gh" && args[1] === "graphql" && args.some((a) => a.startsWith("number="))) {
				const number = args.find((a) => a.startsWith("number=")).slice(7);
				return reply(JSON.stringify({ data: { repository: { pullRequest: { files: pages[number] } } } }));
			}
			if (command === "gh" && args[1] === "graphql") {
				const nodes = () => (typeof list === "function" ? list() : list);
				return gate.then(() => (fails ? reply("", fails) : reply(JSON.stringify({ data: { repository: { pullRequests: { nodes: nodes() }, merged: mergedTotal === undefined ? undefined : { totalCount: mergedTotal } } } }))));
			}
			reply("");
		},
	};
	const context = fakeContext({ globalState, globalStorage: storage });
	context.extensionUri = vscode.Uri.file("/ext");
	const extension = load(path.join(__dirname, ".."), vscode, { child_process });
	const activate = async () => {
		const tree = await extension.activate(context);
		fake.provider.resolveWebviewView(fake.view);
		return tree;
	};
	return { fake, vscode, context, calls, activate, release: () => release() };
}

// The overview page's pull request, as GitHub's GraphQL API gives it
const overviewNode = {
	id: "PR3",
	number: 3,
	title: "Checkout total",
	url: "https://github.com/owner/repo/pull/3",
	state: "OPEN",
	isDraft: false,
	createdAt: "2026-01-01T00:00:00Z",
	mergeable: "MERGEABLE",
	mergeStateStatus: "CLEAN",
	reviewDecision: "APPROVED",
	headRef: { id: "REF3" },
	headRepository: { nameWithOwner: "owner/repo" },
	baseRepository: { squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: true },
	baseRefName: "main",
	headRefName: "feature/checkout",
	bodyHTML: "<p>Adds the <code>total</code></p>",
	author: { login: "ana", avatarUrl: "https://avatars/ana" },
	labels: { nodes: [{ name: "cart", color: "0e8a16" }] },
	latestReviews: { nodes: [{ author: { login: "sam" }, state: "APPROVED" }] },
	reviewRequests: { nodes: [{ requestedReviewer: { login: "lee" } }] },
	commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { nodes: [{ __typename: "CheckRun", name: "tests", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci/1" }] } } } }] },
	comments: { nodes: [{ id: "IC1", url: "https://github.com/owner/repo/pull/3#issuecomment-1", body: "Looks good", bodyHTML: "<p>Looks good</p>", createdAt: "2026-01-02T00:00:00Z", author: { login: "sam" } }] },
};

// Any other pull request's overview: a merged one, still showing a conflict
// GitHub reports, which a merged one leaves out
const mergedOverviewNode = (number) => ({
	...overviewNode,
	id: `PR${number}`,
	number,
	title: `Merged ${number}`,
	url: `https://github.com/owner/repo/pull/${number}`,
	state: "MERGED",
	mergedAt: "2026-01-03T00:00:00Z",
	mergeable: "CONFLICTING",
	headRefName: `merged-${number}`,
});

// A merged pull request as GitHub's GraphQL API gives it, merged `hoursAgo`
const mergedPr = (number, { hoursAgo = number, ...fields } = {}) => ({
	number,
	title: `Merged ${number}`,
	url: `https://github.com/owner/repo/pull/${number}`,
	headRefName: `merged-${number}`,
	state: "MERGED",
	createdAt: iso(200),
	updatedAt: iso(hoursAgo),
	mergedAt: iso(hoursAgo),
	closedAt: iso(hoursAgo),
	author: { login: "bob" },
	...fields,
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The page's latest list and message
const latest = (fake) => fake.view.webview.posted.filter((m) => m.type === "render").at(-1) || {};
// The message the page shows: the last one sent, or the one drawn into it
const pageMessage = (fake) => {
	const sent = fake.view.webview.posted.filter((m) => m.type === "render").at(-1);
	if (sent) return sent.message;
	const drawn = fake.view.webview.html.match(/<div id="message"[^>]*>([^<]*)/);
	return drawn && drawn[1].replace(/&#39;/g, "'");
};

// The list as text: each group's header, with its count when it has one,
// its blocks' titles, the line under each title, and a group's note in
// brackets
function rows(html) {
	const text = (s) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
	const out = [];
	const parts = html.matchAll(
		/<div class="loading" role="status" aria-label="([^"]*)">|<div class="pr skeleton"[^>]*>.*?<div class="line2">.*?<\/div><\/div>|<div class="header"[^>]*>.*?<span class="name">(.*?)<\/span>(?:<span class="count">(\d+)<\/span>)?<\/div>|<span class="title">(.*?)<\/span>|<div class="line2">(.*?)<\/div><\/div>|<div class="note">(.*?)<\/div>/g,
	);
	for (const m of parts) {
		if (m[1] !== undefined) out.push(`  (${text(m[1])})`);
		else if (m[0].startsWith('<div class="pr skeleton"')) out.push("  ░░░");
		else if (m[2] !== undefined) out.push(m[3] === undefined ? text(m[2]) : `${text(m[2])} (${m[3]})`);
		else if (m[4] !== undefined) out.push(`  ${text(m[4])}`);
		else if (m[5] !== undefined) out.push(`    ${[...m[5].matchAll(/<span class="(?:percent[^"]*|meta)">(.*?)<\/span>/g)].map((p) => text(p[1])).join(" · ")}`);
		else out.push(`  (${text(m[6])})`);
	}
	return out;
}

// One block's opening tag's attributes and its parts, by number
function block(html, number) {
	const start = html.indexOf(`data-number="${number}"`);
	const open = html.lastIndexOf("<div", start);
	const end = html.indexOf('<div class="pr', start);
	return html.slice(open, end === -1 ? undefined : end);
}

(async () => {
	{
		const cached = { at: iso(1), list: [{ number: 7, title: "Cached", url: "u", branch: "b", author: "bob", draft: false, created: iso(5), updated: iso(1), review: "", reviewers: [] }] };
		const { fake, activate, release } = start({ list: [pr(1)], held: true, globalState: { "pullRequests:owner/repo": cached } });
		await activate();
		await settle();
		check(
			"the page is drawn with the last list for the repository in it, while gh is asked again",
			[fake.viewId, rows(fake.view.webview.html), fake.view.description],
			["pullRequests.list", ["Ready (1)", "  #7: Cached", "    updated 1 hour ago · open 5 hours · bob", "Ready · Later (0)", "Draft (0)", "Draft · Later (0)", "Merged and closed"], "refreshing"],
		);
		release();
		await settle(30);
		check("then gh's answer is sent to the page in its place", [rows(latest(fake).html), fake.view.description], [
			["Ready (1)", "  #1: Change 1", "    25% · 1/4 viewed · updated 1 hour ago · open 2 days · alice", "Ready · Later (0)", "Draft (0)", "Draft · Later (0)", "Merged and closed"],
			"updated just now",
		]);
		const html = fake.view.webview.html;
		const nonce = html.match(/'nonce-([^']+)'/)[1];
		check(
			"the page allows only its own style, its own scripts with a fresh nonce, the key handling before the page's, and pictures put in the page",
			[
				/default-src 'none'; img-src vscode-resource: data:; style-src vscode-resource: 'nonce-[^']+'; script-src 'nonce-[^']+';/.test(html),
				html.includes(`<script nonce="${nonce}" src="webview:///ext/media/list-keys.js"></script><script nonce="${nonce}" src="webview:///ext/media/page.js">`),
				html.includes('href="webview:///ext/media/page.css"'),
				fake.view.webview.options.enableScripts,
				fake.view.webview.options.localResourceRoots.map((r) => r.fsPath || r.path),
			],
			[true, true, true, true, ["/ext/media"]],
		);
	}
	{
		const { fake, context, calls, activate } = start({
			branch: "branch-3",
			list: [
				pr(1, { isDraft: true, files: 0, viewed: 0 }),
				pr(2, { author: { login: "me" }, checks: "FAILURE", viewed: 4 }),
				pr(3, { reviewDecision: "APPROVED", checks: "SUCCESS", files: 3, viewed: 2, title: "<b>Fish & chips</b>" }),
				pr(4, { reviewers: ["me"], checks: "PENDING", viewed: 0 }),
			],
		});
		await activate();
		await settle(30);
		const graphql = calls.filter((c) => c.startsWith("gh api graphql"));
		check(
			"one GraphQL call for the list, of the open folder's repository, with each file's viewed state",
			[graphql.length, graphql[0].includes("-f owner=owner -f name=repo"), graphql[0].includes("viewerViewedState")],
			[1, true, true],
		);
		let html = latest(fake).html;
		check("blocks grouped into Ready and Draft, most recently updated first, the title escaped and this branch's marked ⎇", rows(html), [
			"Ready (3)",
			"  #2: Change 2",
			"    100% · 4/4 viewed · updated 2 hours ago · open 2 days · you",
			"  ⎇ #3: <b>Fish & chips</b>",
			"    66% · 2/3 viewed · updated 3 hours ago · open 2 days · alice · approved",
			"  #4: Change 4",
			"    0% · 0/4 viewed · updated 4 hours ago · open 2 days · alice",
			"Ready · Later (0)",
			"Draft (1)",
			"  #1: Change 1",
			"    updated 1 hour ago · open 2 days · alice",
			"Draft · Later (0)",
			"Merged and closed",
		]);
		const pageScript = fs.readFileSync(path.join(__dirname, "..", "media", "page.js"), "utf8");
		check(
			"a screen reader hears the list as a tree: each group a row that says whether it's open, each block a row under it that says whether it's selected",
			[
				html.includes('<div class="header" data-group="ready" role="treeitem" aria-level="1" aria-expanded="true">'),
				html.includes('<div class="header" data-group="merged" role="treeitem" aria-level="1" aria-expanded="false">'),
				html.includes('<div class="items" role="group">'),
				/<div class="pr[^"]*" data-number="3" role="treeitem" aria-level="2" aria-selected="false" aria-label="#3 &lt;b&gt;Fish &amp; chips&lt;\/b&gt;"/.test(html),
				/setAttribute\("aria-selected"/.test(pageScript) && /setAttribute\("aria-expanded"/.test(pageScript),
			],
			[true, true, true, true, true],
		);
		const classes = (n) => block(html, n).match(/^<div class="([^"]+)"/)[1];
		const bar = (n) => (block(html, n).match(/<svg class="bar (\w+)".*?<rect class="fill" width="([\d.]+)"/) || []).slice(1);
		const checks = (n) => (block(html, n).match(/<span class="checks (\w+)" title="[^"]+">(.)<\/span>/) || []).slice(1);
		check(
			"this branch's block is blue and a failing one marked, each bar is filled as far as viewed in its stage's colour, and the checks show at the end",
			[[2, 3, 4, 1].map(classes), [2, 3, 4, 1].map(bar), [2, 3, 4, 1].map(checks)],
			[
				["pr failing", "pr here", "pr", "pr"],
				[["done", "36.0"], ["partly", "23.8"], ["none", "0.0"], []],
				[["failing", "✗"], ["passed", "✓"], ["running", "●"], []],
			],
		);
		check(
			"a block carries what the right-click menu needs, its hover buttons, and a tooltip starting 'This branch' on this branch's",
			[
				block(html, 3).includes(`data-vscode-context="{&quot;webviewSection&quot;:&quot;pullRequest&quot;,&quot;number&quot;:3,&quot;draft&quot;:false,&quot;preventDefaultContextMenuItems&quot;:true}"`),
				[...block(html, 3).matchAll(/<button data-action="(\w+)" title="([^"]+)" aria-label="\2">/g)].map((m) => [m[1], m[2]]),
				block(html, 3).match(/title="([^"\n]*)\n/)[1],
				block(html, 4).includes('title="This branch'),
			],
			[true, [["open", "Open in Worktree"], ["openOnGitHub", "Open on GitHub"]], "This branch", false],
		);
		check(
			"an open block's tooltip has its whole title, branch, author, when it was opened and updated as a date and time, then its checks and how far viewed",
			block(html, 2)
				.match(/title="([^"]+)"/)[1]
				.split("\n")
				.map((line) => line.replace(/\d{1,2} \w{3} \d{4}, \d{2}:\d{2}/, "DATE")),
			["#2 Change 2", "Branch: branch-2", "Author: me", "Opened DATE (2 days ago)", "Updated DATE (2 hours ago)", "Checks failing", "4 of 4 files marked viewed by you"],
		);
		await settle(30);
		html = latest(fake).html;
		check(
			"the picture, drawn round from the file kept for it and fetched once, is put in the page; one that can't be fetched shows the plain icon",
			[
				block(html, 3).includes(`<img class="avatar" src="data:image/svg+xml;base64,${fs.readFileSync(path.join(storage, "avatars", "alice.svg")).toString("base64")}"`),
				block(html, 2).includes('<span class="avatar"><svg'),
				fs.readFileSync(path.join(storage, "avatars", "alice.svg"), "utf8").includes('<circle cx="8" cy="8" r="8"/>'),
				fetched.filter((u) => u.includes("/alice?")).length,
			],
			[true, true, true, 1],
		);
		check("the badge counts the pull requests waiting on your review", fake.view.badge.value, 1);
		check("the list is kept for the next window", context.globalState.get("pullRequests:owner/repo").list.map((p) => p.number), [1, 2, 3, 4]);
		fake.checkout("branch-4");
		await settle(30);
		html = latest(fake).html;
		check("a checkout in the window moves the mark to the new branch's pull request", [fake.watched.pattern, rows(html)[3], rows(html)[5], classes(4)], [
			"HEAD",
			"  #3: <b>Fish & chips</b>",
			"  ⎇ #4: Change 4",
			"pr here",
		]);
		fake.checkout("branch-2");
		await settle(30);
		html = latest(fake).html;
		check("failing checks keep their mark on this branch's pull request", classes(2), "pr here failing");
		await fake.receive({ type: "open", number: 3 });
		check("the page's Enter, double-click or button opens a pull request's worktree through Open Project", fake.executed.at(-1), [
			"openProject.openPullRequest",
			{ html_url: "https://github.com/owner/repo/pull/3" },
		]);
		check(
			"its block shows it's being opened while Open Project works, and stops once it's done",
			fake.view.webview.posted.filter((m) => m.type === "opening"),
			[
				{ type: "opening", number: 3 },
				{ type: "opening", number: undefined },
			],
		);
		await fake.receive({ type: "openOnGitHub", number: 3 });
		check("and its other button opens it on github.com", fake.opened, ["https://github.com/owner/repo/pull/3"]);
		await fake.run("pullRequests.open", { webviewSection: "pullRequest", number: 4, preventDefaultContextMenuItems: true });
		await fake.run("pullRequests.openOnGitHub", { webviewSection: "pullRequest", number: 4 });
		const menu = require("../package.json").contributes.menus["webview/context"];
		check(
			"the right-click menu has what GitHub's list had: Show Files and Commits on a merged or closed one in the list and Back on one in This Pull Request, Open in Worktree on an open one in the list and at its last commit on a merged one in either, Open Overview and to the side, Open on GitHub and Copy Link on every block, Open All Changes and Refresh on this branch's; each acts on the one it was opened on",
			[
				menu.filter((m) => !m.when.includes("pullRequests.overview")).map((m) => [m.command, m.when]),
				fake.executed.at(-1),
				fake.opened.at(-1),
			],
			[
				[
					["pullRequests.showMerged", "webviewId =~ /^pullRequests\\.(list|overlay)$/ && webviewSection =~ /^(mergedPullRequest|closedPullRequest)$/"],
					["pullRequests.backToBranch", "webviewId == 'pullRequests.block' && webviewSection =~ /^(mergedPullRequest|closedPullRequest)$/ && !pullRequests.viewingCheckedOut"],
					["pullRequests.openOverview", "webviewId == 'pullRequests.block' && webviewSection == 'pullRequest'"],
					["pullRequests.open", "webviewId =~ /^pullRequests\\.(list|overlay)$/ && webviewSection == 'pullRequest'"],
					["pullRequests.openMerged", "webviewId =~ /^pullRequests\\.(list|overlay|block)$/ && webviewSection == 'mergedPullRequest'"],
					["pullRequests.openOverview", "webviewId =~ /^pullRequests\\.(list|overlay)$/ && webviewSection =~ /^(pullRequest|mergedPullRequest|closedPullRequest)$/"],
					["pullRequests.openOverviewToSide", "webviewId =~ /^pullRequests\\.(list|overlay|block)$/ && webviewSection =~ /^(pullRequest|mergedPullRequest|closedPullRequest)$/"],
					["pullRequests.openAllChanges", "webviewId == 'pullRequests.block' && webviewSection == 'pullRequest'"],
					["pullRequests.openOnGitHub", "webviewId =~ /^pullRequests\\.(list|overlay|block)$/ && webviewSection =~ /^(pullRequest|mergedPullRequest|closedPullRequest)$/"],
					["pullRequests.copyLink", "webviewId =~ /^pullRequests\\.(list|overlay|block)$/ && webviewSection =~ /^(pullRequest|mergedPullRequest|closedPullRequest)$/"],
					["pullRequests.copyTitle", "webviewId =~ /^pullRequests\\.(list|overlay|block)$/ && webviewSection =~ /^(pullRequest|mergedPullRequest|closedPullRequest)$/"],
					["pullRequests.markReady", "webviewId =~ /^pullRequests\\.(list|overlay|block)$/ && webviewSection == 'pullRequest' && draft"],
					["pullRequests.convertToDraft", "webviewId =~ /^pullRequests\\.(list|overlay|block)$/ && webviewSection == 'pullRequest' && !draft"],
					["pullRequests.mergePullRequest", "webviewId =~ /^pullRequests\\.(list|overlay|block)$/ && webviewSection == 'pullRequest' && !draft"],
					["pullRequests.closePullRequest", "webviewId =~ /^pullRequests\\.(list|overlay|block)$/ && webviewSection == 'pullRequest'"],
					["pullRequests.reopenPullRequest", "webviewId =~ /^pullRequests\\.(list|overlay|block)$/ && webviewSection == 'closedPullRequest'"],
					["pullRequests.refreshThisPullRequest", "webviewId == 'pullRequests.block' && webviewSection == 'pullRequest'"],
				],
				["openProject.openPullRequest", { html_url: "https://github.com/owner/repo/pull/4" }],
				"https://github.com/owner/repo/pull/4",
			],
		);
		await fake.run("pullRequests.copyTitle", { webviewSection: "pullRequest", number: 3 });
		check("Copy Title copies the right-clicked pull request's title alone, as typed", [fake.clipboardText, fake.status.at(-1)], ["<b>Fish & chips</b>", "Copied <b>Fish & chips</b>"]);
		await fake.receive({ type: "toggle", group: "ready" });
		html = latest(fake).html;
		check(
			"a click on a group's header collapses it, kept for the next window",
			[context.globalState.get("collapsedGroups"), html.includes('<div class="group collapsed" data-group="ready">'), html.includes('<div class="group" data-group="draft">')],
			[["ready"], true, true],
		);
		await fake.receive({ type: "toggle", group: "ready" });
		check("and opens it again", [context.globalState.get("collapsedGroups"), latest(fake).html.includes('<div class="group" data-group="ready">')], [[], true]);
	}
	{
		let answers = 0;
		const { fake, calls, activate } = start({ list: () => [pr(++answers)] });
		await activate();
		await settle(30);
		await fake.fireWindowState({ focused: true });
		await settle(30);
		await fake.fireVisible(true);
		await settle(30);
		await fake.run("pullRequests.refresh");
		await settle(30);
		check("gh is asked again when the window comes back, the view shows, and on Refresh", calls.filter((c) => c.startsWith("gh api graphql")).length, 4);
		check("and the gh user once, then again on Refresh, as `gh auth switch` can change it", calls.filter((c) => c.startsWith("gh api user")).length, 2);
		await fake.fireWindowState({ focused: false });
		await fake.fireWindowState({ focused: true });
		await settle(30);
		check("coming back to the window again moments later asks nothing more", calls.filter((c) => c.startsWith("gh api graphql")).length, 4);
	}
	{
		const cached = { at: iso(2), list: [{ number: 7, title: "Cached", url: "u", branch: "b", author: "bob", draft: true, created: iso(5), updated: iso(1), review: "", reviewers: [] }] };
		const { fake, activate } = start({ fails: "HTTP 502", globalState: { "pullRequests:owner/repo": cached } });
		await activate();
		await settle(30);
		check("when gh fails, the last list stays with the error above it", [rows(latest(fake).html), latest(fake).message, fake.view.description], [
			["Ready (0)", "Ready · Later (0)", "Draft (1)", "  #7: Cached", "    updated 1 hour ago · open 5 hours · bob", "Draft · Later (0)", "Merged and closed"],
			"Couldn't ask GitHub: HTTP 502",
			"updated 2 hours ago",
		]);
	}
	{
		const { fake, activate, release } = start({ held: true });
		await activate();
		await settle();
		check(
			"with nothing cached, its first frame is grey bars and no message, and nothing is sent again until GitHub answers",
			[(fake.view.webview.html.match(/class="pr skeleton"/g) || []).length, fake.view.webview.html.includes('<div id="message" role="status" hidden>'), latest(fake)],
			[3, true, {}],
		);
		release();
		await settle(30);
		check("then that there are none", latest(fake).message, "No open pull requests.");
	}
	{
		const { fake, activate } = start({ login: "new", globalState: { login: "old" }, list: [pr(1, { reviewers: ["new"] })] });
		await activate();
		await settle(30);
		check("after `gh auth switch`, the new account's review requests count", fake.view.badge && fake.view.badge.value, 1);
	}
	{
		const { fake, activate } = start({ origin: "git@gitlab.example.com:team/repo.git", list: [pr(1)] });
		await activate();
		await settle(30);
		check(
			"a repository whose origin is somewhere else says it isn't on GitHub",
			pageMessage(fake),
			"This repository's origin isn't on GitHub.",
		);
	}
	{
		const { fake, activate } = start({ origin: "", list: [pr(1)] });
		await activate();
		await settle(30);
		check(
			"a folder with no origin is asked for a GitHub repository",
			pageMessage(fake),
			"Open a folder with a GitHub repository to see its pull requests.",
		);
	}
	{
		const { fake, calls, activate } = start({ origin: "https://github.com/Owner/Repo/", list: [pr(1)] });
		await activate();
		await settle(30);
		check(
			"an origin address ending in a slash still names the repository",
			[calls.find((c) => c.startsWith("gh api graphql")).includes("-f owner=owner -f name=repo"), latest(fake).message],
			[true, ""],
		);
	}
	{
		const page = {
			totalCount: 150,
			pageInfo: { hasNextPage: false, endCursor: null },
			nodes: Array.from({ length: 50 }, (_, i) => ({ viewerViewedState: i < 10 ? "VIEWED" : "DISMISSED" })),
		};
		const { fake, calls, activate } = start({ list: [pr(1, { files: 150, viewed: 100, more: true })], pages: { 1: page } });
		await activate();
		await settle(30);
		check(
			"a pull request past 100 files has the rest asked for a page at a time, and a file changed since you viewed it doesn't count",
			[calls.filter((c) => c.includes("number=1")).length, rows(latest(fake).html)[2]],
			[1, "    73% · 110/150 viewed · updated 1 hour ago · open 2 days · alice"],
		);
	}
	{
		const { fake, context, activate } = start({
			list: [
				pr(1, { files: 0, viewed: 0, createdAt: iso(10) }),
				pr(2, { viewed: 4, createdAt: iso(90) }),
				pr(3, { viewed: 0, createdAt: iso(30) }),
				pr(4, { viewed: 2, createdAt: iso(60) }),
			],
		});
		await activate();
		await settle(30);
		const order = () => rows(latest(fake).html).filter((r) => r.startsWith("  #")).map((r) => Number(r.match(/#(\d+)/)[1]));
		const pickSort = async (label) => {
			fake.answers.push((items) => items.find((i) => i.label.endsWith(label)));
			await fake.run("pullRequests.sort");
			return fake.messages.at(-1).items.map((i) => i.label);
		};
		const sorted = {};
		for (const label of ["Closest to done", "Least reviewed", "Oldest open", "PR number", "Recently updated"]) {
			await pickSort(label);
			sorted[label] = order();
		}
		check(
			"the sort button orders each group; one without files comes last by how much is viewed",
			sorted,
			{
				"Closest to done": [2, 4, 3, 1],
				"Least reviewed": [3, 4, 2, 1],
				"Oldest open": [2, 4, 3, 1],
				"PR number": [4, 3, 2, 1],
				"Recently updated": [1, 2, 3, 4],
			},
		);
		await pickSort("Least reviewed");
		const shown = await pickSort("Least reviewed");
		check(
			"the picker marks the current order, which is kept for the next window",
			[shown.filter((l) => l.startsWith("$(check)")), context.globalState.get("sort")],
			[["$(check) Least reviewed"], "least"],
		);
		check(
			"every order in the picker has a line under it, so the rows are one height",
			fake.messages.at(-1).items.map((i) => i.detail),
			["Latest activity first", "Most files viewed first", "Fewest files viewed first", "Longest open first", "Newest first", "Drag them, or press Alt+Up or Alt+Down; new ones go to the bottom"],
		);
		fake.answers.push(undefined);
		await fake.run("pullRequests.sort");
		check("closing the picker keeps the order", [context.globalState.get("sort"), order()], ["least", [3, 4, 2, 1]]);
	}
	{
		const app = fs.mkdtempSync(path.join(os.tmpdir(), "pull-requests-app."));
		fs.mkdirSync(path.join(app, "out", "media"), { recursive: true });
		fs.writeFileSync(path.join(app, "out", "media", "codicon.ttf"), "font");
		const { fake, activate } = start({
			appRoot: app,
			list: [pr(1, { checks: "SUCCESS" }), pr(2, { checks: "FAILURE", mergeable: "CONFLICTING" }), pr(3, { checks: "PENDING", isDraft: true }), pr(4)],
			merged: [mergedPr(9), mergedPr(10, { state: "CLOSED", mergedAt: null })],
			globalState: { mergedOpen: true },
		});
		await activate();
		await settle(30);
		const page = fake.view.webview.html;
		const nonce = page.match(/'nonce-([^']+)'/)[1];
		const html = latest(fake).html;
		const code = (s) => [...s].map((c) => c.codePointAt(0).toString(16)).join();
		// The icons after a block's title: its buttons, state and checks
		const afterTitle = (n) => block(html, n).split('<span class="title">')[1].split('<div class="line2">')[0];
		const glyphs = (n) => [...afterTitle(n).matchAll(/<span class="codicon" aria-hidden="true">(.)<\/span>/gu)].map((m) => code(m[1]));
		const state = (n) => (block(html, n).match(/<span class="state (\w+)" title="([^"]+)">/) || []).slice(1);
		check(
			"with VS Code's icon font installed, the page loads it under its own nonce and the font folder is allowed",
			[
				page.includes(`style-src vscode-resource: 'nonce-${nonce}'; font-src vscode-resource:;`),
				page.includes(`<style nonce="${nonce}">@font-face { font-family: "codicon"; src: url("webview://${path.join(app, "out", "media", "codicon.ttf")}") format("truetype"); }</style>`),
				fake.view.webview.options.localResourceRoots.map((r) => r.fsPath || r.path),
			],
			[true, true, ["/ext/media", path.join(app, "out", "media")]],
		);
		check(
			"and draws the worktree, files and link-external buttons, the state's icon and the checks' mark from it, with no mark without checks, Show Files and Commits on a merged or closed one, and a worktree at its last commit only on a merged one",
			[1, 2, 3, 4, 9, 10].map(glyphs),
			[
				["ec7e", "eb14", "ea64", "eab2"],
				["ec7e", "eb14", "ea64", "ea76"],
				["ec7e", "eb14", "ebdb", "ea71"],
				["ec7e", "eb14", "ea64"],
				["eaf0", "ec7e", "eb2f", "eb14", "eafe"],
				["eaf0", "eb2f", "eb14", "ebda"],
			],
		);
		check(
			"each state's icon is coloured by its class and names the state in its tooltip; a merge conflict outranks open",
			[1, 2, 3, 9, 10].map(state),
			[
				["open", "Open"],
				["conflict", "Merge conflict"],
				["draft", "Draft"],
				["merged", "Merged"],
				["closed", "Closed"],
			],
		);
		const css = fs.readFileSync(path.join(__dirname, "..", "media", "page.css"), "utf8");
		const colour = (selector) => (css.match(new RegExp(`${selector.replace(/\./g, "\\.")} \\{\\s*color: ([^;]+);`)) || [])[1];
		check("a merge conflict's orange is darker in a light theme", /body\.vscode-light \.state\.conflict \{\s*color: #bc4c00;/.test(css), true);
		check(
			"the states and checks are drawn in the theme's colours",
			[".state.open", ".state.draft", ".state.conflict", ".state.merged", ".state.closed", ".checks.passed", ".checks.failing", ".checks.running"].map(colour),
			[
				"var(--vscode-charts-green)",
				"var(--vscode-descriptionForeground)",
				"#f0883e",
				"var(--vscode-charts-purple)",
				"var(--vscode-testing-iconFailed)",
				"var(--check-pass)",
				"var(--check-fail)",
				"var(--check-pending)",
			],
		);
		check(
			"a failing pull request's title keeps its colour, blue on this branch, and only its mark is red; running checks are a darker amber in a light theme",
			[/\.pr\.failing \.title/.test(css), /body\.vscode-light \{ --check-pending: #9a6700; \}/.test(require("../../shared/check-states").CHECK_STATE_CSS)],
			[false, true],
		);
		check("and the groups' chevrons", [...html.matchAll(/<span class="chevron" aria-hidden="true"><span class="codicon" aria-hidden="true">(.)<\/span>/gu)].map((m) => code(m[1])), ["eab6", "eab6", "eab6", "eab6", "eab6"]);
		fs.rmSync(app, { recursive: true, force: true });
	}
	{
		fs.rmSync(path.dirname(seenPath), { recursive: true, force: true });
		const by = (login, hoursAgo) => ({ author: { login }, createdAt: iso(hoursAgo) });
		const talk = (conversation, review) => ({
			comments: { nodes: conversation },
			reviewThreads: { nodes: [{ comments: { nodes: review } }] },
		});
		let list = [pr(1, talk([by("bob", 2)], [by("carol", 3), by("me", 1)])), pr(2, talk([by("bob", 5)], []))];
		const { fake, calls, activate, context } = start({ list: () => list });
		await activate();
		await settle(30);
		check("the pull requests listed are noted as in use, so what is kept for them stays", Object.keys(context.globalState.get("pullRequests.lastUsed") || {}).sort(), ["owner/repo#1", "owner/repo#2"]);
		const seen = () => JSON.parse(fs.readFileSync(seenPath, "utf8"));
		const pills = () =>
			[1, 2].map((n) => {
				const html = block(latest(fake).html, n);
				const dot = html.match(/<span class="new" title="([^"]+)" aria-label="[^"]+"><\/span>/);
				const note = html.match(/<span class="news" title="[^"]+">([^<]+)<\/span>/);
				return dot || note ? [dot && dot[1], note && note[1]] : [];
			});
		check(
			"every pull request's latest conversation comments, review comments and replies come from two REST requests for the repository, not from the GraphQL list, where they were most of its cost",
			[
				calls.filter((c) => c.startsWith("gh api graphql")).length,
				/comments\(last|reviewThreads/.test(calls.find((c) => c.startsWith("gh api graphql"))),
				calls.filter((c) => /^gh api -i repos\/owner\/repo\/(issues|pulls)\/comments\?sort=created&direction=desc&per_page=100$/.test(c)).length,
			],
			[1, false, 2],
		);
		await until(() => fs.existsSync(seenPath));
		check(
			"a pull request seen for the first time is written to the shared file, with nothing on it new",
			[Object.keys(seen()), pills()],
			[["owner/repo#1", "owner/repo#2"], [[], []]],
		);
		fs.writeFileSync(seenPath, JSON.stringify({ "owner/repo#1": { first: iso(10), threads: {} }, "owner/repo#2": { first: iso(10), threads: {} } }));
		await changed(path.dirname(seenPath));
		await fake.run("pullRequests.refresh");
		await settle(30);
		check(
			"a blue dot and a note count the comments someone else wrote since then, yours left out",
			pills(),
			[
				["2 new comments", "2 new comments"],
				["1 new comment", "1 new comment"],
			],
		);
		await fake.run("pullRequests.open", { number: 1 });
		await settle(30);
		await until(() => !!seen()["owner/repo#1"].opened);
		check(
			"opening it from the list clears its dot and note and writes when, for the other extension too",
			[pills()[0], Date.now() - Date.parse(seen()["owner/repo#1"].opened) < 5000],
			[[], true],
		);
		const other = seen();
		other["owner/repo#2"].opened = new Date().toISOString();
		fs.writeFileSync(seenPath, JSON.stringify(other));
		check("the folder the shared file is in is watched", watches.some((w) => w.folder === path.dirname(seenPath) && !w.closed), true);
		const posted = () => fake.view.webview.posted.length;
		const before = posted();
		await changed(path.dirname(seenPath));
		const marks = fake.view.webview.posted.filter((m) => m.type === "marks").at(-1) || {};
		check(
			"opening its Review Comments in the other extension clears its dot here, sending only the marks, not the list",
			[(marks.marks || {})[2], fake.view.webview.posted.slice(before).map((m) => m.type)],
			["", ["marks"]],
		);
		const sent = posted();
		await Promise.all([changed(path.dirname(seenPath)), changed(path.dirname(seenPath))]);
		check("the same file reported again sends nothing", posted(), sent);
		const openedBefore = seen()["owner/repo#1"].opened;
		await fake.run("pullRequests.open", { number: 1 });
		await settle(30);
		await until(() => seen()["owner/repo#1"].opened !== openedBefore);
		await until(() => Date.now() > Date.parse(seen()["owner/repo#1"].opened));
		const after = posted();
		await changed(path.dirname(seenPath));
		check("nor does its own write", posted(), after);
		list = [pr(1, talk([by("bob", 2), by("dave", 0)], []))];
		const next = start({ list: () => list });
		await next.activate();
		await settle(30);
		check(
			"what was seen outlasts a reload: only a comment written after you opened it counts",
			(block(latest(next.fake).html, 1).match(/<span class="news" title="[^"]+">([^<]+)</) || [])[1],
			"1 new comment",
		);
		const css = fs.readFileSync(path.join(__dirname, "..", "media", "page.css"), "utf8");
		check("the dot is drawn in the theme's badge blue", /\.new \{[^}]*background: var\(--vscode-activityBarBadge-background\)/.test(css), true);
	}
	{
		fs.rmSync(path.dirname(seenPath), { recursive: true, force: true });
		const reviewed = (login, hoursAgo) => ({ latestReviews: { nodes: [{ author: { login }, state: "APPROVED", submittedAt: iso(hoursAgo) }] } });
		let list = [pr(1, { headRefOid: "aaa111" }), pr(2, { headRefOid: "bbb222" })];
		const { fake, calls, activate } = start({ list: () => list });
		await activate();
		await settle(30);
		const note = (n) => (block(latest(fake).html, n).match(/<span class="news" title="[^"]+">([^<]+)<\/span>/) || [])[1];
		check("the list asks for each pull request's head commit in its one call", /headRefOid/.test(calls.find((c) => c.startsWith("gh api graphql"))), true);
		check("a pull request seen for the first time has nothing new, its head included", [note(1), note(2)], [undefined, undefined]);
		await until(() => fs.existsSync(seenPath));
		fs.writeFileSync(seenPath, JSON.stringify({ "owner/repo#1": { first: iso(10), threads: {} }, "owner/repo#2": { first: iso(10), threads: {} } }));
		await changed(path.dirname(seenPath));
		await settle(30);
		list = [pr(1, { headRefOid: "ccc333" }), pr(2, { headRefOid: "bbb222", ...reviewed("bob", 2) })];
		await fake.run("pullRequests.refresh");
		await settle(30);
		check(
			"a push since you looked and a review someone else sent since then are noted",
			[note(1), note(2)],
			["pushed since you looked", "1 new review"],
		);
		list = [pr(1, { headRefOid: "ccc333" }), pr(2, { headRefOid: "bbb222", ...reviewed("me", 1) })];
		await fake.run("pullRequests.refresh");
		await settle(30);
		check("your own review isn't new to you", note(2), undefined);
		await fake.run("pullRequests.openOverview", { number: 1 });
		await settle(30);
		check("opening its overview takes its head as seen", note(1), undefined);
	}
	{
		const merged = [mergedPr(5, { hoursAgo: 5 }), mergedPr(6, { title: "Dropped", state: "CLOSED", mergedAt: null, hoursAgo: 1, updatedAt: iso(9) }), mergedPr(7, { hoursAgo: 3 })];
		const { fake, activate } = start({ list: [pr(1)], merged });
		await activate();
		await settle(30);
		await fake.receive({ type: "toggle", group: "merged" });
		await settle(30);
		const html = latest(fake).html;
		check(
			"Merged and closed holds those closed without merging too, newest first by when each was merged or closed",
			rows(html).slice(rows(html).indexOf("Merged and closed") + 1),
			["  #6: Dropped", "    closed 1 hour ago · bob", "  #7: Merged 7", "    merged 3 hours ago · bob", "  #5: Merged 5", "    merged 5 hours ago · bob"],
		);
	}
	{
		const merged = Array.from({ length: 25 }, (_, i) => mergedPr(100 + i, { hoursAgo: 25 - i }));
		const { fake, context, calls, activate } = start({ list: [pr(1)], merged });
		await activate();
		await settle(30);
		const mergedCalls = () => calls.filter((c) => c.includes("states: [MERGED, CLOSED], first")).length;
		let html = latest(fake).html;
		check(
			"the Merged group sits under Draft, closed and empty, and GitHub isn't asked for it until it's opened",
			[rows(html).slice(-2), html.includes('<div class="group collapsed" data-group="merged">'), mergedCalls()],
			[["Draft · Later (0)", "Merged and closed"], true, 0],
		);
		await fake.receive({ type: "toggle", group: "merged" });
		await settle(30);
		html = latest(fake).html;
		const shown = rows(html).slice(rows(html).indexOf("Merged and closed") + 1);
		check(
			"opened, it shows the 5 most recently merged, newest first, each with when it was merged and who opened it, kept open for the next window",
			[mergedCalls(), shown.length, shown.slice(0, 4), html.includes('<div class="group" data-group="merged">'), context.globalState.get("mergedOpen")],
			[1, 10, ["  #124: Merged 124", "    merged 1 hour ago · bob", "  #123: Merged 123", "    merged 2 hours ago · bob"], true, true],
		);
		check(
			"a Load more row sits under them, reached by the keys like a block",
			[(html.match(/<div class="pr more" data-number="-1" role="treeitem"[^>]*><span class="more-label">([^<]+)<\/span><\/div><\/div><\/div>$/) || [])[1]],
			["Load more"],
		);
		check(
			"a merged block's tooltip has its whole title, branch, author, and when it was opened, updated and merged, each as a date and time",
			block(html, 124)
				.match(/title="([^"]+)"/)[1]
				.split("\n")
				.map((line) => line.replace(/\d{1,2} \w{3} \d{4}, \d{2}:\d{2}/, "DATE")),
			["#124 Merged 124", "Branch: merged-124", "Author: bob", "Opened DATE (last week)", "Updated DATE (1 hour ago)", "Merged DATE (1 hour ago)"],
		);
		await fake.receive({ type: "loadMore" });
		await settle(30);
		html = latest(fake).html;
		const more = rows(html).slice(rows(html).indexOf("Merged and closed") + 1);
		check(
			"Load more asks GitHub for 10 more, then shows 15",
			[mergedCalls(), calls.filter((c) => c.includes("states: [MERGED, CLOSED], first")).at(-1).includes("first=40"), more.length / 2, html.includes('class="pr more"')],
			[2, true, 15, true],
		);
		await fake.receive({ type: "loadMore" });
		await settle(30);
		html = latest(fake).html;
		check(
			"once GitHub has no more, all 25 show and Load more goes",
			[mergedCalls(), (rows(html).length - rows(html).indexOf("Merged and closed") - 1) / 2, html.includes('class="pr more"')],
			[3, 25, false],
		);
		check(
			"a merged block has the merged mark, Show Files and Commits, Open in Worktree, Open Overview and Open on GitHub on hover, and its own right-click menu",
			[
				block(html, 124).match(/^<div class="([^"]+)"/)[1],
				block(html, 124).includes('<span class="state merged" title="Merged">'),
				[...block(html, 124).matchAll(/<button data-action="(\w+)"/g)].map((m) => m[1]),
				block(html, 124).includes("&quot;webviewSection&quot;:&quot;mergedPullRequest&quot;"),
			],
			["pr merged", true, ["showMerged", "openMerged", "openOverview", "openOnGitHub"], true],
		);
		await fake.receive({ type: "openMerged", number: 124 });
		check(
			"its worktree button asks Open Project for a worktree at its last commit",
			fake.executed.at(-1),
			["openProject.openPullRequest", { html_url: "https://github.com/owner/repo/pull/124", merged: true }],
		);
		await fake.receive({ type: "openOnGitHub", number: 124 });
		check("its GitHub button opens it on github.com", fake.opened.at(-1), "https://github.com/owner/repo/pull/124");
		await fake.receive({ type: "openOverview", number: 124 });
		await settle();
		const mergedPanel = fake.panels.find((p) => p.viewType === "pullRequests.overview");
		const mergedPage = mergedPanel && mergedPanel.posted.filter((m) => m.type === "render").at(-1).html;
		check(
			"its Enter, double-click or Open Overview opens our own overview page: Merged in purple, when it was merged, no merge conflict, and a menu that knows it's merged",
			[
				mergedPanel && mergedPanel.title,
				/class="state merged">Merged</.test(mergedPage),
				/merged <code>merged-124<\/code> into <code>main<\/code>/.test(mergedPage),
				/Merge conflict/.test(mergedPage),
				/&quot;state&quot;:&quot;merged&quot;,&quot;here&quot;:false/.test(mergedPage),
			],
			["#124: Merged 124", true, true, false, true],
		);
		await fake.receive({ type: "toggle", group: "merged" });
		await fake.receive({ type: "toggle", group: "merged" });
		await settle(30);
		check("opening it again draws the list it has, asked for once a window", mergedCalls(), 3);
		await fake.run("pullRequests.refresh");
		await settle(30);
		check("Refresh asks for it again while it's open", mergedCalls(), 4);

		const next = start({ list: [pr(1)], merged: [mergedPr(9)], held: true, globalState: { ...context.globalState.values, mergedOpen: true } });
		await next.activate();
		check(
			"the next window draws the kept list at once, open, while GitHub is asked again",
			rows(next.fake.view.webview.html).slice(rows(next.fake.view.webview.html).indexOf("Merged and closed"), rows(next.fake.view.webview.html).indexOf("Merged and closed") + 3),
			["Merged and closed", "  #124: Merged 124", "    merged 1 hour ago · bob"],
		);
		next.release();

		// A window that VS Code shows the view in before git has answered, as
		// after a reload into a worktree: its first frame is already the list
		const early = start({ list: [pr(1)], held: true, globalState: { ...context.globalState.values } });
		const activating = early.activate();
		early.fake.provider.resolveWebviewView(early.fake.view);
		const firstFrame = early.fake.view.webview.html;
		await activating;
		check(
			"a window's first frame is the list kept from the last window on this folder, drawn before git answers, and isn't sent again unchanged",
			[rows(firstFrame).includes("  #1: Change 1"), firstFrame.includes("pr skeleton"), firstFrame.includes('<div id="message" role="status" hidden>'), context.globalState.values["pullRequestsFolder:/repo"]],
			[true, false, true, { repo: "owner/repo", branch: "main" }],
		);
		early.release();
	}
	// Layout Modes asking, as a window opens, whether its branch has a pull request
	{
		const asks = async (options, wait) => {
			const { fake, activate, release } = start({ held: true, ...options });
			await activate();
			const answer = fake.run("pullRequests.branchHasPullRequest", { wait });
			if (wait) release();
			const has = await answer;
			if (!wait) release();
			return has;
		};
		const kept = { "pullRequests:owner/repo": { at: new Date().toISOString(), list: [] } };
		const mine = pr(1).headRefName;
		check("the default branch has none, before GitHub answers", await asks({ list: [] }), false);
		check("a branch the saved list doesn't have has none, before GitHub answers", await asks({ branch: "other", globalState: kept }), false);
		check("a branch nothing is saved for isn't known yet", await asks({ branch: "other" }), undefined);
		check("then GitHub's answer says one has", await asks({ branch: mine, list: [pr(1)] }, true), true);
		check("or has none", await asks({ branch: "other", list: [pr(1)] }, true), false);
		check("and it stays unknown when GitHub can't be asked", await asks({ branch: "other", fails: "HTTP 502" }, true), undefined);
	}
	{
		const searched = [];
		let answer;
		const answering = new Promise((resolve) => (answer = resolve));
		const { fake, context, calls, activate } = start({
			list: [pr(1, { title: "Fix login" }), pr(2, { title: "Add cart", author: { login: "bob" } }), pr(3, { title: "Login page", isDraft: true })],
			merged: [mergedPr(50)],
			byNumber: { 7: mergedPr(7, { title: "Seven" }), 1: { ...pr(1), state: "OPEN" }, 9: mergedPr(9, { state: "CLOSED", mergedAt: null }) },
			search: (q) => {
				searched.push(q);
				if (q.endsWith(" slow")) return { delay: 300, nodes: [mergedPr(60, { title: "Slow answer" })] };
				if (q.endsWith(" broken")) return { fails: "HTTP 502" };
				if (q.endsWith(" 1") || q.endsWith(" 9")) return {};
				if (q.endsWith(" 7")) return { nodes: [mergedPr(8), mergedPr(7, { title: "Seven" })] };
				return { held: answering, delay: 100, nodes: [mergedPr(40, { title: "Old login fix" }), mergedPr(41, { title: "Closed login", state: "CLOSED", mergedAt: null })] };
			},
		});
		const answered = async (text) => {
			await until(() => searched.at(-1) === `repo:owner/repo is:pr is:closed ${text}` && fake.searchAnswers === searched.length);
			await settle(30);
		};
		await activate();
		await settle(30);
		for (const text of ["l", "lo", "log", "login"]) await fake.receive({ type: "search", text });
		await wait(200);
		check("typing waits for a pause before anything changes or GitHub is asked", [searched, rows(latest(fake).html)[0]], [[], "Ready (2)"]);
		await until(() => searched.length);
		await settle(30);
		let html = latest(fake).html;
		check(
			"then the open groups are filtered and Merged opens saying it's searching, for this search only",
			[rows(html), html.includes('<div class="group" data-group="merged">'), context.globalState.get("mergedOpen")],
			[["Ready (1)", "  #1: Fix login", "    25% · 1/4 viewed · updated 1 hour ago · open 2 days · alice", "Draft (1)", "  #3: Login page", "    25% · 1/4 viewed · updated 3 hours ago · open 2 days · alice", "Merged and closed", "  (Searching GitHub…)", "  ░░░", "  ░░░", "  ░░░"], true, undefined],
		);
		answer();
		await answered("login");
		html = latest(fake).html;
		check(
			"GitHub is asked once, for the last text typed, and what it finds fills Merged and closed, one closed without merging too, with its closed state and Show Files and Commits but no Open in Worktree",
			[searched, rows(html).slice(6), block(html, 41).includes('<span class="state closed" title="Closed">'), block(html, 41).includes("&quot;webviewSection&quot;:&quot;closedPullRequest&quot;"), [...block(html, 41).matchAll(/data-action="(showMerged|openMerged)"/g)].map((m) => m[1])],
			[["repo:owner/repo is:pr is:closed login"], ["Merged and closed (2)", "  #40: Old login fix", "    merged yesterday · bob", "  #41: Closed login", "    closed yesterday · bob"], true, true, ["showMerged"]],
		);
		await fake.receive({ type: "search", text: "bob" });
		await answered("bob");
		html = latest(fake).html;
		check(
			"the open ones match by author too, a group with no match is left out, and what matched is marked",
			[rows(html).slice(0, 4), block(html, 2).includes("· <mark>bob</mark></span>")],
			[["Ready (1)", "  #2: Add cart", "    25% · 1/4 viewed · updated 2 hours ago · open 2 days · bob", "Merged and closed (2)"], true],
		);
		await fake.receive({ type: "search", text: "slow" });
		await until(() => searched.at(-1).endsWith(" slow"));
		await fake.receive({ type: "search", text: "login" });
		await answered("login");
		check(
			"an answer that comes back after a later search is dropped",
			[searched.slice(-2), rows(latest(fake).html).slice(6, 8)],
			[["repo:owner/repo is:pr is:closed slow", "repo:owner/repo is:pr is:closed login"], ["Merged and closed (2)", "  #40: Old login fix"]],
		);
		await fake.receive({ type: "search", text: "7" });
		await answered("7");
		check(
			"a number shows that pull request first, once, and an open one isn't put in Merged",
			[rows(latest(fake).html).slice(-5), calls.filter((c) => c.includes("number=7")).length],
			[["Merged and closed (2)", "  #7: Seven", "    merged 7 hours ago · bob", "  #8: Merged 8", "    merged 8 hours ago · bob"], 1],
		);
		await fake.receive({ type: "search", text: "9" });
		await answered("9");
		check(
			"the number of one closed without merging finds it",
			[rows(latest(fake).html), latest(fake).message],
			[["Merged and closed (1)", "  #9: Merged 9", "    closed 9 hours ago · bob"], ""],
		);
		await fake.receive({ type: "search", text: "1" });
		await answered("1");
		check(
			"the number of an open one finds no merged one, so Merged is left out, and the number is marked in its title",
			[rows(latest(fake).html).filter((r) => /^\S/.test(r)), latest(fake).message, block(latest(fake).html, 1).includes('<span class="title">#<mark>1</mark>: Fix login</span>')],
			[["Ready (1)"], "", true],
		);
		await fake.receive({ type: "search", text: "broken" });
		await answered("broken");
		check("when the search fails, Merged says so", rows(latest(fake).html).slice(-2), ["Merged and closed", "  (Couldn't search GitHub: HTTP 502)"]);
		await fake.receive({ type: "toggle", group: "merged" });
		check(
			"closing Merged during a search closes it for this search only",
			[latest(fake).html.includes('<div class="group collapsed" data-group="merged">'), context.globalState.get("mergedOpen")],
			[true, undefined],
		);
		await fake.receive({ type: "search", text: "" });
		html = latest(fake).html;
		check(
			"an empty box puts the open list back at once, and Merged back to its recent ones as you left it",
			[rows(html).filter((r) => /^\S/.test(r)), html.includes('<div class="group collapsed" data-group="merged">')],
			[["Ready (2)", "Ready · Later (0)", "Draft (1)", "Draft · Later (0)", "Merged and closed"], true],
		);
		await fake.run("pullRequests.search");
		check("the view's search button shows the view and puts the cursor in the search box", [fake.viewShown, fake.view.webview.posted.at(-1)], [{ preserveFocus: false }, { type: "focusSearch" }]);
	}
	{
		const { matches, searchQuery } = require("../extension.js");
		const open = { number: 12, title: "Fix the Login form", author: "carol" };
		check(
			"a search matches every word typed against the number, title or author, ignoring case",
			["login", "#12", "12 carol", "FORM fix", "login dave", "13"].map((text) => matches(open, text)),
			[true, true, true, true, false, false],
		);
		check("GitHub is searched for merged and closed pull requests in the repository", searchQuery("owner/repo", "login form"), "repo:owner/repo is:pr is:closed login form");
		const { QUERIES } = require("../source-github");
		check(
			"the list's count and the recent ones ask for merged and closed pull requests together, in the same queries",
			[/merged: pullRequests\(states: \[MERGED, CLOSED\]\) \{ totalCount \}/.test(QUERIES.QUERY), /pullRequests\(states: \[MERGED, CLOSED\], first: \$first,/.test(QUERIES.RECENT_MERGED)],
			[true, true],
		);
		const contributes = require("../package.json").contributes;
		check(
			"the view's title has a search button, and Cmd+F searches while the view has focus, or while the side bar shows it and focus is on none of the window's parts, as when it has only just opened",
			[contributes.menus["view/title"][0], contributes.keybindings.filter((k) => k.command === "pullRequests.search")],
			[
				{ command: "pullRequests.search", when: "view == pullRequests.list", group: "navigation@0" },
				[
					{
						command: "pullRequests.search",
						key: "ctrl+f",
						mac: "cmd+f",
						when: "focusedView == 'pullRequests.list' || activeWebviewPanelId == 'pullRequests.overlay' && !focusedView && !terminalFocus || activeViewlet == 'workbench.view.extension.pullRequests' && sideBarVisible && !focusedView && !editorFocus && !inputFocus && !terminalFocus",
					},
				],
			],
		);
	}
	// Cmd+5 pressed twice before the overlay has opened
	{
		const { fake, activate } = start({ list: [pr(1, { title: "Fix login" })] });
		await activate();
		await settle(30);
		await Promise.all([fake.run("pullRequests.openList"), fake.run("pullRequests.openList")]);
		await settle(30);
		check(
			"Cmd+5 pressed twice opens one overlay and puts the overlay setting back, never leaving every file to open in the overlay",
			[fake.panels.filter((p) => p.viewType === "pullRequests.overlay" && !p.disposed).length, fake.vscode.workspace.getConfiguration("workbench.editor").get("useModal")],
			[1, undefined],
		);
	}
	// Merged and closed left open, then Cmd+5
	{
		const { fake, context, activate } = start({ list: [pr(1)], merged: [mergedPr(9)], globalState: { mergedOpen: true } });
		await activate();
		await settle(30);
		await fake.run("pullRequests.openList");
		await settle(30);
		const panel = fake.panels.find((p) => p.viewType === "pullRequests.overlay" && !p.disposed);
		check(
			"Cmd+5 opens the overlay with Merged and closed collapsed",
			[panel.webview.html.includes('<div class="group collapsed" data-group="merged">'), context.globalState.get("mergedOpen")],
			[true, false],
		);
		await panel.receive({ type: "toggle", group: "merged" });
		await settle(30);
		check("Merged and closed opens again from the overlay", panel.posted.filter((m) => m.type === "render").at(-1).html.includes('<div class="group" data-group="merged">'), true);
		await fake.run("pullRequests.openList");
		check(
			"Cmd+5 while the overlay is open collapses Merged and closed again",
			[panel.posted.filter((m) => m.type === "render").at(-1).html.includes('<div class="group collapsed" data-group="merged">'), panel.posted.at(-1), context.globalState.get("mergedOpen")],
			[true, { type: "focusList" }, false],
		);
	}
	// The list in VS Code's floating overlay, from Cmd+5
	{
		const { fake, activate } = start({ list: [pr(1, { title: "Fix login" }), pr(2, { title: "Add search" })] });
		await activate();
		await settle(30);
		await fake.receive({ type: "search", text: "login" });
		await wait(400);
		const opening = fake.run("pullRequests.openList");
		check("the overlay is asked for while its page opens", fake.vscode.workspace.getConfiguration("workbench.editor").get("useModal"), "all");
		await opening;
		const panel = fake.panels.at(-1);
		check(
			"Cmd+5 opens the list's own page in the overlay, its search starting empty, then puts the overlay setting back",
			[panel.viewType, panel.webview.html.includes('<body class="overlay">'), panel.webview.html.includes('class="pr'), fake.vscode.workspace.getConfiguration("workbench.editor").get("useModal")],
			["pullRequests.overlay", true, true, undefined],
		);
		check("the side bar's box is told the search is empty again", latest(fake).query, "");
		await panel.receive({ type: "search", text: "search" });
		await wait(400);
		const overlayShown = panel.posted.filter((m) => m.type === "render").at(-1);
		check(
			"searching in the overlay filters both lists, as they share one search",
			[rows(overlayShown.html)[1], overlayShown.query, rows(latest(fake).html)[1], latest(fake).query],
			["  #2: Add search", "search", "  #2: Add search", "search"],
		);
		await fake.run("pullRequests.search");
		check("Cmd+F while the overlay is the active tab puts the cursor in its search box", panel.posted.at(-1), { type: "focusSearch" });
		await fake.run("pullRequests.openList");
		check("Cmd+5 again shows the same overlay, with the list taking the keys", [fake.panels.length, panel.revealed, panel.posted.at(-1)], [1, 1, { type: "focusList" }]);
		await panel.receive({ type: "toggle", group: "draft" });
		check("collapsing a group keeps the overlay open", panel.disposed, false);
		await panel.receive({ type: "openOverview", number: 2 });
		check("opening a pull request closes the overlay first, then opens it", [panel.disposed, fake.panels.at(-1).viewType], [true, "pullRequests.overview"]);
		await fake.run("pullRequests.openList");
		const second = fake.panels.find((p) => p.viewType === "pullRequests.overlay" && !p.disposed);
		await fake.run("pullRequests.openOverview", { number: 2 });
		check("a pull request opened from the overlay's right-click menu closes the overlay", second.disposed, true);
		const overlayMenus = require("../package.json").contributes.menus["webview/context"].filter((m) => /overlay/.test(m.when)).map((m) => m.command);
		check("the overlay's right-click menu has the side bar list's entries", overlayMenus.length, require("../package.json").contributes.menus["webview/context"].filter((m) => /list/.test(m.when)).length);
		await fake.run("pullRequests.openList");
		const reopened = fake.panels.find((p) => p.viewType === "pullRequests.overlay" && !p.disposed);
		await reopened.receive({ type: "close" });
		check("Escape closes it", reopened.disposed, true);
		// Another extension's overlay, as Better Terminal's opens
		const { inOverlay, revealOverlay } = require("../../shared/overlay");
		await fake.run("pullRequests.openList");
		const list = fake.panels.find((p) => p.viewType === "pullRequests.overlay" && !p.disposed);
		const other = await inOverlay("other.page", () => fake.vscode.window.createWebviewPanel("other.page", "Other", { viewColumn: 1 }, {}));
		check("opening another extension's overlay closes the list's, so closing it leaves none", [list.disposed, other.disposed], [true, false]);
		await fake.run("pullRequests.openList");
		const third = fake.panels.find((p) => p.viewType === "pullRequests.overlay" && !p.disposed);
		check("Cmd+5 then closes the other overlay", [other.disposed, !!third], [true, true]);
		const another = await inOverlay("other.page", () => fake.vscode.window.createWebviewPanel("other.page", "Other", { viewColumn: 1 }, {}));
		revealOverlay(another);
		check("showing an open overlay again keeps only it", [third.disposed, another.disposed], [true, false]);
		another.dispose();
	}
	{
		const { fake, vscode, context, activate, calls } = start({ branch: "branch-3", list: [pr(2, { checks: "SUCCESS" }), pr(3, { viewed: 2, title: "This one", checks: "SUCCESS" })] });
		await activate();
		fake.showCurrent();
		await settle(30);
		const page = fake.currentView.webview.html;
		const shown = () => fake.currentView.webview.posted.filter((m) => m.type === "render").at(-1);
		const { views, viewsContainers } = require("../package.json").contributes;
		check(
			"a This Pull Request side bar of its own holds the pull request's block, as small as VS Code lets a view be, then Show Changes From's commits to pick, then its files, given the rest, both gone when the branch has no pull request; and its commits are Cmd+6's, from Show Commits",
			[
				viewsContainers.activitybar.map((c) => c.id),
				views.thisPullRequest.map((v) => [v.id, v.type, v.name, v.initialSize, v.when]),
				"github-pull-request" in views,
			],
			[
				["pullRequests", "thisPullRequest"],
				[
					["pullRequests.block", "webview", "This Pull Request", 1, undefined],
					["pullRequests.changesFrom", undefined, "Show Changes From", 8, "!pullRequests.noCurrent && !pullRequests.viewingMerged"],
					["pullRequests.files", undefined, "Files", 30, "!pullRequests.noCurrent"],
				],
				false,
			],
		);
		check(
			"the block's page has no review box under it: a review is finished in the overview",
			[page.includes('id="review"'), page.includes("review.js"), page.includes("review.css")],
			[false, false, false],
		);
		check(
			"it draws this branch's pull request as its block in the list is drawn, with no search box",
			[rows(shown().html), shown().message, page.includes('<div id="search" hidden>'), page.includes('src="webview:///ext/media/page.js"')],
			[["  ⎇ #3: This one", "    50% · 2/4 viewed · updated 3 hours ago · open 2 days · alice"], "", true, true],
		);
		check(
			"its block has Open Overview and Open on GitHub, and no Open in Worktree, as this window is already on it",
			[...block(shown().html, 3).matchAll(/<button data-action="(\w+)" title="([^"]+)"/g)].map((m) => [m[1], m[2]]),
			[
				["openOverview", "Open Overview"],
				["openOnGitHub", "Open on GitHub"],
			],
		);
		const pageScript = fs.readFileSync(path.join(__dirname, "..", "media", "page.js"), "utf8");
		check(
			"double-click and Enter open what its first button opens: the overview here, the worktree in the list, the files and commits for a merged one, the overview for a closed one",
			/const openOf = \(block\) => \["showMerged", "openOverview", "open"\]\.find\(/.test(pageScript),
			true,
		);
		const menu = require("../package.json").contributes.menus["webview/context"].map((m) => [m.command, m.when]);
		check(
			"its right-click menu has Open Overview, Open All Changes, Open on GitHub, Copy Link and Refresh, and Back and Open in Worktree at its last commit on a merged one; Open in Worktree on an open one is only in the list's",
			[menu.filter(([, when]) => when.includes("block")).map(([c]) => c), menu.find(([c]) => c === "pullRequests.open")[1]],
			[
				["pullRequests.backToBranch", "pullRequests.openOverview", "pullRequests.openMerged", "pullRequests.openOverviewToSide", "pullRequests.openAllChanges", "pullRequests.openOnGitHub", "pullRequests.copyLink", "pullRequests.copyTitle", "pullRequests.markReady", "pullRequests.convertToDraft", "pullRequests.mergePullRequest", "pullRequests.closePullRequest", "pullRequests.reopenPullRequest", "pullRequests.refreshThisPullRequest"],
				"webviewId =~ /^pullRequests\\.(list|overlay)$/ && webviewSection == 'pullRequest'",
			],
		);
		await fake.receiveCurrent({ type: "openOverview", number: 3 });
		await settle();
		const overviewPanel = fake.panels.find((p) => p.viewType === "pullRequests.overview");
		const rendered = overviewPanel && overviewPanel.posted.filter((m) => m.type === "render").at(-1);
		check(
			"Open Overview opens our own overview page in a tab: state, branches, description, checks, reviewers, labels and conversation",
			[
				fake.opened.length,
				overviewPanel && overviewPanel.title,
				...[/class="state open">Open</, /<code>feature\/checkout<\/code> into <code>main<\/code>/, /Adds the <code>total<\/code>/, /class="check fail"/, /sam<\/span><span class="pass">approved/, /lee<\/span><span class="pending">review requested/, /class="label"[^>]*>cart</, /Looks good/].map((r) => r.test(rendered.html)),
			],
			[0, "#3: Checkout total", true, true, true, true, true, true, true, true],
		);
		await overviewPanel.receive({ type: "comment", body: "Ship it" });
		await settle();
		check("its box adds a comment to the conversation", [fake.commented, overviewPanel.posted.filter((m) => m.type === "posted").at(-1)], ["Ship it", { type: "posted", error: undefined }]);
		const panels = fake.panels.length;
		await fake.receiveCurrent({ type: "openOverview", number: 3 });
		check("opening it again shows the same tab", [fake.panels.length, overviewPanel.revealed > 0], [panels, true]);
		// The review and merge boxes at the bottom of an open one's overview
		const bottom = overviewPanel.posted.filter((m) => m.type === "render").at(-1).html;
		check(
			"under the conversation, a review box with Comment, Approve and Request changes, and a merge box with where it stands and the methods the repository allows",
			[
				[...bottom.matchAll(/data-review="(\w+)"/g)].map((m) => m[1]),
				[...bottom.matchAll(/<option value="(\w+)">/g)].map((m) => m[1]),
				[...bottom.matchAll(/<li class="(\w+)"><span class="mark">[^<]*<\/span>([^<]+)<\/li>/g)].map((m) => [m[1], m[2]]),
				/id="deleteBranch" checked/.test(bottom),
				[...bottom.matchAll(/data-act="(\w+)"/g)].map((m) => m[1]),
			],
			[
				["COMMENT", "APPROVE", "REQUEST_CHANGES"],
				["SQUASH", "REBASE"],
				[
					["fail", "Some checks were not successful"],
					["pass", "Changes approved"],
				],
				true,
				["merge", "close"],
			],
		);
		check(
			"with its checks failing, Merge is a plain button that can't be pressed, with why under it, and only an admin gets Merge without waiting",
			[/<button data-act="merge" disabled data-blocked title="[^"]+">/.test(bottom), (bottom.match(/<div class="reason fail" role="note">([^<]+)</) || [])[1], /mergeAdmin/.test(bottom)],
			[true, "Merging waits for its checks to pass", false],
		);
		check(
			"under the title, one line says where it stands, as GitHub's header does",
			(bottom.match(/<div class="statusline" role="status">([\s\S]*?)<\/div>/) || [])[1].replace(/<[^>]+>/g, ""),
			"✗ 1 failing check · approved · blocked",
		);
		fake.mutations = [];
		await overviewPanel.receive({ type: "merge", method: "REBASE", deleteBranch: true });
		await overviewPanel.receive({ type: "mergeAdmin", method: "REBASE", deleteBranch: true });
		await settle();
		check(
			"a blocked merge sends nothing, and Merge without waiting is refused to someone who isn't an admin",
			[fake.mutations, overviewPanel.posted.filter((m) => m.type === "acted").slice(-2).map((m) => m.error)],
			[[], ["Merging waits for its checks to pass", "only an admin can merge past the branch's rules"]],
		);
		const { actionsHtml: merging, statusLine } = require("../overview");
		const adminOne = { state: "OPEN", author: "ana", head: "b", methods: ["SQUASH"], headRefId: "R", checksState: "SUCCESS", mergeState: "BLOCKED", reviewDecision: "REVIEW_REQUIRED", canAdmin: true, checks: [] };
		check(
			"an admin blocked by the branch's rules gets GitHub's bypass rules box under the greyed Merge; conflicts block even an admin",
			[
				[...merging(adminOne, {}).matchAll(/data-act="(\w+)"/g)].map((m) => m[1]),
				(merging(adminOne, {}).match(/class="reason fail" role="note">([^<]+)</) || [])[1],
				(merging(adminOne, {}).match(/<label class="bypass">(.+?)<\/label>/) || [])[1].replace(/<[^>]+>/g, "").trim(),
				/id="bypass"/.test(merging({ ...adminOne, conflict: true }, {})),
			],
			[["merge", "close"], "Merging waits for an approving review", "Merge without waiting for requirements to be met (bypass rules)", false],
		);
		const repoAdmin = { ...adminOne, canAdmin: false, isAdmin: true };
		check(
			"a repository admin GitHub doesn't call an admin of the branch's protection still gets the bypass box, as a ruleset lets them past; a writer doesn't, and nor does a pull request that can merge",
			[/id="bypass"/.test(merging(repoAdmin, {})), /id="bypass"/.test(merging({ ...repoAdmin, isAdmin: false }, {})), /id="bypass"/.test(merging({ ...repoAdmin, mergeState: "CLEAN", reviewDecision: "" }, {}))],
			[true, false, false],
		);
		check(
			"the status line counts running checks, says a draft is one, and says nothing for a merged one",
			[
				statusLine({ ...adminOne, mergeState: "CLEAN", reviewDecision: "", checks: [{ state: "pending" }, { state: "pass" }, { state: "pending" }] }).replace(/<[^>]+>/g, ""),
				statusLine({ ...adminOne, state: "DRAFT", checks: [{ state: "pass" }] }).replace(/<[^>]+>/g, ""),
				statusLine({ ...adminOne, state: "MERGED" }),
			],
			["● 2 checks running · ready to merge", "✓ checks passed · review required · draft", ""],
		);
		overviewNode.viewerCanMergeAsAdmin = true;
		await fake.receiveCurrent({ type: "openOverview", number: 3 });
		await settle();
		fake.answers.push("Merge");
		await overviewPanel.receive({ type: "mergeAdmin", method: "SQUASH", deleteBranch: false });
		await settle();
		check(
			"an admin's Merge without waiting asks first, then merges through gh past the rules",
			[fake.messages.at(-1).text, fake.messages.at(-1).options.detail, calls.filter((c) => c.includes("--admin"))],
			["Merge #3 into main?", "GitHub squashes its commits into one. It doesn't wait for the branch's rules.", ["gh pr merge 3 --admin --squash -R owner/repo"]],
		);
		delete overviewNode.viewerCanMergeAsAdmin;
		overviewNode.baseRepository = { ...overviewNode.baseRepository, viewerPermission: "ADMIN" };
		await fake.receiveCurrent({ type: "openOverview", number: 3 });
		await settle();
		fake.answers.push("Merge");
		calls.length = 0;
		await overviewPanel.receive({ type: "mergeAdmin", method: "SQUASH", deleteBranch: false });
		await settle();
		check(
			"a repository admin's bypass merges through gh past the rules, though GitHub's admin merge flag is off",
			calls.filter((c) => c.includes("--admin")),
			["gh pr merge 3 --admin --squash -R owner/repo"],
		);
		delete overviewNode.baseRepository.viewerPermission;
		// Its checks pass again: the merge box can merge
		overviewNode.commits.nodes[0].commit.statusCheckRollup.state = "SUCCESS";
		overviewNode.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0].conclusion = "SUCCESS";
		await fake.receiveCurrent({ type: "openOverview", number: 3 });
		await settle();
		fake.mutations = [];
		await overviewPanel.receive({ type: "merge", method: "REBASE", deleteBranch: true });
		await settle();
		check("Merge asks first, and nothing is merged when you don't say yes", [fake.messages.at(-1).text, fake.messages.at(-1).options.detail, fake.mutations], ["Merge #3 into main?", "GitHub adds its commits one by one. Then GitHub deletes feature/checkout.", []]);
		fake.answers.push("Merge");
		await overviewPanel.receive({ type: "merge", method: "REBASE", deleteBranch: true });
		await settle();
		check(
			"once you say Merge, it merges with the method picked, then deletes the branch, as the box was ticked",
			[fake.mutations, overviewPanel.posted.filter((m) => m.type === "acted").at(-1)],
			[
				[
					["PUT repos/owner/repo/pulls/3/merge", "merge_method=rebase"],
					["DELETE repos/owner/repo/git/refs/heads/feature/checkout"],
				],
				{ type: "acted", error: undefined },
			],
		);
		fake.mutations = [];
		fake.answers.push("Merge");
		await overviewPanel.receive({ type: "merge", method: "SQUASH", deleteBranch: false });
		await settle();
		check("with Delete branch unticked, the branch stays", fake.mutations, [["PUT repos/owner/repo/pulls/3/merge", "merge_method=squash"]]);
		fake.mutationFails = { "DELETE repos/owner/repo/git/refs/heads/feature/checkout": "gh: Reference does not exist" };
		fake.answers.push("Merge");
		await overviewPanel.receive({ type: "merge", method: "SQUASH", deleteBranch: true });
		await settle();
		check(
			"a branch the repository already deleted on merge counts as deleted, with no error",
			overviewPanel.posted.filter((m) => m.type === "acted").at(-1),
			{ type: "acted", error: undefined },
		);
		fake.mutationFails = { "DELETE repos/owner/repo/git/refs/heads/feature/checkout": "gh: Resource not accessible by integration" };
		fake.overviewFetches = 0;
		fake.answers.push("Merge");
		await overviewPanel.receive({ type: "merge", method: "SQUASH", deleteBranch: true });
		await settle();
		check(
			"a branch GitHub refuses to delete still says why, and the merged pull request is fetched again so the page shows it merged",
			[overviewPanel.posted.filter((m) => m.type === "acted").at(-1).error, fake.overviewFetches > 0],
			["Merged, but the branch wasn't deleted: gh: Resource not accessible by integration", true],
		);
		delete fake.mutationFails;
		check(
			"a merged pull request's Delete branch has a line under it for what went wrong",
			/data-act="deleteBranch"[^]*id="actError"/.test(merging({ state: "MERGED", headRefId: "R", checks: [] }, {})),
			true,
		);
		fake.mutations = [];
		await overviewPanel.receive({ type: "review", event: "APPROVE", body: "Looks right" });
		await settle();
		check("the review box sends your review of another branch's pull request straight to GitHub", fake.mutations, [["POST repos/owner/repo/pulls/3/reviews", "event=APPROVE", "body=Looks right"]]);
		{
			// REST refusing a request as not valid, as it refuses a comment or
			// reply on its own while your review is pending: it goes through
			// GraphQL, as it went before REST was tried
			fake.mutations = [];
			fake.mutationFails = { "POST repos/owner/repo/pulls/3/reviews": "gh: Validation Failed (HTTP 422)" };
			await overviewPanel.receive({ type: "review", event: "APPROVE", body: "Again" });
			await settle();
			delete fake.mutationFails;
			check(
				"a request REST refuses as not valid (HTTP 422) goes again through GraphQL, and isn't shown as refused",
				[fake.mutations.map((m) => m[0]), overviewPanel.posted.filter((m) => m.type === "acted" || m.type === "reviewed").at(-1)?.error],
				[["POST repos/owner/repo/pulls/3/reviews", "addPullRequestReview"], undefined],
			);
		}
		fake.mutations = [];
		const askedBeforeClose = fake.messages.length;
		await overviewPanel.receive({ type: "close" });
		await settle();
		check("Close closes it straight away, without asking first", [fake.messages.slice(askedBeforeClose).map((m) => m.text), fake.mutations], [[], [["PATCH repos/owner/repo/pulls/3", "state=closed"]]]);
		const overviewCss = fs.readFileSync(path.join(__dirname, "..", "media", "overview.css"), "utf8");
		check(
			"a wide table, code or word in the description stays in its box, and below 700px the side column moves under it",
			[/main,\s*\.description,\s*\.bubble \{\s*min-width: 0;\s*overflow-wrap: anywhere;/.test(overviewCss), /\.markdown table \{\s*display: block;\s*max-width: 100%;\s*overflow-x: auto;/.test(overviewCss), overviewCss.includes("@media (max-width: 700px)")],
			[true, true, true],
		);
		check(
			"what's waiting is the theme's warning amber, GitHub's darker one in a light theme, and the review box marked pending isn't turned amber",
			[/:not\(section\)\.pending,\s*\.check\.pending \.mark \{\s*color: var\(--check-pending\)/.test(overviewCss), /--check-pending: var\(--vscode-editorWarning-foreground[^]*body\.vscode-light \{ --check-pending: #9a6700; \}/.test(require("../../shared/check-states").CHECK_STATE_CSS)],
			[true, true],
		);
		const { actionsHtml } = require("../overview");
		const openOne = { state: "OPEN", author: "me", head: "b", methods: ["SQUASH"], headRefId: "R", checksState: "SUCCESS", conflict: true };
		const reviews = (html) => [...html.matchAll(/data-review="(\w+)"/g)].map((m) => m[1]);
		check(
			"with nothing pending on this branch, the overview's review box says so in a muted line, not a bar counting nought",
			[actionsHtml(openOne, { here: true, pending: 0 }).includes('<p class="muted">No pending comments</p>'), actionsHtml(openOne, { here: true, pending: 0 }).includes('class="count"')],
			[true, false],
		);
		check(
			"your own pull request takes only a comment, as GitHub's does, and a conflict keeps Merge from being pressed",
			[reviews(actionsHtml(openOne, { login: "me" })), /data-act="merge" disabled data-blocked/.test(actionsHtml(openOne, { login: "me" }))],
			[["COMMENT"], true],
		);
		check(
			"a draft offers Ready for review in place of Merge, and this branch's shows the pending count in the blue bar",
			[
				[...actionsHtml({ ...openOne, state: "DRAFT", conflict: false }, {}).matchAll(/data-act="(\w+)"/g)].map((m) => m[1]),
				/class="review pending"[\s\S]*<span class="count">2<\/span>pending comments/.test(actionsHtml(openOne, { here: true, pending: 2 })),
			],
			[["ready", "close"], true],
		);
		check(
			"a merged one offers only Delete branch while its branch is there, and a closed one nothing",
			[
				[...actionsHtml({ ...openOne, state: "MERGED" }, {}).matchAll(/data-(?:act|review)="(\w+)"/g)].map((m) => m[1]),
				actionsHtml({ ...openOne, state: "MERGED", headRefId: "" }, {}),
				actionsHtml({ ...openOne, state: "CLOSED" }, {}),
			],
			[["deleteBranch"], "", ""],
		);
		// Markdown Diff's pending review, counted on the view's title line, and
		// the overview's draft, kept for the next window
		fake.commandResults["markdownDiff.reviewState"] = () => ({ number: 3, pending: 2 });
		await fake.run("pullRequests.reviewChanged");
		await settle();
		check("the view's title line counts the comments waiting in your review", fake.currentView.description, "2 pending comments");
		fake.commandResults["markdownDiff.reviewState"] = () => ({ number: 3, pending: 1 });
		await fake.run("pullRequests.reviewChanged");
		await settle();
		check("and says comment for one", fake.currentView.description, "1 pending comment");
		fake.commandResults["markdownDiff.reviewState"] = () => ({ number: 3, pending: 0 });
		await fake.run("pullRequests.reviewChanged");
		await settle();
		check("and nothing once none wait", fake.currentView.description, undefined);
		await overviewPanel.receive({ type: "reviewDraft", text: "Half a thought" });
		await settle();
		check(
			"what's typed in the overview's review box is one draft for the pull request, kept for the next window and drawn into the overview when it's drawn again",
			[context.globalState.get("reviewDrafts"), require("../overview").overviewBody({ ...JSON.parse(JSON.stringify(require("../source-github").overviewOf(overviewNode))) }, Date.now(), "", { draft: "Half a thought" }).includes(">Half a thought</textarea>")],
			[{ "owner/repo#3": "Half a thought" }, true],
		);
		// The same pending review in the status bar and the warning, whichever
		// kind of file its comments were left on; no view of its own lists them
		{
			const status = fake.statusBarItems.find((i) => i.id === "pullRequests.pendingReviewStatus");
			const contextOf = () => fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.hasPendingReview").at(-1)[2];
			const { views, commands, menus } = require("../package.json").contributes;
			check(
				"no Pending Review view lists the comments: the side bar holds the block, Show Changes From and Files only, no page is registered for it, and its Open Comment command is gone",
				[views.thisPullRequest.map((v) => v.id), "pullRequests.pendingReview" in fake.providers, commands.some((c) => c.command === "pullRequests.openPendingComment"), menus.commandPalette.some((m) => m.command === "pullRequests.openPendingComment")],
				[["pullRequests.block", "pullRequests.changesFrom", "pullRequests.files"], false, false, false],
			);
			check("with no pending review the status bar item is hidden", [status.visible, contextOf()], [false, false]);
			const comments = [
				{ id: "C1", path: "docs/guide.md", line: 12, side: "right", summary: "Reword this", root: "/repo" },
				{ id: "C2", path: "src/a.js", line: 0, file: true, side: "right", summary: "Split this file\nlater", root: "/repo" },
			];
			fake.commandResults["markdownDiff.reviewState"] = () => ({ number: 3, pending: 2, comments });
			await fake.run("pullRequests.reviewChanged");
			await settle();
			check(
				"a pending review shows in the status bar, which offers Finish Review",
				[status.visible, status.text, status.command, contextOf()],
				[true, "$(comment-discussion) 2 pending · Finish Review", "pullRequests.finishReview", true],
			);
			let asked;
			fake.commandResults["markdownDiff.finishReview"] = (arg) => ((asked = arg), undefined);
			{
				const toBox = () => overviewPanel.posted.filter((m) => m.type === "reviewBox").length;
				const picksBefore = fake.messages.filter((m) => m.level === "quickPick").length;
				let before = toBox();
				const opened = await fake.run("pullRequests.finishReview");
				await settle();
				check(
					"Finish Review from the status bar or the Command Palette opens the overview at its review box, asking nothing in a picker",
					[opened, toBox() - before, asked, fake.messages.filter((m) => m.level === "quickPick").length - picksBefore],
					[true, 1, undefined, 0],
				);
				before = toBox();
				check(
					"a thread or page of this pull request is told the overview opened, and one of another pull request or folder is told it didn't, so it asks its own way",
					[await fake.run("pullRequests.finishReview", { folder: "/repo", number: 3 }), await fake.run("pullRequests.finishReview", { folder: "/repo", number: 99 }), await fake.run("pullRequests.finishReview", { folder: "/elsewhere", number: 3 }), toBox() - before],
					[true, false, false, 1],
				);
				check("Finish Review is in the Command Palette whenever the branch has a pull request, not only while comments wait", menus.commandPalette.find((m) => m.command === "pullRequests.finishReview").when, "pullRequests.hasCurrent");
			}
			await fake.run("pullRequests.discardReview");
			await settle();
			check("Discard Review asks Markdown Diff to discard only", asked, { folder: "/repo", discard: true });
			fake.commandResults["markdownDiff.reviewState"] = () => ({ number: 3, pending: 0, comments: [] });
			await fake.run("pullRequests.reviewChanged");
			await settle();
			check("the status bar item goes once none wait", [status.visible, contextOf()], [false, false]);
			{
				let answerSlow;
				fake.commandResults["markdownDiff.reviewState"] = () => new Promise((resolve) => (answerSlow = resolve));
				const slow = fake.run("pullRequests.reviewChanged");
				await settle();
				fake.commandResults["markdownDiff.reviewState"] = () => ({ number: 3, pending: 1, comments: comments.slice(0, 1) });
				await fake.run("pullRequests.reviewChanged");
				await settle();
				answerSlow({ number: 3, pending: 0, comments: [] });
				await slow;
				await settle();
				check(
					"an older answer that comes in after a newer one leaves the newer one shown, so a comment just added keeps its count",
					[status.visible, status.text],
					[true, "$(comment-discussion) 1 pending · Finish Review"],
				);
			}
		}
		await fake.receive({ type: "open", number: 3 });
		check(
			"opening this window's own pull request from the list checks nothing out, and says so",
			[fake.executed.filter((e) => e[0] === "openProject.openPullRequest").length, fake.status.at(-1)],
			[0, "#3 is this window's branch"],
		);
		const css = fs.readFileSync(path.join(__dirname, "..", "media", "page.css"), "utf8");
		const order = (html) => ["title", "actions", "state", "checks"].map((part) => html.indexOf(`class="${part}`));
		check(
			"on hover the buttons sit just left of the state icon and checks mark, which stay, and the title shortens to make room",
			[order(block(shown().html, 3)).every((at, i, all) => at > 0 && (i === 0 || at > all[i - 1])), /:hover \.(state|checks)/.test(css), /\.title \{[^}]*text-overflow: ellipsis/.test(css)],
			[true, false, true],
		);
		fake.checkout("no-pull-request");
		await settle(30);
		const context_ = (key) => fake.executed.filter((e) => e[0] === "setContext" && e[1] === key).at(-1)[2];
		check(
			"a branch with no pull request says so once, with Create pull request, and hides the pending count, Files and Commits",
			[shown().html, shown().message, shown().actions, fake.currentView.description, context_("pullRequests.noCurrent")],
			["", "No pull request for this branch", [{ action: "createPullRequest", label: "Create pull request", primary: true }], undefined, true],
		);
		await fake.receiveCurrent({ type: "createPullRequest" });
		await settle();
		check("Create pull request opens GitHub's page for one, through gh", calls.filter((c) => c === "gh pr create --web").length, 1);
	}
	{
		const { fake, vscode, activate, calls } = start({ fails: "gh: To get started with GitHub CLI, please run:  gh auth login" });
		await activate();
		fake.showCurrent();
		await settle(30);
		const current = fake.currentView.webview.posted.filter((m) => m.type === "render").at(-1);
		const signedIn = (key) => fake.executed.filter((e) => e[0] === "setContext" && e[1] === key).at(-1)[2];
		check(
			"when gh isn't signed in, the list and the block say so in one line with Sign in and Retry, no pending count shows, and Files and Commits show the same",
			[
				[latest(fake).message, latest(fake).actions.map((a) => a.label)],
				[current.message, current.actions.map((a) => a.label)],
				fake.currentView.description,
				signedIn("pullRequests.signedOut"),
				require("../package.json").contributes.viewsWelcome.filter((w) => /signedOut/.test(w.when) && !/!pullRequests\.signedOut/.test(w.when)).map((w) => [w.view, w.when, /command:pullRequests\.signIn/.test(w.contents)]),
			],
			[
				["GitHub CLI isn't signed in.", ["Sign in", "Retry"]],
				["GitHub CLI isn't signed in.", ["Sign in", "Retry"]],
				undefined,
				true,
				[["pullRequests.files", "pullRequests.signedOut", true]],
			],
		);
		const files = fake.treeViews["pullRequests.files"];
		check(
			"Files stays empty with no line of its own, so its Sign in and Retry links show instead of gh's raw words",
			[files.message, (await files.provider.getChildren()).length],
			[undefined, 0],
		);
		const terminals = [];
		vscode.window.createTerminal = ({ name }) => {
			const terminal = { name, sent: [], shown: false };
			terminals.push(terminal);
			return { show: () => (terminal.shown = true), sendText: (text) => terminal.sent.push(text) };
		};
		await fake.receive({ type: "signIn" });
		await settle();
		check("Sign in runs gh's sign-in in a terminal of its own", terminals, [{ name: "GitHub sign in", sent: ["gh auth login"], shown: true }]);
		const asked = calls.filter((c) => c.startsWith("gh api graphql")).length;
		await fake.receive({ type: "retry" });
		await settle(30);
		check("Retry asks GitHub again", calls.filter((c) => c.startsWith("gh api graphql")).length > asked, true);
	}
	{
		const { fake, activate, calls } = start({ list: [pr(1)] });
		await activate();
		await settle(30);
		for (let n = 0; n < 3; n++) {
			fake.fireVisible(false);
			fake.fireVisible(true);
			await settle(30);
		}
		check(
			"who gh is signed in as is asked once per window, not on every refresh",
			[calls.filter((c) => c.startsWith("gh api graphql")).length > 1, calls.filter((c) => c === "gh api user -q .login").length],
			[true, 1],
		);
	}
	{
		const { fake, activate, calls } = start({ list: [pr(1)] });
		await activate();
		await settle(30);
		const lists = () => calls.filter((c) => c.startsWith("gh api graphql") && c.includes("pullRequests(states: OPEN")).length;
		const before = lists();
		for (let n = 0; n < 4; n++) {
			fake.fireVisible(false);
			fake.fireVisible(true);
			await settle(30);
		}
		check("the list shown again and again within seconds asks GitHub once, as coming back to the window does", lists() - before, 1);
	}
	{
		const { fake, activate, calls } = start({ list: [pr(1)] });
		await activate();
		await settle(30);
		const lists = () => calls.filter((c) => c.startsWith("gh api graphql") && c.includes("pullRequests(states: OPEN")).length;
		const realNow = Date.now;
		const later = (ms) => (Date.now = () => realNow() + ms);
		const before = lists();
		await fake.fireWindowState({ focused: true });
		await settle(30);
		const first = lists() - before;
		later(30 * 1000);
		await fake.fireWindowState({ focused: false });
		await fake.fireWindowState({ focused: true });
		await settle(30);
		const halfMinute = lists() - before;
		later(61 * 1000);
		await fake.fireWindowState({ focused: false });
		await fake.fireWindowState({ focused: true });
		await settle(30);
		Date.now = realNow;
		check("coming back to the window asks GitHub for the list at most once a minute", [first, halfMinute, lists() - before], [1, 1, 2]);
	}
	{
		const { fake, vscode, activate, calls } = start({ list: [pr(1)] });
		vscode.window.createTerminal = () => ({ show() {}, sendText() {} });
		await activate();
		await settle(30);
		const users = () => calls.filter((c) => c === "gh api user -q .login").length;
		const before = users();
		await fake.receive({ type: "signIn" });
		fake.fireVisible(false);
		fake.fireVisible(true);
		await settle(30);
		check("after Sign in, who gh is signed in as is asked again", users(), before + 1);
	}
	{
		const { fake, context, activate } = start({ list: [pr(1)], mergedTotal: 57 });
		await activate();
		await settle(30);
		check(
			"the list's one call also counts the repository's merged pull requests, for Merged's header before it's opened, kept for the next window",
			[rows(latest(fake).html).at(-1), context.globalState.get("pullRequests:owner/repo").mergedCount],
			["Merged and closed (57)", 57],
		);
	}
	// The list's keys
	{
		let open = [pr(1), pr(2, { isDraft: true }), pr(3, { isDraft: true }), pr(4, { isDraft: true })].map((p) => ({ ...p, id: `PR_${p.number}` }));
		const { fake, context, activate } = start({ list: () => open });
		await activate();
		await settle(30);
		const groupsShown = () => {
			const shown = {};
			let group;
			for (const r of rows(latest(fake).html)) {
				if (!r.startsWith(" ")) shown[(group = r.replace(/ \(\d+\)$/, ""))] = [];
				else if (r.startsWith("  #")) shown[group].push(Number(r.match(/#(\d+)/)[1]));
			}
			return { Ready: shown.Ready, Draft: shown.Draft, Later: shown["Draft · Later"] };
		};
		const laterClosed = () => latest(fake).html.includes('<div class="group collapsed" data-group="draft-later">');
		check(
			"drafts start in Draft, with an empty Draft · Later under it, closed while Draft has any",
			[groupsShown(), laterClosed()],
			[{ Ready: [1], Draft: [2, 3, 4], Later: [] }, true],
		);
		fake.mutations = [];
		fake.receive({ type: "reorder", number: 3, before: null, group: "draft-later" });
		await settle(30);
		fake.receive({ type: "reorder", number: 2, before: 3 });
		await settle(30);
		check(
			"a draft dragged into Draft · Later moves there on this Mac only, with no change on GitHub, and Later stays closed while Draft has any",
			[groupsShown(), fake.mutations, context.globalState.get("later:owner/repo"), laterClosed()],
			[{ Ready: [1], Draft: [4], Later: [2, 3] }, [], { ready: [], draft: [3, 2] }, true],
		);
		fake.receive({ type: "reorder", number: 4, before: 2 });
		await settle(30);
		check("with Draft empty, Draft · Later shows open", [groupsShown(), laterClosed()], [{ Ready: [1], Draft: [], Later: [4, 2, 3] }, false]);
		fake.receive({ type: "toggle", group: "draft-later" });
		await settle(30);
		const closedByHand = laterClosed();
		fake.receive({ type: "reorder", number: 4, before: null, group: "draft" });
		await settle(30);
		check(
			"closed by hand it stays closed until Draft gets one, which goes back to the rule: closed while Draft has any",
			[closedByHand, groupsShown(), laterClosed(), fake.mutations],
			[true, { Ready: [1], Draft: [4], Later: [2, 3] }, true, []],
		);
		const asOnGitHub = (number, isDraft) => (open = open.map((p) => (p.number === number ? { ...p, isDraft } : p)));
		asOnGitHub(1, true);
		fake.receive({ type: "reorder", number: 1, before: 2 });
		await settle(30);
		check(
			"a Ready pull request dropped into Draft · Later is converted to a draft on GitHub and lands in Later",
			[groupsShown(), fake.mutations],
			[{ Ready: [], Draft: [4], Later: [1, 2, 3] }, [["convertPullRequestToDraft", "id=PR_1"]]],
		);
		open = [...open.filter((p) => p.number !== 3).map((p) => (p.number === 2 ? { ...p, isDraft: false } : p)), pr(5, { isDraft: true })];
		await fake.run("pullRequests.refresh");
		await settle(30);
		asOnGitHub(2, true);
		await fake.run("pullRequests.refresh");
		await settle(30);
		check(
			"a new draft lands at the bottom of Draft, a closed one drops out of Later, and one made ready and then a draft again on GitHub comes back in Draft",
			[groupsShown(), context.globalState.get("later:owner/repo")],
			[{ Ready: [], Draft: [4, 2, 5], Later: [1] }, { ready: [], draft: [1] }],
		);
	}
	{
		let open = [pr(1), pr(2), pr(3), pr(4, { isDraft: true }), pr(5, { isDraft: true })].map((p) => ({ ...p, id: `PR_${p.number}` }));
		const { fake, activate } = start({ list: () => open });
		await activate();
		await settle(30);
		const groupsShown = () => {
			const shown = {};
			let group;
			for (const r of rows(latest(fake).html)) {
				if (!r.startsWith(" ")) shown[(group = r.replace(/ \(\d+\)$/, ""))] = [];
				else if (r.startsWith("  #")) shown[group].push(Number(r.match(/#(\d+)/)[1]));
			}
			return { Ready: shown.Ready, Draft: shown.Draft, Later: shown["Draft · Later"] };
		};
		fake.mutations = [];
		fake.receive({ type: "reorder", number: 1, numbers: [1, 3], before: 2 });
		await settle(30);
		check("several picked pull requests dropped together move as a block, keeping their order", groupsShown(), { Ready: [1, 3, 2], Draft: [4, 5], Later: [] });
		fake.receive({ type: "reorder", number: 5, numbers: [5, 4], before: null, group: "draft-later" });
		await settle(30);
		check("several drafts dropped onto Draft · Later all move there, with no change on GitHub", [groupsShown(), fake.mutations], [{ Ready: [1, 3, 2], Draft: [], Later: [5, 4] }, []]);
		const shownErrors = [];
		fake.vscode.window.showErrorMessage = (text) => (shownErrors.push(text), Promise.resolve());
		fake.mutationFails = { "convertPullRequestToDraft PR_3": "Resource not accessible by integration" };
		open = open.map((p) => (p.number === 2 ? { ...p, isDraft: true } : p));
		fake.receive({ type: "reorder", number: 3, numbers: [3, 2], before: null, group: "draft" });
		await settle(30);
		check(
			"several Ready ones dropped into Draft are each converted on GitHub; one GitHub refuses goes back alone, with its error",
			[groupsShown(), fake.mutations, shownErrors.length, shownErrors.some((t) => t.includes("make #3 a draft"))],
			[{ Ready: [1, 3], Draft: [2], Later: [5, 4] }, [["convertPullRequestToDraft", "id=PR_3"], ["convertPullRequestToDraft", "id=PR_2"]], 1, true],
		);
		fake.mutationFails = undefined;
	}
	{
		let open = [pr(1), pr(2), pr(3), pr(4, { isDraft: true })].map((p) => ({ ...p, id: `PR_${p.number}` }));
		const { fake, context, activate } = start({ list: () => open });
		await activate();
		await settle(30);
		const groupsShown = () => {
			const shown = {};
			let group;
			for (const r of rows(latest(fake).html)) {
				if (!r.startsWith(" ")) shown[(group = r.replace(/ \(\d+\)$/, ""))] = [];
				else if (r.startsWith("  #")) shown[group].push(Number(r.match(/#(\d+)/)[1]));
			}
			return { Ready: shown.Ready, ReadyLater: shown["Ready · Later"], Draft: shown.Draft, DraftLater: shown["Draft · Later"] };
		};
		const closed = (group) => latest(fake).html.includes(`<div class="group collapsed" data-group="${group}">`);
		fake.mutations = [];
		fake.receive({ type: "reorder", number: 2, numbers: [2, 3], before: null, group: "ready-later" });
		await settle(30);
		check(
			"Ready pull requests dragged into Ready · Later move there on this Mac only, and Ready · Later stays closed while Ready has any",
			[groupsShown(), fake.mutations, context.globalState.get("later:owner/repo"), closed("ready-later")],
			[{ Ready: [1], ReadyLater: [2, 3], Draft: [4], DraftLater: [] }, [], { ready: [2, 3], draft: [] }, true],
		);
		open = open.map((p) => (p.number === 3 ? { ...p, isDraft: true } : p));
		fake.receive({ type: "reorder", number: 3, before: null, group: "draft-later" });
		await settle(30);
		check(
			"one dragged from Ready · Later into Draft · Later is converted to a draft on GitHub and lands in Draft · Later",
			[groupsShown(), fake.mutations, context.globalState.get("later:owner/repo")],
			[{ Ready: [1], ReadyLater: [2], Draft: [4], DraftLater: [3] }, [["convertPullRequestToDraft", "id=PR_3"]], { ready: [2], draft: [3] }],
		);
		open = [...open.map((p) => (p.number === 2 ? { ...p, isDraft: true } : p.number === 4 ? { ...p, isDraft: false } : p)), { ...pr(5), id: "PR_5" }];
		await fake.run("pullRequests.refresh");
		await settle(30);
		check(
			"a new pull request, and one made ready on GitHub, land at the bottom of plain Ready, and one in Ready · Later made a draft on GitHub lands in plain Draft",
			groupsShown(),
			{ Ready: [1, 4, 5], ReadyLater: [], Draft: [2], DraftLater: [3] },
		);
	}
	{
		let open = [pr(1), pr(2), pr(3), pr(4, { isDraft: true }), pr(5, { isDraft: true })].map((p) => ({ ...p, id: `PR_${p.number}` }));
		const { fake, activate } = start({ list: () => open });
		await activate();
		await settle(30);
		const groupsShown = () => {
			const shown = {};
			let group;
			for (const r of rows(latest(fake).html)) {
				if (!r.startsWith(" ")) shown[(group = r.replace(/ \(\d+\)$/, ""))] = [];
				else if (r.startsWith("  #")) shown[group].push(Number(r.match(/#(\d+)/)[1]));
			}
			return { Ready: shown.Ready, Draft: shown.Draft, Later: shown["Draft · Later"] };
		};
		fake.mutations = [];
		fake.receive({ type: "reorder", number: 1, numbers: [1, 3], before: 2 });
		await settle(30);
		check("several picked pull requests dropped together move as a block, keeping their order", groupsShown(), { Ready: [1, 3, 2], Draft: [4, 5], Later: [] });
		fake.receive({ type: "reorder", number: 5, numbers: [5, 4], before: null, group: "draft-later" });
		await settle(30);
		check("several drafts dropped onto Draft · Later all move there, with no change on GitHub", [groupsShown(), fake.mutations], [{ Ready: [1, 3, 2], Draft: [], Later: [5, 4] }, []]);
		const shownErrors = [];
		fake.vscode.window.showErrorMessage = (text) => (shownErrors.push(text), Promise.resolve());
		fake.mutationFails = { "convertPullRequestToDraft PR_3": "Resource not accessible by integration" };
		open = open.map((p) => (p.number === 2 ? { ...p, isDraft: true } : p));
		fake.receive({ type: "reorder", number: 3, numbers: [3, 2], before: null, group: "draft" });
		await settle(30);
		check(
			"several Ready ones dropped into Draft are each converted on GitHub; one GitHub refuses goes back alone, with its error",
			[groupsShown(), fake.mutations, shownErrors.length, shownErrors.some((t) => t.includes("make #3 a draft"))],
			[{ Ready: [1, 3], Draft: [2], Later: [5, 4] }, [["convertPullRequestToDraft", "id=PR_3"], ["convertPullRequestToDraft", "id=PR_2"]], 1, true],
		);
		fake.mutationFails = undefined;
	}
	{
		const { listKey } = require("../media/list-keys.js");
		const key = (k, at, count = 5, mods = {}) => listKey({ key: k, ...mods }, at, count);
		check(
			"Up and Down move the selection, stopping at the last block, and Up from the first goes to the search box",
			[key("ArrowDown", 1), key("ArrowDown", 4), key("ArrowDown", -1), key("ArrowUp", 3), key("ArrowUp", 0), key("ArrowDown", -1, 0)],
			[{ move: 2 }, { move: 4 }, { move: 0 }, { move: 2 }, { search: "", up: true }, undefined],
		);
		check("Home and End go to the first and last block", [key("Home", 3), key("End", 1)], [{ move: 0 }, { move: 4 }]);
		check(
			"Enter opens the selected block, Space and Shift+Enter its overview, and with nothing selected they do nothing",
			[key("Enter", 2), key(" ", 2), key("Enter", 2, 5, { shiftKey: true }), key("Enter", -1), key(" ", -1)],
			[{ open: true }, { overview: true }, { overview: true }, undefined, undefined],
		);
		check(
			"a letter goes into the search box and / just focuses it; keys held with Cmd, Ctrl or Alt, other than Alt+Up and Alt+Down, are left to VS Code",
			[key("f", 2), key("/", 2), key("f", 2, 5, { metaKey: true }), key("ArrowLeft", 2, 5, { altKey: true }), key("Tab", 2)],
			[{ search: "f" }, { search: "" }, undefined, undefined, undefined],
		);
		const pageScript = fs.readFileSync(path.join(__dirname, "..", "media", "page.js"), "utf8");
		check(
			"focusing the view puts the keys in the list, with this branch's block selected when nothing shown is",
			[/window\.addEventListener\("focus", \(\) => focusList\(\)\)/.test(pageScript), /classList\.contains\("here"\)/.test(pageScript)],
			[true, true],
		);
	}
	// Open in Worktree on a pull request the list hasn't loaded, as the
	// overview's right-click sends while the list is failing
	{
		const { fake, activate } = start({ fails: "HTTP 502" });
		await activate();
		await settle(30);
		let error;
		await Promise.resolve(fake.run("pullRequests.open", { number: 5, url: "https://github.com/owner/repo/pull/5" })).catch((e) => (error = e.message));
		check(
			"a pull request missing from the list still opens its worktree from its link",
			[error, fake.executed.filter((e) => e[0] === "openProject.openPullRequest")],
			[undefined, [["openProject.openPullRequest", { html_url: "https://github.com/owner/repo/pull/5" }]]],
		);
	}
	// Open in Worktree pressed again, or Enter twice, while the first is still
	// making the worktree
	{
		const { fake, activate } = start({ fails: "HTTP 502" });
		await activate();
		await settle(30);
		let finish;
		const making = new Promise((resolve) => (finish = resolve));
		fake.commandResults["openProject.openPullRequest"] = () => making;
		const first = fake.run("pullRequests.open", { number: 5, url: "https://github.com/owner/repo/pull/5" });
		await settle();
		const second = fake.run("pullRequests.open", { number: 5, url: "https://github.com/owner/repo/pull/5" });
		await settle();
		const asked = fake.executed.filter((e) => e[0] === "openProject.openPullRequest").length;
		finish();
		await Promise.all([first, second]);
		await fake.run("pullRequests.open", { number: 5, url: "https://github.com/owner/repo/pull/5" });
		check(
			"a pull request already being opened in its worktree isn't opened a second time until the first is done",
			[asked, fake.executed.filter((e) => e[0] === "openProject.openPullRequest").length],
			[1, 2],
		);
	}
	{
		let open = [pr(1), pr(2), pr(3, { isDraft: true }), pr(4, { isDraft: true }), pr(5)];
		const { fake, context, activate } = start({ list: () => open });
		await activate();
		await settle(30);
		const groupsShown = () => {
			const shown = {};
			let group;
			for (const r of rows(latest(fake).html)) {
				if (!r.startsWith(" ")) shown[(group = r.replace(/ \(\d+\)$/, ""))] = [];
				else if (r.startsWith("  #")) shown[group].push(Number(r.match(/#(\d+)/)[1]));
			}
			return { Ready: shown.Ready, Draft: shown.Draft };
		};
		fake.receive({ type: "reorder", number: 5, before: 1 });
		await settle(30);
		check(
			"dragging a pull request above another of its group puts it there, switches the list to your order, and keeps that order for the repository",
			[groupsShown(), context.globalState.get("sort"), context.globalState.get("order:owner/repo")],
			[{ Ready: [5, 1, 2], Draft: [3, 4] }, "yours", [5, 1, 2, 3, 4]],
		);
		fake.receive({ type: "reorder", number: 3, before: null });
		await settle(30);
		check("a pull request dropped at the end of its group goes after the group's last", groupsShown(), { Ready: [5, 1, 2], Draft: [4, 3] });
		open = open.map((p) => ({ ...p, id: `PR_${p.number}` }));
		await fake.run("pullRequests.refresh");
		await settle(30);
		fake.mutations = [];
		// What GitHub lists once the change is made, for the refresh after it
		const asOnGitHub = (number, isDraft) => (open = open.map((p) => (p.number === number ? { ...p, isDraft } : p)));
		asOnGitHub(1, true);
		fake.receive({ type: "reorder", number: 1, before: 4, group: "draft" });
		await settle(30);
		check(
			"a Ready pull request dropped into Draft lands there at once, in your order, and is converted to a draft on GitHub",
			[groupsShown(), fake.mutations],
			[{ Ready: [5, 2], Draft: [1, 4, 3] }, [["convertPullRequestToDraft", "id=PR_1"]]],
		);
		fake.mutations = [];
		asOnGitHub(4, false);
		fake.receive({ type: "reorder", number: 4, before: null, group: "ready" });
		await settle(30);
		check(
			"a draft dropped onto the Ready heading goes to the end of Ready and is marked ready for review on GitHub",
			[groupsShown(), fake.mutations],
			[{ Ready: [5, 2, 4], Draft: [1, 3] }, [["markPullRequestReadyForReview", "id=PR_4"]]],
		);
		const shownErrors = [];
		const showError = fake.vscode.window.showErrorMessage;
		fake.vscode.window.showErrorMessage = (text) => (shownErrors.push(text), Promise.resolve());
		fake.mutationFails = { markPullRequestReadyForReview: "Resource not accessible by integration" };
		fake.receive({ type: "reorder", number: 3, before: 5, group: "ready" });
		await settle(30);
		check(
			"when GitHub refuses, the pull request goes back to its group and place, and GitHub's error is shown",
			[groupsShown(), shownErrors.some((t) => t.includes("mark #3 ready for review") && t.includes("Resource not accessible by integration"))],
			[{ Ready: [5, 2, 4], Draft: [1, 3] }, true],
		);
		fake.mutationFails = undefined;
		fake.vscode.window.showErrorMessage = showError;
		open = [pr(1), pr(2), pr(3), pr(4, { isDraft: true }), pr(5), pr(7), pr(6, { isDraft: true })];
		await fake.run("pullRequests.refresh");
		await settle(30);
		check(
			"a draft marked ready keeps its place among the others, and new pull requests go to the bottom, lowest number first",
			groupsShown(),
			{ Ready: [5, 2, 1, 3, 7], Draft: [4, 6] },
		);
		open = [pr(2), pr(3), pr(4, { isDraft: true }), pr(7), pr(6, { isDraft: true })];
		await fake.run("pullRequests.refresh");
		await settle(30);
		check("pull requests merged or closed drop out of the kept order", context.globalState.get("order:owner/repo"), [2, 4, 3, 6, 7]);
	}
	{
		const { listKey } = require("../media/list-keys.js");
		check(
			"Alt+Up and Alt+Down move the selected pull request within its group, and do nothing with none selected",
			[listKey({ key: "ArrowUp", altKey: true }, 2, 5), listKey({ key: "ArrowDown", altKey: true }, 0, 5), listKey({ key: "ArrowDown", altKey: true }, -1, 5)],
			[{ reorder: -1 }, { reorder: 1 }, undefined],
		);
		const page = fs.readFileSync(path.join(__dirname, "..", "media", "page.js"), "utf8");
		check(
			"the page lets a Ready or Draft block be dragged and asks the extension to reorder it",
			[/addEventListener\("dragstart"/.test(page), /addEventListener\("drop"/.test(page), /type: "reorder"/.test(page), /ORDERED_GROUPS = \["ready", "ready-later", "draft", "draft-later"\]/.test(page)],
			[true, true, true, true],
		);
		check(
			"the page lets a block be dropped into the other group, or onto its heading, and says which group it landed in",
			[/group: group \|\| null/.test(page), /header\.dataset\.group\)/.test(page), /classList\.add\("drop-into"\)/.test(page)],
			[true, true, true],
		);
	}
	fs.rmSync(storageRoot, { recursive: true, force: true });
	check.done();
})();
