// Snapshots of the Commits graph: small histories run through the extension
// on real git, drawn by the page's own script, and written as text - each
// row's lane, dot and line colours, branch labels, and which parts of the row
// take a click, a right-click or a drag. A change to any of them fails with
// the lines that differ.
//
// To accept a change on purpose, write the snapshots again:
//   UPDATE_SNAPSHOTS=1 node vscode/extensions/better-git/tests/graph-snapshots.test.js
const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");
const page = require("../commits-page");
const { openPage } = require("./page-dom");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "better-git-snapshots.")));
process.env.HOME = home;
Object.assign(process.env, {
	GIT_AUTHOR_NAME: "Test",
	GIT_AUTHOR_EMAIL: "test@example.com",
	GIT_COMMITTER_NAME: "Test",
	GIT_COMMITTER_EMAIL: "test@example.com",
	GIT_CONFIG_NOSYSTEM: "1",
	FILTER_BRANCH_SQUELCH_WARNING: "1",
});
const SNAPSHOTS = path.join(__dirname, "snapshots", "graph.txt");

const git = (dir, ...args) => childProcess.execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
// Each commit a minute after the last, so every run draws the same order
let clock = Date.parse("2026-03-01T12:00:00Z") / 1000;
const commit = (dir, file, subject) => {
	fs.writeFileSync(path.join(dir, file), `${subject}\n`);
	git(dir, "add", file);
	clock += 60;
	const at = `@${clock} +0000`;
	childProcess.execFileSync("git", ["-C", dir, "commit", "-q", "-m", subject], { env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }, stdio: "pipe" });
	return git(dir, "rev-parse", "HEAD");
};
// A clone of a bare origin with main at "first" and branch feature with a, b
let count = 0;
function repo() {
	const origin = path.join(home, `origin-${++count}.git`);
	const dir = path.join(home, `repo-${count}`);
	git(home, "init", "-q", "--bare", "-b", "main", origin);
	git(home, "clone", "-q", origin, dir);
	commit(dir, "readme.txt", "first");
	git(dir, "push", "-q", "origin", "main");
	git(dir, "remote", "set-head", "origin", "main");
	git(dir, "checkout", "-q", "-b", "feature");
	for (const name of ["a", "b"]) commit(dir, `${name}.txt`, name);
	return dir;
}
const onGitHub = (dir) => {
	git(dir, "config", "remote.origin.pushurl", git(dir, "remote", "get-url", "origin"));
	git(dir, "config", "remote.origin.url", "https://github.com/example/project.git");
};

// The extension in a fake VS Code with the repository open, its Commits view
// posting to a list, on All branches, the graph the snapshots draw
function start(dir) {
	const fake = fakeVscode({ folders: [dir] });
	const { vscode } = fake;
	const nothing = new vscode.EventEmitter();
	fake.view = {
		visible: true,
		description: "",
		posted: [],
		onDidChangeVisibility: nothing.event,
		webview: {
			html: "",
			cspSource: "webview:",
			asWebviewUri: (uri) => vscode.Uri.parse(`webview:${uri.path}`),
			postMessage: async (msg) => (fake.view.posted.push(msg), true),
			onDidReceiveMessage: new vscode.EventEmitter().event,
		},
	};
	fake.rows = () => fake.view.posted.filter((m) => m.type === "rows").at(-1);
	vscode.window.registerWebviewViewProvider = (id, provider) => ((fake.provider = provider), { dispose() {} });
	const ext = load(path.join(__dirname, ".."), vscode);
	const api = ext.activate(fakeContext({ globalStorage: path.join(home, "storage") }));
	api.commits.filter = { branch: "all" };
	api.annotations.avatars.fetch = async () => undefined;
	fake.provider.resolveWebviewView(fake.view);
	return { fake, api };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(ready, ms = 10000) {
	for (const t = Date.now(); !ready() && Date.now() - t < ms; ) await sleep(20);
}
// Every load and GitHub question the view starts, waited out
async function loaded(api, filter) {
	if (filter) api.commits.filter = filter;
	await api.commits.load();
	let merging;
	do {
		merging = api.commits.merging;
		await merging;
	} while (merging !== api.commits.merging);
	await api.commits.ending;
	await settle();
	await api.commits.load();
	await api.commits.ending;
}
// A stand-in for gh answering with these pull requests, by number
function pullsOnGitHub(api, pulls) {
	const byBranch = Object.fromEntries(Object.values(pulls).map((p) => [p.headRefName, p]));
	api.commits.gh = async (command, args) => {
		if (args[0] === "pr") return { err: null, out: "[]" };
		const query = args[3] || "";
		const repository = {};
		if (query.includes("pullRequest(number:")) for (const [, i, n] of query.matchAll(/p(\d+): pullRequest\(number: (\d+)\)/g)) repository[`p${i}`] = pulls[n] || null;
		else if (query.includes("pullRequests(headRefName")) [...query.matchAll(/headRefName: "([^"]+)"/g)].forEach(([, name], i) => (repository[`b${i}`] = { nodes: byBranch[name] ? [byBranch[name]] : [] }));
		return { err: null, out: JSON.stringify({ data: { repository } }) };
	};
	api.commits.openBranches = { at: 0 };
}

// The rows the page draws, as text
const html = page.pageHtml({ cspSource: "x", nonce: "n", script: "s", style: "c" });
const LANE = 14;
const laneOf = (x) => Math.round((Number(x) - LANE / 2) / LANE);
const walk = (node, fn) => {
	fn(node);
	for (const c of node.children || []) walk(c, fn);
};
const takes = (node) => {
	const parts = Object.keys(node.listeners || {}).filter((k) => ["click", "contextmenu", "dragstart"].includes(k));
	if (node.dataset && node.dataset.vscodeContext) parts.push("menu");
	if (node.draggable) parts.push("drag");
	return parts.sort().join(",") || "-";
};
function drawn(rows) {
	const p = openPage(html);
	p.send({ ...rows, github: false, statuses: {} });
	const out = [];
	for (const row of p.doc.querySelectorAll(".commit")) {
		const subject = row.querySelector(".subject") || row.querySelector(".title");
		const name = (subject ? subject.textContent : row.dataset.sha).replace(/\s+/g, " ").trim();
		const dot = row.querySelector(".dot");
		const lines = [];
		const hover = [];
		walk(row.querySelector(".graph"), (n) => {
			if (n.tagName !== "LINE") return;
			const from = laneOf(n.getAttribute("x1"));
			const to = laneOf(n.getAttribute("x2"));
			const cls = n.className;
			if (cls.startsWith("hit")) hover.push(`${from}:${n.dataset.tip || ""}${takes(n) === "-" ? "" : ` [${takes(n)}]`}`);
			else lines.push(`${from}${from === to ? "" : `>${to}`} ${cls}`);
		});
		const chips = row.querySelectorAll(".ref").map((c) => `${c.textContent.trim()}(${c.className.replace(/^ref /, "")})`);
		const graph = row.querySelector(".graph");
		// The gutter: everything in the graph but a lane's own line, whose click
		// focuses its branch and shows on its hover entry instead
		let inGraph = "-";
		walk(graph, (n) => {
			if (!n.className.startsWith("hit") && takes(n) !== "-") inGraph = takes(n);
		});
		out.push(
			[
				`  ${name}`,
				`    dot ${dot ? `${laneOf(dot.getAttribute("cx"))} ${dot.className}` : "-"}${dot && dot.dataset.tip ? ` "${dot.dataset.tip}"` : ""}`,
				`    lines ${[...new Set(lines)].join(" | ") || "-"}`,
				...(hover.length ? [`    hover ${[...new Set(hover)].join(" | ")}`] : []),
				...(chips.length ? [`    chips ${chips.join(" ")}`] : []),
				`    takes row ${takes(row)} / card ${takes(row.querySelector(".card"))} / graph ${inGraph}`,
			].join("\n"),
		);
	}
	return out.join("\n");
}
// Which elements the page's styles give a pointer cursor or a hover colour
function pointerRules() {
	const css = fs.readFileSync(path.join(__dirname, "..", "media", "commits.css"), "utf8");
	const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, selector, body]) => [selector.replace(/\/\*[\s\S]*?\*\//g, "").trim().replace(/\s+/g, " "), body]);
	const pointer = rules.filter(([, body]) => /cursor:\s*pointer/.test(body)).map(([s]) => s);
	const hover = rules.filter(([s, body]) => /:hover/.test(s) && /background/.test(body) && /commit|card/.test(s)).map(([s]) => s);
	return `  cursor: pointer on ${pointer.join(" ; ")}\n  hover background on ${hover.join(" ; ")}`;
}

(async () => {
	const sections = [];
	const snapshot = async (title, dir, setup, filter) => {
		const { fake, api } = start(dir);
		if (setup) setup(api);
		await loaded(api, filter);
		await until(() => fake.rows());
		sections.push(`## ${title}\n${drawn(fake.rows())}`);
	};

	{
		// On main, with feature pushed and open beside it
		const dir = repo();
		git(dir, "push", "-q", "origin", "feature");
		git(dir, "checkout", "-q", "main");
		await snapshot("on main, with an open branch beside it", dir);
	}
	{
		// On feature, after main moved on
		const dir = repo();
		git(dir, "checkout", "-q", "main");
		commit(dir, "m.txt", "main moved on");
		git(dir, "push", "-q", "origin", "main");
		git(dir, "checkout", "-q", "feature");
		commit(dir, "c.txt", "c");
		await snapshot("on a feature branch, main moved on since it left", dir);
	}
	{
		// On main, feature merged with a merge commit
		const dir = repo();
		git(dir, "checkout", "-q", "main");
		commit(dir, "m.txt", "main moved on");
		clock += 60;
		const at = `@${clock} +0000`;
		childProcess.execFileSync("git", ["-C", dir, "merge", "-q", "--no-ff", "-m", "Merge pull request #5 from example/feature", "feature"], { env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }, stdio: "pipe" });
		git(dir, "push", "-q", "origin", "main");
		await snapshot("on main, a branch merged with a merge commit", dir);
	}
	{
		// On main, feature squashed into one commit, its branch still on origin
		const dir = repo();
		git(dir, "push", "-q", "origin", "feature");
		const tip = git(dir, "rev-parse", "feature");
		git(dir, "checkout", "-q", "main");
		git(dir, "merge", "-q", "--squash", "feature");
		const squash = commit(dir, "squash.txt", "feature work (#9)");
		git(dir, "push", "-q", "origin", "main");
		onGitHub(dir);
		const pulls = { 9: { number: 9, state: "MERGED", headRefName: "feature", headRefOid: tip, mergeCommit: { oid: squash } } };
		await snapshot("on main, a squash-merged branch", dir, (api) => pullsOnGitHub(api, pulls));
	}
	{
		// On main, a search that leaves out HEAD
		const dir = repo();
		git(dir, "push", "-q", "origin", "feature");
		git(dir, "checkout", "-q", "main");
		commit(dir, "k.txt", "keep one");
		commit(dir, "o.txt", "other");
		git(dir, "push", "-q", "origin", "main");
		await snapshot("on main, a filter that leaves out HEAD", dir, undefined, { query: "keep", branch: "all" });
	}
	{
		// On main, rewritten after kept's pull request was squashed into it, as
		// re-signing every commit does, so GitHub's merge commit is gone
		const dir = repo();
		git(dir, "checkout", "-q", "-b", "kept", "main");
		const tip = commit(dir, "kept.txt", "kept tip");
		git(dir, "checkout", "-q", "main");
		git(dir, "merge", "-q", "--squash", "kept");
		const before = commit(dir, "kept-squash.txt", "kept work (#21)");
		git(dir, "filter-branch", "-f", "--env-filter", 'export GIT_COMMITTER_DATE="2026-02-02T12:00:00"', "--", "main");
		git(dir, "push", "-q", "-f", "origin", "main");
		onGitHub(dir);
		const pulls = { 21: { number: 21, state: "MERGED", headRefName: "kept", headRefOid: tip, mergeCommit: { oid: before } } };
		await snapshot("on a re-signed main, a merged branch found by its pull request number", dir, (api) => pullsOnGitHub(api, pulls));
	}
	{
		// On a branch sharing no commit with main
		const dir = repo();
		git(dir, "checkout", "-q", "main");
		commit(dir, "m.txt", "main moved on");
		git(dir, "push", "-q", "origin", "main");
		git(dir, "checkout", "-q", "--orphan", "unrelated");
		git(dir, "rm", "-q", "-r", "--cached", ".");
		commit(dir, "u.txt", "unrelated work");
		await snapshot("on a branch sharing no commit with main", dir);
	}
	sections.push(`## the page's pointer targets\n${pointerRules()}`);

	const got = `${sections.join("\n\n")}\n`;
	if (process.env.UPDATE_SNAPSHOTS) {
		fs.mkdirSync(path.dirname(SNAPSHOTS), { recursive: true });
		fs.writeFileSync(SNAPSHOTS, got);
		console.log(`wrote ${path.relative(process.cwd(), SNAPSHOTS)}`);
	}
	const want = fs.existsSync(SNAPSHOTS) ? fs.readFileSync(SNAPSHOTS, "utf8") : "";
	const split = (text) => Object.fromEntries(text.split(/\n(?=## )/).map((s) => [s.split("\n")[0], s.trimEnd()]));
	const [gotBy, wantBy] = [split(got), split(want)];
	for (const title of new Set([...Object.keys(wantBy), ...Object.keys(gotBy)])) {
		const a = (wantBy[title] || "").split("\n");
		const b = (gotBy[title] || "").split("\n");
		const diff = [];
		for (let i = 0; i < Math.max(a.length, b.length); i++)
			if (a[i] !== b[i]) diff.push(`    line ${i + 1}\n      - ${a[i] === undefined ? "(none)" : a[i]}\n      + ${b[i] === undefined ? "(none)" : b[i]}`);
		check(`the graph snapshot matches: ${title.replace(/^## /, "")}${diff.length ? `\n${diff.join("\n")}\n    (UPDATE_SNAPSHOTS=1 to accept)` : ""}`, diff.length, 0);
	}
	check.done();
	fs.rmSync(home, { recursive: true, force: true });
	process.exit(0);
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
