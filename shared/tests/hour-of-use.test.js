// An hour of one window, through the three extensions that ask GitHub -
// Pull Requests, Markdown Diff and Better Git - stays far inside GitHub's
// hourly limits: under 320 of GraphQL's 5,000 points and 1,000 of REST's
// 5,000 requests. A stand-in gh records every call and what it costs, the
// clock is moved by hand, and nothing reaches GitHub.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");
const { queryCost } = require("../query-cost");

const check = checker();
fs.watch = () => ({ close() {} });

const ROOT = path.join(__dirname, "..", "..");
const START = Date.parse("2026-11-16T09:00:00Z");
let now = START;
const realNow = Date.now;
Date.now = () => now;

// Timers run on the same clock: one set for 30 seconds fires once the hour
// has moved 30 seconds on, so the extensions' polling and rechecks run as
// they would, without the test waiting for them
const timers = new Map();
let timerIds = 0;
const virtualTimer = (repeat) => (callback, ms = 0, ...rest) => {
	const id = ++timerIds;
	const every = Math.max(1, Number(ms) || 0);
	timers.set(id, { at: now + every, every: repeat ? every : 0, run: () => callback(...rest) });
	return { id, unref() { return this; }, ref() { return this; }, hasRef: () => false, [Symbol.toPrimitive]: () => id };
};
const clear = (timer) => timer && timers.delete(typeof timer === "object" ? timer.id : timer);
const real = { setTimeout, clearTimeout, setInterval, clearInterval };
Object.assign(global, { setTimeout: virtualTimer(false), setInterval: virtualTimer(true), clearTimeout: clear, clearInterval: clear });
// The clock moved to `to`, each timer due on the way fired at its own time
async function advance(to) {
	for (;;) {
		let next;
		for (const [id, t] of timers) if (t.at <= to && (!next || t.at < next[1].at)) next = [id, t];
		if (!next) break;
		const [id, t] = next;
		now = Math.max(now, t.at);
		if (t.every) t.at += t.every;
		else timers.delete(id);
		try {
			await t.run();
		} catch {}
		await settle(3);
	}
	now = Math.max(now, to);
}
const storage = fs.mkdtempSync(path.join(os.tmpdir(), "hour-of-use-"));

// The queries the extensions send, by name, to say whose a call was
const named = [];
const nameQueries = (where, queries) => {
	for (const [name, query] of Object.entries(queries))
		named.push({ name: `${where} ${name}`, query: typeof query === "function" ? query("o/r") : query });
};
const strip = (query) =>
	String(query)
		.replace(/\s*rateLimit \{ remaining limit resetAt \}/, "")
		.replace(/\s+/g, " ")
		.trim();
const nameOf = (query) => {
	const text = strip(query);
	const found = named.find((q) => strip(q.query) === text);
	if (found) return found.name;
	// Better Git's queries carry one alias per commit, branch or pull request
	if (/\bc0: object\(oid:/.test(text)) return "better-git statusQuery";
	if (/\bb0: pullRequests\(headRefName:/.test(text)) return "better-git branchPullsQuery";
	if (/\bp0: pullRequest\(number:/.test(text)) return "better-git mergedPullsQuery";
	const field = (text.match(/^(?:query|mutation)\b[^{]*\{\s*(\w+)/) || [])[1];
	return `GraphQL ${/^mutation/.test(text) ? "mutation" : "query"} ${field || "?"}`;
};

// Every call: whose it was and what it cost
const spent = [];
let pointsLeft = 5000;
let restLeft = 5000;
const reset = Math.floor((START + 3600 * 1000) / 1000);

// The pull request's branch, `topic`, as git has it: three commits pushed,
// the newest of them still waiting on its checks until FINISHED, and one not
// pushed yet; below them main's own commits, all pushed
const sha = (name) => name.padEnd(40, "0");
const BASE = sha("b7");
const HEAD = sha("a4");
const TOPIC = [
	{ sha: HEAD, subject: "Not pushed yet" },
	{ sha: sha("a3"), subject: "Change, checks running", pending: true },
	{ sha: sha("a2"), subject: "Change" },
	{ sha: sha("a1"), subject: "Change" },
];
const MAIN = Array.from({ length: 20 }, (_, i) => ({ sha: sha(`c${i}`), subject: `Main ${i}` }));
const COMMITS = [...TOPIC, ...MAIN].map((c, i, all) => ({ ...c, parent: (all[i + 1] || { sha: "" }).sha }));
// The checks still running finish 20 minutes into the hour
const FINISHED = START + 20 * 60 * 1000;
const logLine = (c, i) =>
	[c.sha, c.sha.slice(0, 7), c.subject, "ana", String(Math.floor(START / 1000) - i * 600), c.parent, "ana@example.com", "", i === 0 ? "HEAD -> refs/heads/topic" : "", "ana", "ana@example.com"].join("\x1f");

const pull = {
	id: "PR_7",
	number: 7,
	title: "Topic",
	url: "https://github.com/o/r/pull/7",
	headRefName: "topic",
	headRefOid: sha("a3"),
	baseRefName: "main",
	baseRefOid: BASE,
	isDraft: false,
	createdAt: "2026-11-10T09:00:00Z",
	updatedAt: "2026-11-16T08:00:00Z",
	author: { login: "ana" },
	viewerDidAuthor: false,
	files: {
		totalCount: 1,
		pageInfo: { hasNextPage: false },
		nodes: [{ path: "README.md", additions: 1, deletions: 1, changeType: "MODIFIED", viewerViewedState: "UNVIEWED" }],
	},
	commits: {
		pageInfo: {},
		nodes: [
			{
				commit: {
					oid: sha("a3"),
					messageHeadline: "Change",
					committedDate: "2026-11-16T08:00:00Z",
					author: { name: "ana" },
					statusCheckRollup: { state: "SUCCESS" },
				},
			},
		],
	},
	reviews: { nodes: [] },
	reviewThreads: { pageInfo: {}, nodes: [] },
	reviewRequests: { nodes: [] },
	latestReviews: { nodes: [] },
	lastViewed: { nodes: [] },
};
function graphqlAnswer(query) {
	if (/rateLimit/.test(query) || true) {
		const data = {};
		if (/pullRequests\(states: OPEN/.test(query))
			data.repository = { pullRequests: { nodes: [JSON.parse(JSON.stringify(pull))] }, merged: { totalCount: 3 } };
		else if (/open: pullRequests\(headRefName/.test(query))
			data.repository = { open: { nodes: [pull] }, latest: { nodes: [{ number: 7 }] } };
		else if (/pullRequest\(number/.test(query)) data.repository = { pullRequest: pull };
		else if (/nodes\(ids/.test(query)) data.nodes = [];
		else if (/object\(oid:/.test(query)) {
			// Each commit's checks: the running ones until FINISHED
			data.repository = {};
			for (const [, alias, oid] of query.matchAll(/(c\d+): object\(oid: "(\w+)"\)/g)) {
				const commit = COMMITS.find((c) => c.sha === oid);
				const state = commit && commit.pending && now < FINISHED ? "PENDING" : "SUCCESS";
				const conclusion = state === "SUCCESS" ? "SUCCESS" : null;
				data.repository[alias] = { signature: null, statusCheckRollup: { state, contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", conclusion }] } } };
			}
		}
		data.viewer = { login: "me", avatarUrl: "" };
		data.rateLimit = { remaining: pointsLeft, limit: 5000, resetAt: new Date(reset * 1000).toISOString() };
		return JSON.stringify({ data });
	}
}

function gh(args) {
	if (args[0] === "api" && args[1] === "rate_limit")
		return JSON.stringify({
			resources: {
				graphql: { remaining: pointsLeft, limit: 5000, reset },
				core: { remaining: restLeft, limit: 5000, reset },
			},
		});
	if (args[0] === "api" && args[1] === "graphql") {
		const query = (args.find((a) => a.startsWith("query=")) || "").slice(6);
		const cost = /^\s*mutation/.test(query) ? 1 : queryCost(query);
		pointsLeft -= cost;
		spent.push({ who: nameOf(query), graphql: cost, rest: 0, at: now });
		return graphqlAnswer(query);
	}
	if (args[0] === "api") {
		const withHeaders = args[1] === "-i";
		const rest = args.filter((a) => a !== "-i");
		const route =
			rest.filter((a, i) => i > 0 && !a.startsWith("-") && !(rest[i - 1] || "").startsWith("-")).find(Boolean) ||
			rest[1];
		restLeft -= 1;
		spent.push({ who: `REST ${String(route).replace(/\?.*/, "").replace(/\/\d+/g, "/N")}`, graphql: 0, rest: 1 });
		const body =
			route === "user"
				? "me\n"
				: /\/pulls\?state=open/.test(route)
					? JSON.stringify([{ number: 7, title: "Topic", head: { ref: "topic" } }])
					: /comments|reactions/.test(route)
						? "[]"
						: "{}";
		return withHeaders
			? `HTTP/2.0 200 OK\nX-Ratelimit-Limit: 5000\nX-Ratelimit-Remaining: ${restLeft}\nX-Ratelimit-Reset: ${reset}\nX-Ratelimit-Resource: core\n\n${body}`
			: body;
	}
	// gh pr asks GraphQL itself: a point a call
	pointsLeft -= 1;
	spent.push({ who: `gh ${args.slice(0, 2).join(" ")}`, graphql: 1, rest: 0 });
	if (args[0] === "pr" && args[1] === "list") return "[]";
	if (args[0] === "pr" && args[1] === "view") return JSON.stringify({ number: 7, headRefOid: "h7", state: "OPEN" });
	return "";
}

function git(args) {
	const has = (a) => args.includes(a);
	if (has("get-url")) return "git@github.com:o/r.git\n";
	if (has("--abbrev-ref")) return "topic\n";
	if (has("--absolute-git-dir") || has("--git-dir")) return "/repo/.git\n";
	if (has("--show-toplevel")) return "/repo\n";
	if (has("--git-common-dir")) return "/repo/.git\n";
	const line = args.join(" ");
	if (/symbolic-ref .*refs\/remotes\/origin\/HEAD/.test(line)) return "origin/main\n";
	if (has("symbolic-ref")) return "topic\n";
	if (has("merge-base")) return `${BASE}\n`;
	if (has("rev-parse") && has("--verify")) return `${/origin\/main|\bmain\b/.test(line) ? MAIN[0].sha : HEAD}\n`;
	if (has("rev-parse")) return `${HEAD}\nrefs/heads/topic\n`;
	if (has("for-each-ref")) {
		if (line.includes("%(refname) %(objectname)"))
			return `refs/heads/topic ${HEAD}\nrefs/remotes/origin/topic ${sha("a3")}\nrefs/remotes/origin/main ${MAIN[0].sha}\n`;
		if (line.includes("objectname")) return `topic ${HEAD}\norigin/topic ${sha("a3")}\norigin/main ${MAIN[0].sha}\n`;
		return "topic\n";
	}
	// Not pushed: the one commit no remote branch has
	if (has("rev-list") && has("--remotes")) return `${HEAD}\n`;
	if (has("rev-list") && has("--count")) return `${COMMITS.length}\n`;
	if (has("rev-list")) return COMMITS.map((c) => (has("--parents") ? `${c.sha} ${c.parent}` : c.sha)).join("\n");
	if (has("log") && args.some((a) => a.startsWith("--format=%H%x1f%h")))
		return (args.some((a) => a.includes("..")) ? TOPIC : COMMITS).map(logLine).join("\n");
	if (has("log") && has("--format=%H %ct")) return COMMITS.map((c, i) => `${c.sha} ${Math.floor(START / 1000) - i * 600}`).join("\n");
	if (has("log") && args.some((a) => a.startsWith("--format=%H%x1f%s"))) return MAIN.map((c) => `${c.sha}\x1f${c.subject}`).join("\n");
	if (has("ls-files")) return "README.md\nnotes/other.md\n";
	return "";
}

const child_process = {
	execFile(command, args, options, callback) {
		const done = typeof options === "function" ? options : callback;
		let out = "";
		try {
			out = command === "gh" ? gh(args) : command === "git" ? git(args) : "";
		} catch (err) {
			return setImmediate(() => done(err, "", String(err.message)));
		}
		setImmediate(() => done && done(null, out, ""));
		return { on() {}, stdout: { on() {} }, stderr: { on() {} }, kill() {} };
	},
	spawn() {
		const ee = new (require("events").EventEmitter)();
		ee.stdout = new (require("events").EventEmitter)();
		ee.stderr = new (require("events").EventEmitter)();
		ee.stdin = { write() {}, end() {} };
		ee.kill = () => {};
		setImmediate(() => ee.emit("close", 0));
		return ee;
	},
};

// One window: the three extensions activated on one stand-in VS Code
async function openWindow() {
	const fake = fakeVscode({ appRoot: "/app", folders: ["/repo"] });
	const { vscode } = fake;
	fake.views = {};
	vscode.window.registerWebviewViewProvider = (id, provider) => ((fake.views[id] = provider), { dispose() {} });
	vscode.RelativePattern = class {
		constructor(base, pattern) {
			Object.assign(this, { base, pattern });
		}
	};
	vscode.workspace.createFileSystemWatcher = () => ({
		onDidChange: () => ({ dispose() {} }),
		onDidCreate: () => ({ dispose() {} }),
		onDidDelete: () => ({ dispose() {} }),
		dispose() {},
	});
	const visible = new vscode.EventEmitter();
	const webviewView = () => ({
		visible: true,
		show() {},
		onDidChangeVisibility: visible.event,
		onDidDispose: () => ({ dispose() {} }),
		webview: {
			html: "",
			options: {},
			cspSource: "vscode-resource:",
			posted: [],
			postMessage: async () => true,
			onDidReceiveMessage: () => ({ dispose() {} }),
			asWebviewUri: (uri) => uri,
		},
	});
	const extensions = {};
	for (const name of ["pull-requests", "markdown-diff", "better-git"]) {
		const dir = path.join(ROOT, name);
		const context = fakeContext({ globalStorage: path.join(storage, `justinkek.${require(path.join(ROOT, name, "package.json")).name}`) });
		context.extensionUri = vscode.Uri.file(dir);
		context.extensionPath = dir;
		extensions[name] = load(dir, vscode, { child_process });
		try {
			await extensions[name].activate(context);
		} catch (err) {
			console.log(`  (${name} activated with an error: ${err.message})`);
		}
		await settle(20);
	}
	if (!named.length) {
		nameQueries("pull-requests", require("../../pull-requests/source-github").QUERIES);
		nameQueries("markdown-diff", require("../review/review").QUERIES);
		nameQueries("better-git", require("../../better-git/commits-page").QUERIES);
	}
	// The side bar's views shown: the list, This Pull Request and Better Git's commits
	const shown = [];
	for (const [id, provider] of Object.entries(fake.views)) {
		const view = webviewView();
		shown.push(view);
		try {
			await provider.resolveWebviewView(
				view,
				{},
				{ isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) },
			);
		} catch {}
	}
	// and its tree views, This Pull Request's files among them
	const trees = Object.values(fake.treeViews);
	for (const tree of trees) await tree.fireVisible(true);
	await settle(20);
	// A rendered page of the pull request's Markdown file, open the whole time
	vscode.workspace.registerTextDocumentContentProvider("pr", { provideTextDocumentContent: () => "# Title\n\nText." });
	const side = (isBase) =>
		vscode.Uri.parse(`pr:/repo/README.md?${JSON.stringify({ prNumber: 7, fileName: "README.md", isBase })}`);
	vscode.window.tabGroups.activeTabGroup.activeTab = {
		label: "README.md",
		input: new vscode.TabInputTextDiff(side(true), side(false)),
	};
	fake.commandResults["markdown.api.render"] = (text) => `<p>${text}</p>`;
	try {
		await fake.run("markdownDiff.show");
	} catch {}
	await settle(20);
	return { fake, vscode, shown, visible, trees };
}

(async () => {
	let window = await openWindow();
	const editor = (file) => ({
		document: {
			uri: window.vscode.Uri.file(`/repo/${file}`),
			fileName: `/repo/${file}`,
			languageId: "markdown",
			getText: () => "x",
			lineCount: 1,
			lineAt: () => ({ text: "x" }),
		},
		selection: { active: { line: 0 } },
		visibleRanges: [],
		setDecorations() {},
	});
	// 60 minutes: each minute the window is left and come back to, editors
	// change, the side bar is hidden and shown, and every third minute the
	// pull request is switched, which reloads the window
	const switches = new Set(Array.from({ length: 20 }, (_, i) => i * 3 + 1));
	let editorChanges = 0;
	let shownChanges = 0;
	for (let minute = 0; minute < 60; minute++) {
		await advance(START + minute * 60 * 1000);
		// A reload ends the old window's timers with it
		if (switches.has(minute)) {
			timers.clear();
			window = await openWindow();
		}
		window.fake.fireWindowState({ focused: false });
		await advance(now + 1000);
		await window.fake.fireWindowState({ focused: true });
		await settle(10);
		for (let i = 0; i < 4 && editorChanges < 200; i++, editorChanges++) {
			await advance(now + 2000);
			const opened = editor(i % 2 ? "README.md" : "notes/other.md");
			window.vscode.window.visibleTextEditors = [opened];
			window.vscode.window.activeTextEditor = opened;
			await window.fake.fireVisibleEditors();
			await window.fake.fireActiveEditor(opened);
			await settle(5);
		}
		if (minute % 6 === 0 || shownChanges < Math.floor(((minute + 1) * 50) / 60)) {
			for (const view of window.shown) view.visible = false;
			await window.visible.fire();
			for (const tree of window.trees) await tree.fireVisible(false);
			await advance(now + 3000);
			for (const view of window.shown) view.visible = true;
			await window.visible.fire();
			for (const tree of window.trees) await tree.fireVisible(true);
			shownChanges++;
			await settle(5);
		}
	}
	await advance(START + 3600 * 1000);
	await settle(30);
	const total = spent.reduce((sum, s) => ({ graphql: sum.graphql + s.graphql, rest: sum.rest + s.rest }), {
		graphql: 0,
		rest: 0,
	});
	const bySource = {};
	for (const s of spent) {
		bySource[s.who] = bySource[s.who] || { calls: 0, graphql: 0, rest: 0 };
		bySource[s.who].calls++;
		bySource[s.who].graphql += s.graphql;
		bySource[s.who].rest += s.rest;
	}
	const breakdown = Object.entries(bySource)
		.sort((a, b) => b[1].graphql - a[1].graphql || b[1].rest - a[1].rest)
		.map(
			([who, s]) =>
				`    ${String(s.graphql).padStart(5)} points ${String(s.rest).padStart(5)} REST ${String(s.calls).padStart(5)} calls  ${who}`,
		)
		.join("\n");
	const within = total.graphql < 320 && total.rest < 1000;
	check(
		`an hour of one window - 60 focuses, 20 pull request switches, ${editorChanges} editor changes, the side bar shown ${shownChanges} times, a rendered page and the commits page open - costs under 320 GraphQL points and 1,000 REST requests (it cost ${total.graphql} points and ${total.rest} REST requests)`,
		within,
		true,
	);
	if (!within || process.env.HOUR_OF_USE_BREAKDOWN) console.log(`  what it went on:\n${breakdown}`);
	check("and the hour did ask GitHub, so the count is of something", total.graphql > 0, true);
	const asked = (who) => spent.filter((s) => s.who === who);
	check("This Pull Request asked for the pull request's files and commits", asked("pull-requests DETAIL").length > 0, true);
	// Eight windows are open before the running checks finish and thirteen
	// after: each asks about its commits once, and only the running checks are
	// asked again
	const checks = asked("better-git statusQuery");
	const windowsBefore = [0, ...switches].filter((m) => m * 60 * 1000 < FINISHED - START).length;
	const windowsAfter = [...switches].filter((m) => m * 60 * 1000 > FINISHED - START + 60 * 1000).length;
	check("the commits page asked about the running checks again while they ran", checks.filter((s) => s.at < FINISHED).length > windowsBefore, true);
	check("and asked about each finished commit no more than once a window", checks.filter((s) => s.at > FINISHED + 60 * 1000).length <= windowsAfter, true);
	Date.now = realNow;
	Object.assign(global, real);
	fs.rmSync(storage, { recursive: true, force: true });
	check.done();
})();
