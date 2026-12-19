// Loads Pull Requests against a stand-in for VS Code, git and gh, and checks
// the This Pull Request side bar's Files and Commits views: drawn at once from
// the saved copy, grey bars before there is one, GitHub asked while they
// show, a box ticked marking its file viewed, and a file opening as its
// changes since the base. Also checks the GitHub source on its own.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");
const { userFile } = require("../../test-support/user-config");
const { githubSource, detailOf } = require("../source-github");

load(path.join(__dirname, ".."), fakeVscode().vscode);
const jobs = require("../../shared/background-jobs");
const { fileTree, commitFiles, filesInOrder, nextUnviewed, hasNewComments } = require("../this-pull-request");

const check = checker();
const HOUR = 60 * 60 * 1000;
const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "this-pull-request."));

// An open pull request in the list, as GitHub's GraphQL API gives it
const listed = (number, { viewed = 0, files = 3 } = {}) => ({
	number,
	title: `Change ${number}`,
	url: `https://github.com/owner/shop/pull/${number}`,
	headRefName: `branch-${number}`,
	author: { login: "alice" },
	isDraft: false,
	createdAt: iso(48),
	updatedAt: iso(1),
	reviewDecision: "",
	reviewRequests: { nodes: [] },
	commits: { nodes: [] },
	files: { totalCount: files, pageInfo: { hasNextPage: false }, nodes: Array.from({ length: files }, (_, i) => ({ viewerViewedState: i < viewed ? "VIEWED" : "UNVIEWED" })) },
});

// One pull request's files and commits, as GitHub's GraphQL API gives them
const detailNode = (number, files) => ({
	id: `PR_${number}`,
	number,
	baseRefName: "main",
	baseRefOid: "b".repeat(40),
	headRefOid: "h".repeat(40),
	files: { totalCount: files.length, pageInfo: { hasNextPage: false }, nodes: files },
	commits: {
		nodes: [
			{ commit: { oid: "1".repeat(40), messageHeadline: "First step", committedDate: iso(30), author: { name: "Alice A", user: { login: "alice" } }, statusCheckRollup: { state: "SUCCESS" } } },
			{ commit: { oid: "2".repeat(40), messageHeadline: "Second step", committedDate: iso(2), author: { name: "Bob B", user: null }, statusCheckRollup: { state: "FAILURE" } } },
		],
	},
	reviewThreads: { nodes: [{ path: "src/cart/total.js", isResolved: false }, { path: "src/cart/total.js", isResolved: true }] },
});
const changed = (p, changeType = "MODIFIED", viewed = false) => ({ path: p, additions: 3, deletions: 1, changeType, viewerViewedState: viewed ? "VIEWED" : "UNVIEWED" });
const FILES = [changed("src/cart/total.js"), changed("src/cart/tax.js", "ADDED", true), changed("README.md", "MODIFIED"), changed("docs/old.md", "DELETED")];

// A window on /shop, on `branch`, whose gh answers the list with `list` and
// the pull request with `detail`, or what `detail` gives for its number;
// `refuse` makes marking a file viewed fail
function start({ list = [listed(7)], detail = detailNode(7, FILES.map((f) => ({ ...f }))), branch = "branch-7", globalState = {}, refuse, storage, detailHeld, headRefs = "", gitReply, missing = [] }) {
	const fake = fakeVscode({ folders: ["/shop"] });
	// Every file is in the worktree but those `missing` names
	fake.files = { has: (p) => !missing.includes(path.relative("/shop", p)) };
	const { vscode } = fake;
	vscode.RelativePattern = class {
		constructor(base, pattern) {
			Object.assign(this, { base, pattern });
		}
	};
	const head = new vscode.EventEmitter();
	vscode.workspace.createFileSystemWatcher = () => ({ onDidChange: head.event, onDidCreate: () => ({ dispose() {} }), dispose() {} });
	vscode.window.registerWebviewViewProvider = () => ({ dispose() {} });
	fake.checkout = (name) => ((branch = name), head.fire({}));
	const calls = [];
	const child_process = {
		execFile(command, args, options, done) {
			calls.push([command, ...args].join(" "));
			// Bytes come back as a string, decoded as UTF-8, unless asked for as a buffer
			const reply = (out, err) => setImmediate(() => done(err ? new Error(err) : null, Buffer.isBuffer(out) && (options || {}).encoding !== "buffer" ? out.toString("utf8") : out, err || ""));
			const custom = command === "git" && gitReply && gitReply(args);
			if (custom) return reply(...custom);
			if (command === "git" && args.includes("get-url")) return reply("git@github.com:Owner/Shop.git\n");
			if (command === "git" && args.includes("--abbrev-ref")) return reply(branch + "\n");
			if (command === "git" && args.includes("--absolute-git-dir")) return reply("/shop/.git\n");
			if (command === "git" && args.includes("for-each-ref") && args.includes("--points-at")) return reply(headRefs);
			if (command === "git" && args.includes("merge-base")) return reply(args.includes("origin/main") ? "f".repeat(40) + "\n" : args.includes("h".repeat(40)) ? "e".repeat(40) + "\n" : "");
			if (command === "git" && args.includes("diff") && args.includes("--name-status")) return reply("M\tsrc/cart/total.js\n");
			if (command === "git" && args.includes("show")) return reply(`base text of ${args.at(-1)}\n`);
			if (command === "git" && args.includes("diff-tree")) return args.at(-1).startsWith("1") ? reply("A\tsrc/cart/tax.js\nR100\tsrc/old.js\tsrc/cart/total.js\n") : reply("", "bad object");
			if (command === "gh" && args[1] === "user") return reply("me\n");
			const query = args.find((a) => a.startsWith("query=")) || "";
			if (query.includes("markFileAsViewed") || query.includes("unmarkFileAsViewed")) return refuse ? reply("", refuse) : reply("{}");
			const number = Number((args.find((a) => a.startsWith("number=")) || "=").split("=")[1]);
			const answer = typeof detail === "function" ? detail(number) : detail;
			if (query.includes("PullRequestDetail")) return void (detailHeld || Promise.resolve()).then(() => reply(JSON.stringify({ data: { repository: { pullRequest: answer } } })));
			if (command === "gh") return reply(JSON.stringify({ data: { repository: { pullRequests: { nodes: list } } } }));
			reply("");
		},
	};
	const folder = storage || fs.mkdtempSync(path.join(storageRoot, "storage."));
	const context = fakeContext({ globalState, globalStorage: folder });
	context.extensionUri = vscode.Uri.file("/ext");
	// The stand-in git answers here, not in a background job's process
	const extension = load(path.join(__dirname, ".."), vscode, { child_process, "../shared/background-jobs": { ...jobs, jobsOf: () => new jobs.Jobs("") } });
	return { fake, vscode, context, calls, folder, activate: () => extension.activate(context) };
}

// The last value set for the key the Pull button shows on
const behindKey = (fake) => (fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.behind").at(-1) || [])[2];

// A tree view's rows as text, each indented under its parent: a row's
// label, its description, and [x] or [ ] for its box
async function rows(view, element, depth = 0) {
	const out = [];
	for (const child of (await view.provider.getChildren(element)) || []) {
		const item = view.provider.getTreeItem(child);
		const box = item.checkboxState === undefined ? "" : item.checkboxState ? "[x] " : "[ ] ";
		out.push(`${"  ".repeat(depth)}${box}${item.label}${item.description ? ` (${item.description})` : ""}`);
		if (item.collapsibleState === 2) out.push(...(await rows(view, child, depth + 1)));
	}
	return out;
}

// A worktree file opened as the file, in place of its diff: its text, and an
// editor that takes a cursor; opening one is recorded in fake.shown
function asFileEditors(fake) {
	const { vscode } = fake;
	const others = vscode.workspace.openTextDocument;
	vscode.workspace.openTextDocument = async (uri) => (uri.scheme === "file" ? { uri, getText: () => "now\n", lineCount: 2 } : others(uri));
	vscode.workspace.onDidChangeConfiguration = () => ({ dispose() {} });
	vscode.window.showTextDocument = async (doc, options) => {
		fake.shown.push({ uri: doc.uri, options });
		return { document: doc, selection: new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0)), revealRange() {}, setDecorations() {} };
	};
}

const graphqlCalls = (calls, marker) => calls.filter((c) => c.startsWith("gh api graphql") && c.includes(marker));

// The funnel's list opened, the boxes of the filters named flipped, and
// Enter pressed
const filter = (fake, ...names) => {
	fake.answers.push((items) => items.filter((i) => !!i.picked !== names.some((n) => i.label.includes(n))));
	return fake.run("pullRequests.filterFiles");
};

(async () => {
	{
		const tree = fileTree([{ path: "src/cart/total.js" }, { path: "src/cart/tax.js" }, { path: "README.md" }, { path: "docs/guides/setup.md" }, { path: "src/app.js" }]);
		const shape = (nodes, depth = 0) => nodes.flatMap((n) => [`${"  ".repeat(depth)}${n.name}${n.kind === "folder" ? "/" : ""}`, ...(n.children ? shape(n.children, depth + 1) : [])]);
		check("files become a folder tree, folders first, a folder holding only a folder shown as one row", shape(tree), [
			"docs/guides/",
			"  setup.md",
			"src/",
			"  cart/",
			"    tax.js",
			"    total.js",
			"  app.js",
			"README.md",
		]);
		check("git's list of a commit's files gives each change, a renamed file's old path too", commitFiles("A\ta.js\nR087\told.js\tnew.js\nD\tgone.js\n"), [
			{ change: "ADDED", path: "a.js" },
			{ change: "RENAMED", path: "new.js", old: "old.js" },
			{ change: "DELETED", path: "gone.js" },
		]);
		const detail = detailOf(detailNode(7, FILES));
		check(
			"GitHub's pull request becomes its files, with whether each is viewed and its open threads, and its commits newest first",
			[detail.files.map((f) => [f.path, f.change, f.viewed, f.comments]), detail.commits.map((c) => [c.subject, c.author])],
			[
				[
					["src/cart/total.js", "MODIFIED", false, 1],
					["src/cart/tax.js", "ADDED", true, 0],
					["README.md", "MODIFIED", false, 0],
					["docs/old.md", "DELETED", false, 0],
				],
				[
					["Second step", "Bob B"],
					["First step", "alice"],
				],
			],
		);
	}
	{
		// The source with a stand-in for gh: past 100 files the rest are asked
		// for a page at a time, and a file is marked viewed by its pull
		// request's id
		const asked = [];
		const first = detailNode(9, [changed("a.js")]);
		first.files.pageInfo = { hasNextPage: true, endCursor: "c1" };
		const run = async (command, args) => {
			asked.push(args);
			const query = args.find((a) => a.startsWith("query=")) || "";
			if (query.includes("PullRequestDetailFiles"))
				return { out: JSON.stringify({ data: { repository: { pullRequest: { files: { pageInfo: { hasNextPage: false }, nodes: [changed("b.js")] } } } } }) };
			if (query.includes("PullRequestDetail")) return { out: JSON.stringify({ data: { repository: { pullRequest: first } } }) };
			if (query.includes("{ markFileAsViewed")) return { err: "Resource not accessible" };
			return { out: "{}" };
		};
		const source = githubSource({ run, dir: "/shop", repo: "owner/shop" });
		const { detail } = await source.detail(9);
		check("a pull request's files past the first page are asked for and added", detail.files.map((f) => f.path), ["a.js", "b.js"]);
		check("its next page is asked for from where the first ended", asked[1].includes("after=c1") && asked[1].includes("number=9"), true);
		const refused = await source.setViewed("PR_9", "a.js", true);
		const done = await source.setViewed("PR_9", "a.js", false);
		check(
			"marking a file viewed sends its pull request's id and path, and says when GitHub refuses",
			[refused, done, asked[2].includes("id=PR_9") && asked[2].includes("path=a.js"), asked[3].some((a) => a.includes("unmarkFileAsViewed"))],
			[{ error: "Resource not accessible" }, {}, true, true],
		);
		{
			// Several files go in one request per 50, each file a labelled
			// field, and GitHub's error for a field refuses only its file
			const sent = [];
			const many = githubSource({
				run: async (command, args) => {
					const query = args.find((a) => a.startsWith("query=")) || "";
					sent.push({ query, args });
					if (!query.includes("f1:") || !args.includes("p1=b.js")) return { out: "{}" };
					const files = args.filter((a) => /^p\d+=/.test(a));
					return { err: "gh: Could not mark b.js", out: JSON.stringify({ data: Object.fromEntries(files.map((f, n) => [`f${n}`, f === "p1=b.js" ? null : { clientMutationId: null }])), errors: [{ path: ["f1"], message: "Could not mark b.js" }] }) };
				},
				dir: "/shop",
				repo: "owner/shop",
			});
			const three = await many.setViewedMany("PR_9", ["a.js", "b.js", "c.js"], true);
			const one = sent.length;
			const sixty = await many.setViewedMany("PR_9", Array.from({ length: 60 }, (_, n) => (n === 1 ? "b.js" : `f${n}.js`)), false);
			check(
				"marking several files viewed asks GitHub once per 50 files, and only the file GitHub refused comes back",
				[one, three, sent.length - one, sent[1].query.includes("unmarkFileAsViewed"), sixty.refused],
				[1, { refused: [["b.js", "Could not mark b.js"]] }, 2, true, [["b.js", "Could not mark b.js"]]],
			);
		}
		{
			// Past the newest 100 commits and review threads, the older ones are
			// asked for a page at a time and put ahead of them
			const commit = (n) => ({ commit: { oid: String(n).padStart(40, "0"), messageHeadline: `Step ${n}`, committedDate: iso(300 - n), author: { name: "A", user: { login: "alice" } }, statusCheckRollup: null } });
			const thread = (n) => ({ id: `T${n}`, path: "a.js", isResolved: false, comments: { nodes: [] } });
			const range = (from, to, make) => Array.from({ length: to - from }, (_, i) => make(from + i));
			const big = detailNode(10, [changed("a.js")]);
			big.commits = { pageInfo: { hasPreviousPage: true, startCursor: "k100" }, nodes: range(30, 130, commit) };
			big.reviewThreads = { pageInfo: { hasPreviousPage: true, startCursor: "t100" }, nodes: range(20, 120, thread) };
			const before = [];
			const pagedRun = async (command, args) => {
				const query = args.find((a) => a.startsWith("query=")) || "";
				const cursor = (args.find((a) => a.startsWith("before=")) || "").slice(7);
				if (cursor) before.push(cursor);
				const page = (key, nodes) => ({ out: JSON.stringify({ data: { repository: { pullRequest: { [key]: { pageInfo: { hasPreviousPage: false, startCursor: "x" }, nodes } } } } }) });
				if (query.includes("PullRequestDetailCommits")) return page("commits", range(0, 30, commit));
				if (query.includes("PullRequestDetailThreads")) return page("reviewThreads", range(0, 20, thread));
				if (query.includes("PullRequestDetail")) return { out: JSON.stringify({ data: { repository: { pullRequest: big } } }) };
				return { out: "{}" };
			};
			const { detail: paged } = await githubSource({ run: pagedRun, dir: "/shop", repo: "owner/shop" }).detail(10);
			check(
				"a pull request with more than 100 commits and review threads has every one, its commits newest first",
				[paged.commits.length, paged.commits[0].subject, paged.commits.at(-1).subject, paged.files[0].comments, before],
				[130, "Step 129", "Step 0", 120, ["k100", "t100"]],
			);
		}
		const failing = githubSource({ run: async () => ({ err: "gh: not signed in", out: "" }), dir: "/shop", repo: "owner/shop" });
		check("a source that can't reach GitHub says why", [await failing.detail(9), await failing.openPullRequests()], [{ error: "gh: not signed in" }, { error: "gh: not signed in" }]);
	}
	{
		// A window with nothing saved yet: grey bars, never an empty view
		const { fake, activate, calls } = start({});
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		check(
			"the Files view exists with no Collapse All button and its boxes its own, and no Commits view beside it",
			[!!files, !!fake.treeViews["pullRequests.commits"], files.options.showCollapseAll, files.options.manageCheckboxStateManually],
			[true, false, false, true],
		);
		await settle(30);
		check("with nothing saved and the views not showing, GitHub isn't asked for the pull request", graphqlCalls(calls, "PullRequestDetail").length, 0);
		const bars = await files.provider.getChildren();
		check(
			"they show grey bars, not an empty view",
			[bars.length > 2, bars.every((r) => /^━+$/.test(r.label)), fake.fileDecorationProviders.at(-1).provideFileDecoration(bars[0].resourceUri).color.id],
			[true, true, "disabledForeground"],
		);
		files.fireVisible(true);
		await settle(30);
		check("showing the views asks GitHub for the pull request", graphqlCalls(calls, "PullRequestDetail").length, 1);
		check("then its files are drawn as a folder tree with a box for each", await rows(files), [
			"[ ] docs",
			"  [ ] old.md (+3 −1)",
			"[ ] src/cart",
			"  [x] tax.js (+3 −1)",
			"  [ ] total.js (+3 −1 · 1 unresolved)",
			"[ ] README.md (+3 −1)",
		]);
		const decorations = fake.fileDecorationProviders.at(-1);
		const letter = async (label) => {
			const all = await files.provider.getChildren();
			const flat = [...all, ...all.flatMap((n) => n.children || [])];
			const item = files.provider.getTreeItem(flat.find((n) => n.name === label));
			const d = decorations.provideFileDecoration(item.resourceUri);
			return [d.badge, d.color.id, item.resourceUri.scheme];
		};
		check("each file shows its change's letter in git's colour, on rows only this view decorates", [await letter("tax.js"), await letter("old.md")], [
			["A", "gitDecoration.addedResourceForeground", "pullRequests-file"],
			["D", "gitDecoration.deletedResourceForeground", "pullRequests-file"],
		]);
	}
	{
		// The list asked again: the pull request's files and commits asked
		// again only once the list says it changed, a new updated time or head
		const list = [{ ...listed(7), headRefOid: "h".repeat(40) }];
		const { fake, activate, calls } = start({ list });
		const tree = await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		const asks = () => graphqlCalls(calls, "PullRequestDetail(").length;
		const first = asks();
		await tree.refresh();
		await settle(30);
		check("the list asked again with the pull request unchanged doesn't ask for its files and commits again", [first, asks()], [1, 1]);
		list[0].updatedAt = iso(0);
		await tree.refresh();
		await settle(30);
		check("once the list's updated time moves on, its files and commits are asked again", asks(), 2);
		list[0].headRefOid = "9".repeat(40);
		await tree.refresh();
		await settle(30);
		check("and once its head moves on", asks(), 3);
		await fake.run("pullRequests.refresh");
		await settle(30);
		check("Refresh always asks again", asks() > 3, true);
	}
	{
		// A saved copy shows at once; ticking a box marks the file viewed
		const storage = fs.mkdtempSync(path.join(storageRoot, "storage."));
		const saved = path.join(storage, "this-pull-request", "owner__shop", "7.json");
		fs.mkdirSync(path.dirname(saved), { recursive: true });
		fs.writeFileSync(saved, JSON.stringify({ at: iso(2), detail: detailOf(detailNode(7, [changed("saved.js")])) }));
		const cachedList = { at: iso(1), list: [{ number: 7, title: "Saved", url: "u", branch: "branch-7", author: "alice", created: iso(5), updated: iso(1), reviewers: [], files: 1, viewed: 0 }] };
		const { fake, activate, calls, context } = start({ storage, globalState: { "pullRequests:owner/shop": cachedList } });
		const tree = await activate();
		const files = fake.treeViews["pullRequests.files"];
		check("the saved copy of the pull request's files is drawn before GitHub is asked", [await rows(files), files.description], [["[ ] saved.js (+3 −1)"], "updated 2 hours ago"]);
		files.fireVisible(true);
		await settle(30);
		check("then GitHub's answer replaces it, and is saved for the next window", [(await rows(files)).length, JSON.parse(fs.readFileSync(saved, "utf8")).detail.files.length], [6, 4]);
		check("the list's bar follows the pull request's files", [tree.list[0].files, tree.list[0].viewed], [4, 1]);
		{
			const asks = () => graphqlCalls(calls, "PullRequestDetail(").length;
			const before = asks();
			files.fireVisible(false);
			files.fireVisible(true);
			await settle(30);
			check("showing Files again within 5 seconds doesn't ask GitHub again", asks(), before);
		}
		const all = await files.provider.getChildren();
		const total = all.find((n) => n.name === "src/cart").children.find((n) => n.name === "total.js");
		files.fireCheckbox([[total, fake.vscode.TreeItemCheckboxState.Checked]]);
		await settle(30);
		const mark = graphqlCalls(calls, "markFileAsViewed").at(-1);
		check(
			"ticking a file's box marks it viewed on GitHub, ticks it at once, moves the list's bar and saves it",
			[
				mark.includes("id=PR_7") && mark.includes("path=src/cart/total.js") && !mark.includes("unmark"),
				(await rows(files)).find((r) => r.includes("total.js")),
				tree.list[0].viewed,
				context.globalState.get("pullRequests:owner/shop").list[0].viewed,
				JSON.parse(fs.readFileSync(saved, "utf8")).detail.files.find((f) => f.path === "src/cart/total.js").viewed,
			],
			[true, "  [x] total.js (+3 −1 · 1 unresolved)", 2, 2, true],
		);
		const folder = all.find((n) => n.name === "src/cart");
		files.fireCheckbox([[folder, fake.vscode.TreeItemCheckboxState.Unchecked]]);
		await settle(30);
		const unmarked = graphqlCalls(calls, "unmarkFileAsViewed");
		check(
			"unticking a folder marks every file in it not viewed, in one request to GitHub",
			[unmarked.length, ["src/cart/tax.js", "src/cart/total.js"].every((f) => new RegExp(`p\\d=${f}`).test(unmarked[0])), (await rows(files)).filter((r) => r.includes("cart") || r.includes(".js"))],
			[1, true, ["[ ] src/cart", "  [ ] tax.js (+3 −1)", "  [ ] total.js (+3 −1 · 1 unresolved)"]],
		);
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		const diff = fake.executed.find((e) => e[0] === "vscode.diff");
		const left = diff[1];
		check(
			"a file opens as its changes since where the branch left main, against the file in this worktree",
			[left.scheme, JSON.parse(left.query), diff[2].fsPath, diff[3]],
			["pullRequests-git", { dir: "/shop", ref: "f".repeat(40), file: "src/cart/total.js" }, "/shop/src/cart/total.js", "total.js (#7)"],
		);
		const provider = fake.contentProviders.find((c) => c.scheme === "pullRequests-git").provider;
		check(
			"the old side is the file's text at that commit, from git; an added file's is empty",
			[await provider.provideTextDocumentContent(left), await provider.provideTextDocumentContent(fake.vscode.Uri.from({ scheme: "pullRequests-git", path: "/x", query: JSON.stringify({ dir: "/shop", ref: "" }) }))],
			[`base text of ${"f".repeat(40)}:src/cart/total.js\n`, ""],
		);
		await fake.run("pullRequests.openFile", "docs/old.md");
		const removed = fake.executed.at(-1);
		check(
			"a deleted file opens its text at the base on its own, in a plain text editor",
			[removed[0], removed[1].scheme, JSON.parse(removed[1].query), removed[2]],
			["vscode.openWith", "pullRequests-git", { dir: "/shop", ref: "e".repeat(40), file: "docs/old.md" }, "default"],
		);
		await fake.run("pullRequests.openFile", "src/cart/tax.js");
		const added = fake.executed.at(-1);
		check("an added file opens on its own, the file in this worktree in a text editor", [added[0], added[1].fsPath], ["vscode.open", "/shop/src/cart/tax.js"]);
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputText(added[1]) };
		fake.fireTabsChanged({});
		await settle();
		await tree.thisPullRequest.setViewed(["src/cart/tax.js"], false);
		await fake.run("pullRequests.markViewed");
		await settle(30);
		check(
			"Cmd+Enter in an added file opened from Files marks it viewed, as in a diff",
			[fake.executed.filter((e) => e[0] === "setContext").at(-1), (await rows(files)).find((r) => r.includes("tax.js"))],
			[["setContext", "pullRequests.inPullRequestDiff", true], "  [x] tax.js (+3 −1)"],
		);
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputTextDiff(left, diff[2]) };
		fake.fireTabsChanged({});
		await settle();
		check("a diff opened from Files sets the key Cmd+Enter's binding looks for", fake.executed.filter((e) => e[0] === "setContext").at(-1), ["setContext", "pullRequests.inPullRequestDiff", true]);
		await fake.run("pullRequests.markViewed");
		await settle(30);
		check("Cmd+Enter in it marks its file viewed", (await rows(files)).find((r) => r.includes("total.js")), "  [x] total.js (+3 −1 · 1 unresolved)");
		// Space on a file in Files: its key hands the command the row the
		// keyboard is on
		const space = require("../package.json").contributes.keybindings.find((k) => k.command === "pullRequests.toggleViewedInFiles");
		check(
			"Space in Files, on a file and not a folder, ticks the row the keyboard is on",
			space && [space.key, space.args, /focusedView == 'pullRequests\.files'/.test(space.when), /!treeElementCanExpand && !treeElementCanCollapse/.test(space.when)],
			["space", { $treeViewId: "pullRequests.files", $focusedTreeItem: true }, true, true],
		);
		const cartRow = async () => (await files.provider.getChildren()).find((n) => n.name === "src/cart");
		const totalRow = async () => (await cartRow()).children.find((n) => n.name === "total.js");
		await Promise.resolve(fake.run("pullRequests.toggleViewedInFiles", await totalRow())).catch(() => {});
		await settle(30);
		check("Space on a viewed file unticks it", (await rows(files)).find((r) => r.includes("total.js")), "  [ ] total.js (+3 −1 · 1 unresolved)");
		await Promise.resolve(fake.run("pullRequests.toggleViewedInFiles", await totalRow())).catch(() => {});
		await settle(30);
		check("and again ticks it", (await rows(files)).find((r) => r.includes("total.js")), "  [x] total.js (+3 −1 · 1 unresolved)");
		await Promise.resolve(fake.run("pullRequests.toggleViewedInFiles", await cartRow())).catch(() => {});
		await settle(30);
		check("on a folder it does nothing, Space opening and closing it as before", (await rows(files)).find((r) => r.includes("total.js")), "  [x] total.js (+3 −1 · 1 unresolved)");
		// Show Commits: Cmd+6's overlay with only this pull request's commits,
		// else GitHub's Commits tab
		fake.vscode.commands.getCommands = async () => ["betterGit.showPullRequestCommits"];
		await fake.run("pullRequests.showCommits");
		check(
			"Show Commits opens Cmd+6 on the pull request's own commits, from its head to its base",
			fake.executed.filter((e) => e[0] === "betterGit.showPullRequestCommits").at(-1),
			["betterGit.showPullRequestCommits", { number: 7, head: tree.thisPullRequest.detail.headOid, base: tree.thisPullRequest.detail.baseOid }],
		);
		fake.vscode.commands.getCommands = async () => [];
		await fake.run("pullRequests.showCommits");
		check("and GitHub's Commits tab when Better Git isn't installed", fake.opened.at(-1), "https://github.com/owner/shop/pull/7/commits");
		const commitRows = tree.thisPullRequest.detail.commits.map((commit) => ({ kind: "commit", commit }));

		// Two commits compared: the newest row, then the older one picked
		const fileNames = async () => (await rows(files)).filter((r) => /\.(js|md)\b/.test(r)).map((r) => r.trim().replace(/^\[.\] /, "").split(" ")[0]);
		const allNames = await fileNames();
		fake.answers.push((items) => items[1]);
		await fake.run("pullRequests.compareFrom", commitRows[0]);
		await settle(30);
		const unchangedRows = async () => (await rows(files)).filter((r) => r.includes("unchanged")).map((r) => r.trim().replace(/^\[.\] /, "").split(" ")[0]);
		check(
			"Compare Changes From Here keeps every file listed, marks the ones not changed from before the older commit to the newer, and says which commits",
			[await fileNames(), await unchangedRows(), files.description.split(" · ")[0], calls.filter((c) => c.includes("diff --name-status -M 1111111111111111111111111111111111111111^ " + "2".repeat(40))).length > 0],
			[allNames, ["old.md", "tax.js", "README.md"], "1111111..2222222", true],
		);
		check(
			"Show Changes From turns blue while commits are compared",
			fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.commitRangeOn").at(-1)[2],
			true,
		);
		{
			const readme = (await files.provider.getChildren()).find((n) => n.name === "README.md");
			const decoration = fake.fileDecorationProviders[0].provideFileDecoration(files.provider.getTreeItem(readme).resourceUri);
			check("a file the compared commits don't change is greyed out, keeping its change's letter", [decoration.badge, decoration.color.id, decoration.tooltip], ["M", "disabledForeground", "Modified, no changes in these commits"]);
			const before = fake.executed.length;
			const messages = fake.messages.length;
			await fake.run("pullRequests.openFile", "README.md");
			const note = fake.panels.at(-1);
			check(
				"opening it shows a page in place of the diff saying so, with an Open Whole Diff link, and no pop-up",
				[note.title, note.webview.html.includes("No changes in these commits: the commits 1111111..2222222"), note.webview.html.includes('href="command:pullRequests.openWholeDiff?%5B%22README.md%22%5D"'), note.options.enableCommandUris, fake.messages.length === messages, fake.executed.slice(before).some((e) => e[0] === "vscode.diff")],
				["README.md (no changes)", true, true, ["pullRequests.openWholeDiff", "pullRequests.loadHeldDiff", "pullRequests.openHeldFile", "pullRequests.markFileViewed", "pullRequests.markGeneratedViewed", "reviewComments.commentOnFile"], true, false],
			);
			await fake.run("pullRequests.openFile", "docs/old.md");
			check("another unchanged file reuses the same page, as a preview tab is", [fake.panels.at(-1) === note, note.title, note.revealed], [true, "old.md (no changes)", 1]);
			await fake.run("pullRequests.openWholeDiff", "README.md");
			const whole = fake.executed.filter((e) => e[0] === "vscode.diff").at(-1);
			check("Open Whole Diff opens its whole change, from where the branch left main, and closes the page", [JSON.parse(whole[1].query).ref, whole[3], note.disposed], ["f".repeat(40), "README.md (#7)", true]);
			check("the title counts the files the commits change", files.description.split(" · ").slice(0, 2), ["1111111..2222222", "1 of 4 files changed"]);
			await fake.run("pullRequests.openFile", "src/cart/total.js");
			await fake.run("pullRequests.nextFile");
			check("Cmd+E with no changed file after this one says so in the status bar", fake.status.at(-1), "No more changed files in these commits");
		}
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		const rangeDiff = fake.executed.filter((e) => e[0] === "vscode.diff").at(-1);
		check(
			"a file opens as what changed between the two commits, both sides from git",
			[JSON.parse(rangeDiff[1].query).ref, JSON.parse(rangeDiff[2].query).ref, rangeDiff[3]],
			[`${"1".repeat(40)}^`, "2".repeat(40), "total.js (1111111..2222222)"],
		);
		await fake.run("pullRequests.stopComparing");
		await settle(30);
		check(
			"Stop Comparing lists every file again, and its button goes",
			[await fileNames(), fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.comparingCommits").map((e) => e[2]).slice(-2)],
			[allNames, [true, false]],
		);

		// The right-click entries and title buttons GitHub's Files and Commits had
		const fileRow = (await files.provider.getChildren()).find((n) => n.name === "src/cart").children.find((n) => n.name === "total.js");
		await fake.run("pullRequests.openLocalFile", fileRow);
		check("Open File in Editor opens the worktree file in a text editor", [fake.executed.at(-1)[0], fake.executed.at(-1)[1].fsPath, fake.executed.at(-1)[2]], ["vscode.openWith", "/shop/src/cart/total.js", "default"]);
		const readmeRow = (await files.provider.getChildren()).find((n) => n.name === "README.md");
		await fake.run("pullRequests.exportPdf", readmeRow);
		await fake.run("pullRequests.exportText", readmeRow);
		check(
			"Export as PDF and Export as Text export the worktree's copy of a Markdown file, as Markdown Diff does",
			fake.executed.slice(-2).map((e) => [e[0], e[1].fsPath]),
			[["markdownDiff.exportPdf", "/shop/README.md"], ["markdownDiff.exportText", "/shop/README.md"]],
		);
		await fake.run("pullRequests.exportChanges", readmeRow);
		const changesExport = fake.executed.at(-1);
		check(
			"Export Changes as PDF gives Markdown Diff the file's diff from the pull request's base to the worktree, with no page open",
			[changesExport[0], changesExport[1].original.scheme, JSON.parse(changesExport[1].original.query).ref, changesExport[1].modified.fsPath, changesExport[1].comparedWith, changesExport[1].pullRequest],
			["markdownDiff.exportChanges", "pullRequests-git", "f".repeat(40), "/shop/README.md", "the pull request's base (fffffff)", 7],
		);
		const exportsBefore = fake.executed.length;
		await fake.run("pullRequests.exportPdf", "docs/old.md");
		await fake.run("pullRequests.exportChanges", "docs/old.md");
		check("a file the pull request deletes has no worktree copy to export", fake.executed.length, exportsBefore);
		const exportEntries = require("../package.json").contributes.menus["view/item/context"].filter((m) => /^pullRequests\.export(?!Folder)/.test(m.command));
		const offeredOn = (m) => new RegExp(m.when.match(/viewItem =~ \/(.+?)\/ /)[1]);
		const rowContext = (node) => files.provider.getTreeItem(node).contextValue;
		check(
			"the Files list's rows say which are Markdown, which its menu is told, as it isn't told the file's extension",
			exportEntries.map((m) => [
				m.command,
				/resource/.test(m.when),
				offeredOn(m).test(rowContext(readmeRow)),
				offeredOn(m).test(rowContext(fileRow)),
				offeredOn(m).test("pullRequestFile:DELETED:markdown"),
				m.when.includes("!pullRequests.viewingMerged"),
			]),
			[
				["pullRequests.exportPdf", false, true, false, false, true],
				["pullRequests.exportChanges", false, true, false, false, true],
				["pullRequests.exportText", false, true, false, false, true],
			],
		);
		await fake.run("pullRequests.openFileOnGitHub", fileRow);
		await fake.run("pullRequests.openFileOnGitHub", "docs/old.md");
		check("Open File on GitHub opens it at the head, a deleted one where the branch left its base", fake.opened.slice(-2), [
			`https://github.com/owner/shop/blob/${"h".repeat(40)}/src/cart/total.js`,
			`https://github.com/owner/shop/blob/${"e".repeat(40)}/docs/old.md`,
		]);
		fake.clipboardText = "";
		await fake.run("pullRequests.copyGitHubFileLink", fileRow);
		const fileLink = fake.clipboardText;
		await fake.run("pullRequests.copyGitHubPullRequestFileLink", fileRow);
		check("Copy GitHub File Link copies the file on the branch, Copy GitHub PR File Link the file in the Files changed tab", [fileLink, fake.clipboardText], [
			"https://github.com/owner/shop/blob/branch-7/src/cart/total.js",
			`https://github.com/owner/shop/pull/7/files#diff-${require("crypto").createHash("sha256").update("src/cart/total.js").digest("hex")}`,
		]);
		await fake.run("pullRequests.openDiffOnGitHub", fileRow);
		await fake.run("pullRequests.openDiffOnGitHub", "docs/old.md");
		const diffAnchor = (p) => `https://github.com/owner/shop/pull/7/files#diff-${require("crypto").createHash("sha256").update(p).digest("hex")}`;
		check("Open Diff on GitHub opens the file in the pull request's Files changed tab, a deleted one too", fake.opened.slice(-2), [diffAnchor("src/cart/total.js"), diffAnchor("docs/old.md")]);
		await fake.run("pullRequests.openOriginalFile", fileRow);
		const original = fake.executed.at(-1);
		check("Open Original File opens its text at the base on its own", [original[0], JSON.parse(original[1].query).ref, original[2]], ["vscode.openWith", "e".repeat(40), "default"]);
		await fake.run("pullRequests.compareHeadWithLocal", fileRow);
		const headDiff = fake.executed.at(-1);
		check("Compare Pull Request Head with Local diffs the pushed head against the worktree", [headDiff[0], JSON.parse(headDiff[1].query).ref, headDiff[2].fsPath], ["vscode.diff", "h".repeat(40), "/shop/src/cart/total.js"]);
		await fake.run("pullRequests.openAllChanges");
		const changes = fake.executed.at(-1);
		check(
			"Open All Changes shows every file's changes in one editor, an added file with only its new side and a deleted one with only its old side",
			[changes[0], changes[2].map(([label, left, right]) => [label.fsPath, left && JSON.parse(left.query).ref, right && right.scheme])],
			[
				"vscode.changes",
				[
					["/shop/src/cart/total.js", "f".repeat(40), "file"],
					["/shop/src/cart/tax.js", undefined, "file"],
					["/shop/README.md", "f".repeat(40), "file"],
					["/shop/docs/old.md", "e".repeat(40), undefined],
				],
			],
		);
		check(
			"the pull request's worktree files are known, for Open Pull Request Diff on a file opened in the Explorer",
			fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.changedFiles").at(-1)[2],
			["/shop/src/cart/total.js", "/shop/src/cart/tax.js", "/shop/README.md"],
		);
		fake.vscode.window.activeTextEditor = { document: { uri: fake.vscode.Uri.file("/shop/README.md") } };
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = undefined;
		await fake.run("pullRequests.openDiffFromEditor");
		check("Open Pull Request Diff opens the file in front as its row does", fake.executed.at(-1)[0], "vscode.diff");
		const tab = (input) => ({ input });
		fake.vscode.window.tabGroups.all = [
			{ tabs: [tab(new fake.vscode.TabInputTextDiff(left, diff[2])), tab(new fake.vscode.TabInputText(fake.vscode.Uri.file("/shop/README.md"))), tab(new fake.vscode.TabInputText(fake.vscode.Uri.file("/shop/other.js")))] },
		];
		fake.closedTabs = [];
		await fake.run("pullRequests.closeEditors");
		check("Close All Pull Request Editors closes its diffs and files, nothing else", fake.closedTabs.length, 2);
		await filter(fake, "Not Yet Viewed");
		const contextNow = (key) => (fake.executed.filter((e) => e[0] === "setContext" && e[1] === key).at(-1) || [])[2];
		check(
			"the funnel's Not Yet Viewed leaves viewed files out, is kept for the next window, says so in the title and turns the funnel blue",
			[(await rows(files)).some((r) => r.includes("total.js")), context.globalState.get("pullRequests.hideViewedFiles"), files.description.startsWith("not yet viewed"), contextNow("pullRequests.filesFiltered")],
			[false, true, true, true],
		);
		fake.answers.push(undefined);
		await fake.run("pullRequests.filterFilesOn");
		const funnel = fake.messages.filter((m) => m.level === "quickPick").at(-1);
		check(
			"the funnel is one list with a box per filter, the ones on ticked, and offers to clear them",
			[funnel.options.canPickMany, funnel.items.map((i) => [i.label, !!i.picked])],
			[true, [["$(search) By Name…", false], ["Not Yet Viewed", true], ["Has Comments", false], ["Hide Renamed Files", false], ["Only Files I Own", false], ["$(clear-all) Clear All Filters", false]]],
		);
		fake.answers.push((items) => items.filter((i) => i.label === "Has Comments" || i.label === "Not Yet Viewed"));
		await fake.run("pullRequests.filterFilesOn");
		check(
			"ticking several boxes at once turns each on in one go",
			[context.globalState.get("pullRequests.hideViewedFiles"), context.globalState.get("pullRequests.onlyCommentedFiles"), fake.messages.filter((m) => m.level === "quickPick").length - fake.messages.filter((m) => m.level === "quickPick").indexOf(funnel)],
			[true, true, 2],
		);
		fake.answers.push(undefined);
		await fake.run("pullRequests.filterFiles");
		check("Escape leaves the filters as they were", [context.globalState.get("pullRequests.hideViewedFiles"), context.globalState.get("pullRequests.onlyCommentedFiles")], [true, true]);
		fake.answers.push([]);
		await fake.run("pullRequests.filterFiles");
		check("Enter with no box ticked turns every filter off", [context.globalState.get("pullRequests.hideViewedFiles"), context.globalState.get("pullRequests.onlyCommentedFiles")], [false, false]);
		await filter(fake, "Has Comments");
		await filter(fake, "Not Yet Viewed");
		await filter(fake, "Has Comments");
		await filter(fake, "Not Yet Viewed");
		check("ticking it again lists every file and turns the funnel grey", [(await rows(files)).length, contextNow("pullRequests.filesFiltered")], [6, false]);
		await fake.run("pullRequests.viewFilesAsList");
		check(
			"View as List lists every file by its path, its folder beside it",
			await rows(files),
			["[ ] old.md (docs · +3 −1)", "[ ] README.md (+3 −1)", "[x] tax.js (src/cart · +3 −1)", "[x] total.js (src/cart · +3 −1 · 1 unresolved)"],
		);
		await fake.run("pullRequests.viewFilesAsTree");
		const menus = require("../package.json").contributes.menus;
		check(
			"the Files and diff menus have GitHub's entries that suit them, and the copy and reveal entries a file or folder row had from Open Project",
			[
				menus["view/item/context"].map((m) => m.command),
				menus["editor/title"].map((m) => m.command),
				menus["editor/title/context"].map((m) => m.command),
			],
			[
				["pullRequests.openLocalFile", "pullRequests.openLocalFile", "pullRequests.openFileOnGitHub", "pullRequests.openDiffOnGitHub", "pullRequests.openOriginalFile", "pullRequests.copyGitHubFileLink", "pullRequests.copyGitHubPullRequestFileLink", "pullRequests.compareHeadWithLocal", "pullRequests.exportPdf", "pullRequests.exportChanges", "pullRequests.openFolderOnGitHub", "pullRequests.copyGitHubFolderLink", "pullRequests.exportFolderZip", "pullRequests.exportText", "pullRequests.revealFileInOS", "pullRequests.revealFileInExplorer", "pullRequests.copyFile", "pullRequests.copyFilePath", "pullRequests.copyFileRelativePath", "pullRequests.revealFileInOS", "pullRequests.revealFileInExplorer", "pullRequests.copyFilePath", "pullRequests.copyFileRelativePath", "pullRequests.copyFileName"],
				["pullRequests.showInFile", "pullRequests.showAsDiff", "pullRequests.refreshOverview", "pullRequests.refreshChecks", "pullRequests.sort", "pullRequests.refresh", "pullRequests.openLocalFile", "pullRequests.markViewed", "pullRequests.markNotViewed", "pullRequests.openDiffFromEditor"],
				["pullRequests.closeEditors", "pullRequests.copyFileName"],
			],
		);
		fake.checkout("no-pull-request");
		await settle(30);
		check("a branch with no pull request says so", [await rows(files), files.message], [[], "No pull request for this branch"]);
	}
	{
		// GitHub refusing a mark puts the box back
		const { fake, activate } = start({ refuse: "Resource not accessible" });
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		const readme = (await files.provider.getChildren()).find((n) => n.name === "README.md");
		files.fireCheckbox([[readme, fake.vscode.TreeItemCheckboxState.Checked]]);
		await settle(30);
		check(
			"a mark GitHub refuses is put back, and says why",
			[(await rows(files)).find((r) => r.includes("README")), fake.messages.at(-1).text],
			["[ ] README.md (+3 −1)", "Couldn't mark README.md viewed: Resource not accessible"],
		);
	}
	{
		// A box ticked while GitHub is asked again stays ticked when the
		// answer, sent before the tick, comes back
		const storage = fs.mkdtempSync(path.join(storageRoot, "storage."));
		const first = start({ storage });
		await first.activate();
		first.fake.treeViews["pullRequests.files"].fireVisible(true);
		await settle(30);
		let release;
		const { fake, activate } = start({ storage, detailHeld: new Promise((r) => (release = r)) });
		const tree = await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(10);
		await tree.thisPullRequest.setViewed(["README.md"], true);
		release();
		await settle(30);
		check("a box ticked while GitHub is asked again stays ticked after its answer", (await rows(files)).at(-1), "[x] README.md (+3 −1)");
	}
	{
		// An added Markdown file opens rendered on its own, as the GitHub Pull
		// Requests extension opens one through Markdown Diff
		const { fake, activate } = start({ detail: detailNode(7, [changed("docs/guide.md", "ADDED")]) });
		await activate();
		fake.treeViews["pullRequests.files"].fireVisible(true);
		await settle(30);
		await fake.run("pullRequests.openFile", "docs/guide.md");
		const opened = fake.executed.at(-1);
		check(
			"an added Markdown file opens on its own in Markdown Diff's rendered view, with no diff",
			[opened[0], opened[1].fsPath, opened[2], fake.executed.some((e) => e[0] === "vscode.diff")],
			["vscode.openWith", "/shop/docs/guide.md", "markdownDiff.file", false],
		);
	}
	{
		// Shown since you viewed each file, an added Markdown file never viewed
		// still opens rendered, from the worktree so its page has its comments
		const { fake, activate } = start({ detail: detailNode(7, [changed("docs/guide.md", "ADDED"), changed("src/cart/total.js")]) });
		await activate();
		const view = fake.treeViews["pullRequests.files"];
		view.fireVisible(true);
		await settle(30);
		fake.answers.push((items) => items.find((i) => i.pick === "since"));
		await fake.run("pullRequests.pickCommitRange");
		await settle(30);
		await fake.run("pullRequests.openFile", "docs/guide.md");
		const [command, uri, editor] = fake.executed.at(-1);
		check(
			"since you viewed each file, an added Markdown file never viewed opens rendered from the worktree, not as text",
			[view.description.startsWith("since you viewed each file"), command, uri.scheme, uri.fsPath, editor],
			[true, "vscode.openWith", "file", "/shop/docs/guide.md", "markdownDiff.file"],
		);
	}
	{
		const { fake, activate } = start({ detail: detailNode(7, [changed("docs/page.html", "ADDED")]) });
		await activate();
		fake.treeViews["pullRequests.files"].fireVisible(true);
		await settle(30);
		await fake.run("pullRequests.openFile", "docs/page.html");
		const rendered = fake.executed.at(-1);
		fake.settings["markdownDiff.renderHtml"] = false;
		await fake.run("pullRequests.openFile", "docs/page.html");
		const plain = fake.executed.at(-1);
		check(
			"an added HTML file opens rendered with its comments too, and as itself with markdownDiff.renderHtml off",
			[rendered[0], rendered[2], plain[0]],
			["vscode.openWith", "markdownDiff.file", "vscode.open"],
		);
		const files = fake.treeViews["pullRequests.files"];
		const flat = (nodes) => nodes.flatMap((n) => [n, ...flat(n.children || [])]);
		const pageRow = flat(await files.provider.getChildren()).find((n) => n.name === "page.html");
		const exportEntries = require("../package.json").contributes.menus["view/item/context"].filter((m) => /^pullRequests\.export(?!Folder)/.test(m.command));
		const offeredOn = (m) => new RegExp(m.when.match(/viewItem =~ \/(.+?)\/ /)[1]);
		const context = files.provider.getTreeItem(pageRow).contextValue;
		check(
			"an HTML file's row offers Export as PDF and Export as Text, but not Export Changes as PDF, as its rendered page marks no changes",
			exportEntries.map((m) => [m.command, offeredOn(m).test(context)]),
			[
				["pullRequests.exportPdf", true],
				["pullRequests.exportChanges", false],
				["pullRequests.exportText", true],
			],
		);
		await fake.run("pullRequests.exportPdf", pageRow);
		await fake.run("pullRequests.exportText", pageRow);
		check(
			"and they export the worktree's copy of the HTML file, as Markdown Diff does",
			fake.executed.slice(-2).map((e) => [e[0], e[1].fsPath]),
			[["markdownDiff.exportPdf", "/shop/docs/page.html"], ["markdownDiff.exportText", "/shop/docs/page.html"]],
		);
	}
	if (userFile("keybindings.json") && userFile("tests", "bindings.js")) {
		const keys = fs.readFileSync(userFile("keybindings.json"), "utf8");
		check(
			"Cmd+4 opens This Pull Request, and Cmd+Enter marks a file viewed and opens the next, in a diff, a rendered page or a held-back file's page, but never in a comment box",
			[
				require(userFile("tests", "bindings.js"))
					.macBindings()
					.filter((b) => b.key === "cmd+4" && b.args && b.args.view === "workbench.view.extension.thisPullRequest").length,
				keys.includes(
					`"command": "pullRequests.markViewedAndNext",\n    "when": "(editorFocus || activeWebviewPanelId == 'markdownDiff.page' || activeWebviewPanelId == 'pullRequests.image' || activeWebviewPanelId == 'pullRequests.pdf' || activeWebviewPanelId == 'pullRequests.unchanged' || activeCustomEditorId == 'markdownDiff.file') && pullRequests.inPullRequestDiff && !commentEditorFocused && !markdownDiff.typing && !focusedView && !terminalFocus"`,
				),
			],
			[2, true],
		);
		const bindings = new Function(`return ${keys}`)();
		const of = (key) => bindings.filter((b) => b.key === key && /^pullRequests\.(next|previous)File$/.test(b.command)).map((b) => [b.command, b.when, !!(b.args && b.args.fromList)]);
		const inDiff = "(editorFocus || activeWebviewPanelId == 'markdownDiff.page' || activeWebviewPanelId == 'pullRequests.image' || activeWebviewPanelId == 'pullRequests.pdf' || activeWebviewPanelId == 'pullRequests.unchanged' || activeCustomEditorId == 'markdownDiff.file') && pullRequests.inPullRequestDiff && !commentEditorFocused && !markdownDiff.typing && !focusedView && !terminalFocus";
		check(
			"Cmd+E and Cmd+Q step through the pull request's files from a diff, a rendered page, a held-back or unchanged file's page or the Files list, never from a comment box",
			[of("cmd+e"), of("cmd+q")],
			[
				[["pullRequests.nextFile", inDiff, false], ["pullRequests.nextFile", "focusedView == pullRequests.files", true]],
				[["pullRequests.previousFile", inDiff, false], ["pullRequests.previousFile", "focusedView == pullRequests.files", true]],
			],
		);
	}
	{
		// Opening pull request 9 in its worktree: before the reload, the new
		// folder's repository and branch and the pull request's files are
		// saved, so the window opening there draws them in its first frame
		const storage = fs.mkdtempSync(path.join(storageRoot, "storage."));
		const first = start({ storage, list: [listed(7), listed(9)], detail: detailNode(9, FILES.map((f) => ({ ...f }))) });
		await first.activate();
		await settle(30);
		await first.fake.run("pullRequests.prepareWindow", { dir: "/shop.worktrees/branch-9", branch: "branch-9", url: "https://github.com/Owner/Shop/pull/9", number: 9 });
		const folderKey = "pullRequestsFolder:/shop.worktrees/branch-9";
		check(
			"Open Project's call before the reload saves the new folder's repository and branch, and the pull request's files",
			[first.context.globalState.get(folderKey), fs.readdirSync(path.join(storage, "this-pull-request", "owner__shop"))],
			[{ repo: "owner/shop", branch: "branch-9" }, ["9.json"]],
		);
		const values = { ...first.context.globalState.values, "pullRequestsFolder:/shop": first.context.globalState.get(folderKey) };
		const next = start({ storage, branch: "branch-9", list: [listed(7), listed(9)], globalState: values, detailHeld: new Promise(() => {}) });
		const activating = next.activate();
		const files = next.fake.treeViews["pullRequests.files"];
		const firstFrame = await rows(files);
		await activating;
		check(
			"the new window's Files draws the saved files at once, before git or GitHub answers, never grey bars",
			firstFrame,
			["[ ] docs", "  [ ] old.md (+3 −1)", "[ ] src/cart", "  [x] tax.js (+3 −1)", "  [ ] total.js (+3 −1 · 1 unresolved)", "[ ] README.md (+3 −1)"],
		);
		check("a link to another repository saves nothing", await first.fake.run("pullRequests.prepareWindow", { dir: "/x", branch: "b", url: "https://github.com/other/repo/pull/1", number: 1 }), undefined);
	}
	{
		const files = [
			{ path: "src/cart/total.js", viewed: false },
			{ path: "src/cart/tax.js", viewed: true },
			{ path: "README.md", viewed: false },
			{ path: "docs/old.md", viewed: false },
		];
		check(
			"Cmd+Enter's next file is the next not yet viewed in the Files tree's order, wrapping round; none when every other file is viewed",
			[
				filesInOrder(files).map((f) => f.path),
				nextUnviewed(files, "src/cart/total.js").path,
				nextUnviewed(files, "README.md").path,
				nextUnviewed(files, "docs/old.md").path,
				nextUnviewed([{ path: "a.js", viewed: false }, { path: "b.js", viewed: true }], "a.js"),
				nextUnviewed(files, "src/cart/total.js", true).path,
			],
			[["docs/old.md", "src/cart/tax.js", "src/cart/total.js", "README.md"], "README.md", "docs/old.md", "src/cart/total.js", undefined, "docs/old.md"],
		);
		const thread = (id, author, hoursAgo) => ({ id, comments: [{ author, at: iso(hoursAgo) }] });
		const seen = { "owner/shop#7": { first: iso(10), threads: { T2: iso(1) } } };
		check(
			"a file has new comments when someone else wrote on one of its threads after you last opened it, never your own and never before the pull request was first seen",
			[
				hasNewComments({ threads: [thread("T1", "bob", 2)] }, seen, "owner/shop#7", "me"),
				hasNewComments({ threads: [thread("T2", "bob", 2)] }, seen, "owner/shop#7", "me"),
				hasNewComments({ threads: [thread("T1", "me", 2)] }, seen, "owner/shop#7", "me"),
				hasNewComments({ threads: [thread("T1", "bob", 20)] }, seen, "owner/shop#7", "me"),
				hasNewComments({ threads: [thread("T1", "bob", 2)] }, {}, "owner/shop#7", "me"),
			],
			[true, false, false, false, false],
		);
		const detail = detailOf({
			...detailNode(7, FILES),
			reviewThreads: { nodes: [{ id: "T1", path: "src/cart/total.js", isResolved: false, comments: { nodes: [{ author: { login: "bob" }, createdAt: "2026-01-01T00:00:00Z" }] } }] },
		});
		check(
			"GitHub's threads give each file its threads' latest comments, for its dot",
			detail.files.find((f) => f.path === "src/cart/total.js").threads,
			[{ id: "T1", comments: [{ author: "bob", at: "2026-01-01T00:00:00Z" }] }],
		);
	}
	{
		// Hide Renamed Files leaves out a file moved with no line changed, and
		// keeps one moved and edited
		const storage = fs.mkdtempSync(path.join(storageRoot, "storage."));
		const node = detailNode(7, [
			{ ...changed("src/moved.js", "RENAMED"), additions: 0, deletions: 0 },
			changed("src/moved-and-edited.js", "RENAMED"),
			changed("README.md"),
		]);
		const { fake, activate, context } = start({ storage, detail: node });
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		const contextNow = (key) => (fake.executed.filter((e) => e[0] === "setContext" && e[1] === key).at(-1) || [])[2];
		await filter(fake, "Hide Renamed Files");
		check(
			"the funnel's Hide Renamed Files leaves out the files moved with no line changed, keeps a moved file with edits, is kept for the next window and turns the funnel blue",
			[(await rows(files)).filter((r) => /\.(js|md)/.test(r)).map((r) => r.trim().replace(/ \(.*/, "")), context.globalState.get("pullRequests.hideRenamedFiles"), files.description.startsWith("renames hidden"), contextNow("pullRequests.filesFiltered")],
			[["[ ] moved-and-edited.js", "[ ] README.md"], true, true, true],
		);
		await fake.run("pullRequests.openFile", "src/moved-and-edited.js");
		const diff = fake.executed.filter((e) => e[0] === "vscode.diff").at(-1);
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputTextDiff(diff[1], diff[2]) };
		fake.fireTabsChanged({});
		await settle();
		await fake.run("pullRequests.markViewedAndNext");
		await settle(30);
		check(
			"Cmd+Enter passes over a file the filters leave out, as Next File does",
			fake.executed.filter((e) => e[0] === "vscode.diff").at(-1)[2].fsPath,
			"/shop/README.md",
		);
		await filter(fake, "Clear All Filters");
		check("Clear All Filters turns Hide Renamed Files off", [(await rows(files)).filter((r) => /\.(js|md)/.test(r)).length, context.globalState.get("pullRequests.hideRenamedFiles")], [3, false]);
	}
	{
		// The review flow: Cmd+Enter moves on to the next file not yet viewed,
		// a file with a new comment from someone else gets a blue dot, and Only
		// Files with Comments narrows the list to the files under discussion
		const storage = fs.mkdtempSync(path.join(storageRoot, "storage."));
		const seenAt = path.join(path.dirname(storage), "justinkek.review-seen", "seen.json");
		fs.mkdirSync(path.dirname(seenAt), { recursive: true });
		fs.writeFileSync(seenAt, JSON.stringify({ "owner/shop#7": { first: iso(10), threads: {} } }));
		const node = detailNode(7, FILES.map((f) => ({ ...f })));
		node.reviewThreads = {
			nodes: [
				{ id: "T0", path: "src/cart/total.js", isResolved: false, comments: { nodes: [{ author: { login: "me" }, createdAt: iso(1) }] } },
				{ id: "T1", path: "README.md", isResolved: true, comments: { nodes: [{ author: { login: "bob" }, createdAt: iso(1) }] } },
			],
		};
		const { fake, activate, context } = start({ storage, detail: node });
		const tree = await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		const itemOf = async (name) => {
			const all = await files.provider.getChildren();
			return files.provider.getTreeItem([...all, ...all.flatMap((n) => n.children || [])].find((n) => n.name === name));
		};
		const dotOf = async (name) => {
			const icon = (await itemOf(name)).iconPath;
			return icon && icon.id === "circle-filled" ? icon.color.id : undefined;
		};
		check(
			"a file with a new comment from someone else shows a blue dot in place of its icon; one without, even with your own comment, has none",
			[await dotOf("README.md"), /New comments/.test((await itemOf("README.md")).tooltip), await dotOf("total.js"), await dotOf("old.md")],
			["charts.blue", true, undefined, undefined],
		);
		await filter(fake, "Has Comments");
		check(
			"the funnel's Has Comments lists the files with unresolved threads or new comments, and is kept for the next window",
			[await rows(files), context.globalState.get("pullRequests.onlyCommentedFiles")],
			[["[ ] src/cart", "  [ ] total.js (+3 −1 · 1 unresolved)", "[ ] README.md (+3 −1)"], true],
		);
		{
			const threads = node.reviewThreads.nodes;
			threads[0] = { ...threads[0], isResolved: true };
			const resolving = fake.run("pullRequests.reviewChanged");
			await settle(30);
			check(
				"a thread resolved in Markdown Diff takes its file's unresolved count and its place under Has Comments away, with no Refresh",
				await rows(files),
				["[ ] README.md (+3 −1)"],
			);
			await resolving;
			threads[0] = { ...threads[0], isResolved: false };
			await fake.run("pullRequests.reviewChanged");
			await settle(30);
		}
		await filter(fake, "Has Comments");
		check("ticking it again lists every file", (await rows(files)).length, 6);
		{
			// Cmd+E and Cmd+Q: the Files tree's order is docs/old.md,
			// src/cart/tax.js, src/cart/total.js, README.md
			const self = tree.thisPullRequest;
			const opens = () => fake.executed.filter((e) => ["vscode.diff", "vscode.open", "vscode.openWith"].includes(e[0])).at(-1);
			await fake.run("pullRequests.openFile", "src/cart/tax.js");
			await settle();
			const shown = files.revealed.at(-1);
			check(
				"a file opened from Files has its row selected there, without moving focus",
				[shown[0].path, shown[1].select, shown[1].focus, files.selection[0].path],
				["src/cart/tax.js", true, false, "src/cart/tax.js"],
			);
			const walk = [];
			for (const command of ["nextFile", "nextFile", "nextFile", "previousFile"]) {
				await fake.run(`pullRequests.${command}`);
				await settle();
				walk.push(self.lastOpened);
			}
			check(
				"Cmd+E opens the next file in the tree's order and Cmd+Q the one before, stopping at the end",
				walk,
				["src/cart/total.js", "README.md", "README.md", "src/cart/total.js"],
			);
			const rootRows = await files.provider.getChildren();
			const folder = (name) => rootRows.find((n) => n.kind === "folder" && n.name === name);
			files.selection = [folder("docs")];
			await fake.run("pullRequests.nextFile", { fromList: true });
			await settle();
			check(
				"Cmd+E on a folder's row in the list opens its first file, and the list keeps focus",
				[self.lastOpened, opens().at(-1).preserveFocus, files.revealed.at(-1)[1].focus],
				["docs/old.md", true, true],
			);
			files.selection = [folder("src/cart")];
			await fake.run("pullRequests.previousFile", { fromList: true });
			await settle();
			check("Cmd+Q on a folder's row opens the file before the folder, never toggling it", self.lastOpened, "docs/old.md");
			check("a revealed row's folder is found for VS Code", files.provider.getParent(self.rowsByPath.get("src/cart/total.js")).name, "src/cart");
			await filter(fake, "Has Comments");
			await fake.run("pullRequests.nextFile");
			await settle();
			check("with a filter on, Cmd+E passes over the files it leaves out", self.lastOpened, "src/cart/total.js");
			await filter(fake, "Has Comments");
		}
		// What the watch on the shared file runs when it changes: macOS reports
		// a write too late to wait for here
		fs.writeFileSync(seenAt, JSON.stringify({ "owner/shop#7": { first: iso(10), threads: { T1: iso(0) } } }));
		await tree.thisPullRequest.owner.seen.check();
		check("the shared file's dots are found again when it changes", tree.thisPullRequest.findFresh(), true);
		check("opening the thread in either extension clears the dot", await dotOf("README.md"), undefined);
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		const diff = fake.executed.filter((e) => e[0] === "vscode.diff").at(-1);
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputTextDiff(diff[1], diff[2]) };
		fake.fireTabsChanged({});
		await settle();
		await fake.run("pullRequests.markViewedAndNext");
		await settle(30);
		const next = fake.executed.filter((e) => e[0] === "vscode.diff").at(-1);
		check(
			"Cmd+Enter marks the file viewed and opens the next file not yet viewed",
			[(await rows(files)).find((r) => r.includes("total.js")), next[2].fsPath],
			["  [x] total.js (+3 −1 · 1 unresolved)", "/shop/README.md"],
		);
		{
			// VS Code's own Go Back can't return to a preview diff the next
			// file replaced, so Cmd+[ and Cmd+] step through the files opened
			const showing = (uri) => {
				const opened = fake.executed.filter((e) => e[0] === "vscode.diff").at(-1);
				fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputTextDiff(opened[1], opened[2]) };
				fake.fireTabsChanged({});
				return opened[2].fsPath === uri;
			};
			const contextNow = (key) => (fake.executed.filter((e) => e[0] === "setContext" && e[1] === key).at(-1) || [])[2];
			showing("/shop/README.md");
			await settle();
			const canBack = contextNow("pullRequests.canGoBackFile");
			const before = fake.executed.length;
			await fake.run("pullRequests.goBackFile");
			await settle(30);
			const back = [showing("/shop/src/cart/total.js"), fake.executed.slice(before).includes("workbench.action.navigateBack"), contextNow("pullRequests.canGoForwardFile")];
			await settle();
			await fake.run("pullRequests.goForwardFile");
			await settle(30);
			const forward = showing("/shop/README.md");
			await settle();
			const atEnd = fake.executed.length;
			await fake.run("pullRequests.goForwardFile");
			await settle(30);
			check(
				"after Cmd+Enter, Cmd+[ reopens the file just marked viewed and Cmd+] the next one again; past the last file, VS Code's own Go Forward runs",
				[canBack, back, forward, fake.executed.slice(atEnd).includes("workbench.action.navigateForward")],
				[true, [true, false, true], true, true],
			);
			// A jump of the cursor in the file goes on the list too, as VS
			// Code's own Go Back counts one: Cmd+[ steps back to the spot in
			// this file first, then to the file before
			const shown = fake.executed.filter((e) => e[0] === "vscode.diff").at(-1)[2];
			const editor = { document: { uri: shown }, selection: undefined, visibleRanges: [], revealRange: () => {} };
			fake.vscode.window.activeTextEditor = editor;
			fake.vscode.window.visibleTextEditors = [editor];
			const kinds = fake.vscode.TextEditorSelectionChangeKind;
			const move = (line, kind) => {
				const at = new fake.vscode.Position(line, 0);
				editor.selection = new fake.vscode.Selection(at, at);
				fake.fireSelection({ textEditor: editor, selections: [editor.selection], kind });
			};
			move(2, kinds.Keyboard);
			move(4, kinds.Keyboard);
			move(40, kinds.Command);
			move(42, kinds.Keyboard);
			const diffs = () => fake.executed.filter((e) => e[0] === "vscode.diff").length;
			const opened = diffs();
			await fake.run("pullRequests.goBackFile");
			await settle(30);
			const inFile = [editor.selection.active.line, diffs() === opened];
			await fake.run("pullRequests.goBackFile");
			await settle(30);
			const toFile = showing("/shop/src/cart/total.js");
			await settle();
			await fake.run("pullRequests.goForwardFile");
			await settle(30);
			showing("/shop/README.md");
			fake.vscode.window.activeTextEditor = editor;
			await settle();
			await fake.run("pullRequests.goForwardFile");
			await settle(30);
			check(
				"a go-to in a file is a spot Cmd+[ steps back to before the file opened before it, small moves only update where it was, and Cmd+] comes forward to the spot again",
				[inFile, toFile, editor.selection.active.line],
				[[4, true], true, 42],
			);
			fake.vscode.window.activeTextEditor = undefined;
			fake.vscode.window.visibleTextEditors = [];
			const keybindings = userFile("keybindings.json");
			if (keybindings) {
				const bindings = fs.readFileSync(keybindings, "utf8");
				check(
					"Cmd+[ and Cmd+] run them in a pull request's file, listed after VS Code's own Go Back and Go Forward so they win there",
					["cmd+[", "cmd+]"].map((key) => {
						const own = bindings.indexOf(`"key": "${key}",\n    "command": "workbench.action.navigate`);
						const ours = bindings.indexOf(`"key": "${key}",\n    "command": "pullRequests.go`);
						return own >= 0 && ours > own;
					}),
					[true, true],
				);
			}
		}
		await tree.thisPullRequest.setViewed(["docs/old.md"], true);
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputTextDiff(next[1], next[2]) };
		fake.fireTabsChanged({});
		await settle();
		const before = fake.executed.length;
		await fake.run("pullRequests.markViewedAndNext");
		await settle(30);
		check(
			"with every file viewed, it says so and puts the pull request's block in front",
			[fake.messages.at(-1).text, fake.executed.slice(before).includes("pullRequests.block.focus")],
			["All files viewed", true],
		);
		// A Markdown file's diff, drawn by Markdown Diff as its own page
		fake.vscode.commands.registerCommand("markdownDiff.activePage", () => ({ original: diff[1].toString(), modified: diff[2].toString() }));
		await tree.thisPullRequest.setViewed(["src/cart/total.js"], false);
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputWebview("mainThreadWebview-markdownDiff.page") };
		fake.fireTabsChanged({});
		await settle(30);
		check(
			"a rendered page of a diff opened from Files sets the key Cmd+Enter's binding looks for",
			fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.inPullRequestDiff").at(-1),
			["setContext", "pullRequests.inPullRequestDiff", true],
		);
		await fake.run("pullRequests.markViewedAndNext");
		await settle(30);
		check("Cmd+Enter on that page marks its file viewed", (await rows(files)).find((r) => r.includes("total.js")), "  [x] total.js (+3 −1 · 1 unresolved)");
		// The first page of a window: Markdown Diff names its file only after
		// being asked three times, as while it starts
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputText(fake.vscode.Uri.file("/shop/elsewhere.txt")) };
		fake.fireTabsChanged({});
		await settle(30);
		let asks = 0;
		fake.vscode.commands.registerCommand("markdownDiff.activePage", () => (++asks < 3 ? undefined : { original: diff[1].toString(), modified: diff[2].toString() }));
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputWebview("mainThreadWebview-markdownDiff.page") };
		fake.fireTabsChanged({});
		await new Promise((r) => setTimeout(r, 700));
		check(
			"a rendered page that names its file only after a while still turns on Cmd+E's and Cmd+Enter's key",
			[asks >= 3, fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.inPullRequestDiff").at(-1)[2]],
			[true, true],
		);
		fs.rmSync(path.dirname(seenAt), { recursive: true, force: true });
	}
	{
		// A merged pull request picked from the list shows in This Pull
		// Request read-only, its commits fetched by number and both sides of
		// each file read from git, until Back goes to this branch's again
		const merged = { at: iso(1), list: [{ number: 5, title: "Earlier change", url: "https://github.com/owner/shop/pull/5", branch: "gone-branch", author: "alice", created: iso(50), updated: iso(3), merged: iso(3) }] };
		const { fake, activate, calls } = start({
			detail: (number) => detailNode(number, FILES.map((f) => ({ ...f }))),
			globalState: { "pullRequestsMerged:owner/shop": merged },
		});
		const tree = await activate();
		await settle(30);
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		await fake.run("pullRequests.showMerged", { number: 5 });
		await settle(30);
		check(
			"Show Files and Commits on a merged pull request draws its files with no boxes, says it's read-only, and offers the way back",
			[
				(await rows(files)).slice(0, 2),
				files.description.startsWith("merged #5, read-only"),
				tree.currentMessage(),
				tree.currentActions().map((a) => a.label),
				fake.executed.some((e) => e[0] === "setContext" && e[1] === "pullRequests.viewingMerged" && e[2] === true),
			],
			[["docs", "  old.md (+3 −1)"], true, "Merged pull request #5, read-only", ["Back to #7"], true],
		);
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		const diff = fake.executed.filter((e) => e[0] === "vscode.diff").at(-1);
		check(
			"its commits are fetched by number, and a file opens from where its head left the base to its head, both from git",
			[
				calls.includes(`git -C /shop fetch --quiet --no-tags origin +pull/5/head:refs/pull-requests/merged/5`),
				JSON.parse(diff[1].query),
				[diff[2].scheme, JSON.parse(diff[2].query)],
				diff[3],
			],
			[
				true,
				{ dir: "/shop", ref: "e".repeat(40), file: "src/cart/total.js" },
				["pullRequests-git", { dir: "/shop", ref: "h".repeat(40), file: "src/cart/total.js" }],
				"total.js (#5)",
			],
		);
		await fake.run("pullRequests.openFile", "src/cart/tax.js");
		const added = fake.executed.at(-1);
		check("an added file opens its text at the head on its own, not the file in this worktree", [added[0], added[1].scheme, JSON.parse(added[1].query).ref], ["vscode.openWith", "pullRequests-git", "h".repeat(40)]);
		const before = graphqlCalls(calls, "markFileAsViewed").length;
		await tree.thisPullRequest.setViewed(["src/cart/total.js"], true);
		check("its files can't be marked viewed", graphqlCalls(calls, "markFileAsViewed").length, before);
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputTextDiff(diff[1], diff[2]) };
		await fake.run("pullRequests.markViewedAndNext");
		await settle(30);
		const next = fake.executed.filter((e) => e[0] === "vscode.diff").at(-1);
		check("Cmd+Enter opens the next file in the Files view's order", [JSON.parse(next[2].query).file, graphqlCalls(calls, "markFileAsViewed").length], ["README.md", before]);
		await fake.run("pullRequests.backToBranch");
		await settle(30);
		check("Back shows this branch's pull request again, with its boxes", [(await rows(files))[0], files.description.includes("merged"), tree.currentMessage()], ["[ ] docs", false, ""]);
		await fake.run("pullRequests.prepareWindow", { dir: "/shop.worktrees/pr-5-merged", branch: "HEAD", url: "https://github.com/Owner/Shop/pull/5", number: 5, merged: true });
		const values = { ...tree.context.globalState.values };
		const kept = values["pullRequestsFolder:/shop.worktrees/pr-5-merged"];
		check("Open Project's call before opening a merged one's worktree saves the pull request with the folder", [kept.branch, kept.merged.number], ["HEAD", 5]);
		// The window that opens on that worktree, which has no branch
		const window = start({
			branch: "HEAD",
			detail: (number) => detailNode(number, FILES.map((f) => ({ ...f }))),
			globalState: { ...values, "pullRequestsFolder:/shop": kept },
		});
		const mergedTree = await window.activate();
		await settle(30);
		check(
			"a window on a merged pull request's worktree shows it read-only, with no button to open the worktree it is already in",
			[mergedTree.currentMessage(), mergedTree.currentHtml().includes('data-action="openMerged"'), mergedTree.context.globalState.get("pullRequestsFolder:/shop").merged.number],
			["Merged pull request #5, read-only", false, 5],
		);
		const contextOf = (f, key) => f.executed.filter((e) => e[0] === "setContext" && e[1] === key).map((e) => e[2]).at(-1);
		check(
			"there it has no Back button, as the worktree has no branch to go back to, and its menus' Back and Open in Worktree are hidden",
			[mergedTree.currentActions(), contextOf(window.fake, "pullRequests.viewingCheckedOut")],
			[[], true],
		);
		await window.fake.run("pullRequests.backToBranch");
		await settle(30);
		check("Back run anyway keeps showing it, never saying there's no pull request", mergedTree.currentMessage(), "Merged pull request #5, read-only");
		await window.fake.run("pullRequests.compareFrom", { commit: { oid: "abc1234" } });
		await settle(10);
		check(
			"Compare on a merged pull request's commit says why it can't, and turns no comparing on",
			[window.fake.messages.at(-1).text, contextOf(window.fake, "pullRequests.comparingCommits") === true],
			["A merged pull request's files are its whole change, so commits can't be compared here.", false],
		);
		// A merged pull request's worktree opened without Open Project's call,
		// found from git: its HEAD is the commit fetched for it
		const found = start({
			branch: "HEAD",
			headRefs: "refs/pull-requests/merged/5\n",
			detail: (number) => detailNode(number, FILES.map((f) => ({ ...f }))),
			globalState: { "pullRequestsMerged:owner/shop": merged },
		});
		const foundTree = await found.activate();
		await settle(30);
		check(
			"a worktree whose HEAD is a merged pull request's fetched commit shows that pull request read-only, with no Back button",
			[foundTree.currentMessage(), foundTree.currentActions()],
			["Merged pull request #5, read-only", []],
		);
		// A commit checked out by hand: no branch, so no pull request
		const loose = start({ branch: "HEAD", list: [] });
		const looseTree = await loose.activate();
		await settle(30);
		check(
			"a commit checked out by hand says no branch is checked out, and offers no Create pull request",
			[looseTree.currentMessage(), looseTree.currentActions()],
			["No branch is checked out here, so there's no pull request to show", []],
		);
	}
	{
		// A pull request closed without merging, picked from the list, shows in
		// This Pull Request read-only as a merged one does, its commits fetched
		// by number, saying closed wherever its state is said
		const closed = { at: iso(1), list: [{ number: 6, title: "Dropped change", url: "https://github.com/owner/shop/pull/6", branch: "dropped-branch", author: "alice", created: iso(50), updated: iso(3), closed: iso(3), state: "CLOSED" }] };
		const { fake, activate, calls } = start({
			detail: (number) => detailNode(number, FILES.map((f) => ({ ...f }))),
			globalState: { "pullRequestsMerged:owner/shop": closed },
		});
		const tree = await activate();
		await settle(30);
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		await fake.run("pullRequests.showMerged", { number: 6 });
		await settle(30);
		check(
			"Show Files and Commits on a closed pull request draws its files with no boxes, says it's closed and read-only, and offers the way back but no worktree",
			[
				(await rows(files)).slice(0, 2),
				files.description.startsWith("closed #6, read-only"),
				tree.currentMessage(),
				tree.currentActions().map((a) => a.label),
				fake.executed.some((e) => e[0] === "setContext" && e[1] === "pullRequests.viewingMerged" && e[2] === true),
				tree.currentHtml().includes('data-action="openMerged"'),
			],
			[["docs", "  old.md (+3 −1)"], true, "Closed pull request #6, read-only", ["Back to #7"], true, false],
		);
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		const diff = fake.executed.filter((e) => e[0] === "vscode.diff").at(-1);
		check(
			"its commits are fetched by number, and a file opens from where its head left the base to its head, both from git",
			[calls.includes(`git -C /shop fetch --quiet --no-tags origin +pull/6/head:refs/pull-requests/merged/6`), JSON.parse(diff[1].query).ref, JSON.parse(diff[2].query).ref, diff[3]],
			[true, "e".repeat(40), "h".repeat(40), "total.js (#6)"],
		);
		const before = graphqlCalls(calls, "markFileAsViewed").length;
		await tree.thisPullRequest.setViewed(["src/cart/total.js"], true);
		await fake.run("pullRequests.markFileViewed", "README.md");
		await fake.run("pullRequests.showChangesFrom", "since");
		await settle(30);
		check(
			"its files can't be marked viewed, and Since you viewed each file stays off",
			[graphqlCalls(calls, "markFileAsViewed").length, files.description.includes("since you viewed")],
			[before, false],
		);
		await fake.run("pullRequests.compareFrom", { commit: { oid: "1".repeat(40) } });
		await settle(10);
		const compared = fake.messages.at(-1).text;
		await fake.run("pullRequests.pickCommitRange");
		await settle(10);
		check(
			"Compare and Show Changes From say a closed pull request's files are its whole change",
			[compared, fake.messages.at(-1).text],
			["A closed pull request's files are its whole change, so commits can't be compared here.", "A closed pull request's files are its whole change, so commits can't be picked here."],
		);
		await fake.run("pullRequests.openFileOnGitHub", "src/cart/total.js");
		await fake.run("pullRequests.openDiffOnGitHub", "src/cart/total.js");
		check(
			"Open on GitHub opens the file at its head and the diff in its Files changed tab",
			fake.opened.slice(-2).map((u) => u.replace(/#diff-.*/, "#diff")),
			[`https://github.com/owner/shop/blob/${"h".repeat(40)}/src/cart/total.js`, "https://github.com/owner/shop/pull/6/files#diff"],
		);
		await fake.run("pullRequests.backToBranch");
		await settle(30);
		check("Back shows this branch's pull request again, with its boxes", [(await rows(files))[0], files.description.includes("closed"), tree.currentMessage()], ["[ ] docs", false, ""]);
	}
	{
		// A closed pull request whose head GitHub no longer has, and this clone
		// lacks: the Files view says so plainly, and a file opens nothing
		const closed = { at: iso(1), list: [{ number: 6, title: "Dropped change", url: "https://github.com/owner/shop/pull/6", branch: "dropped-branch", author: "alice", created: iso(50), updated: iso(3), closed: iso(3), state: "CLOSED" }] };
		const { fake, activate } = start({
			detail: (number) => detailNode(number, FILES.map((f) => ({ ...f }))),
			globalState: { "pullRequestsMerged:owner/shop": closed },
			gitReply: (args) => {
				if (args.includes("fetch") && args.includes("+pull/6/head:refs/pull-requests/merged/6")) return ["", "fatal: couldn't find remote ref pull/6/head"];
				if (args.includes("cat-file") && args.includes("-e")) return ["", "fatal: Not a valid object name"];
				return undefined;
			},
		});
		await activate();
		await settle(30);
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		await fake.run("pullRequests.showMerged", { number: 6 });
		await settle(30);
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		await settle(10);
		const gone = "GitHub no longer has the commits of closed pull request #6, so its files' changes can't be shown.";
		check(
			"the Files view says GitHub no longer has its commits, still lists its files, and opening one says so instead of a broken diff",
			[files.message, (await rows(files)).length > 0, (fake.messages.at(-1) || {}).text, fake.executed.some((e) => e[0] === "vscode.diff")],
			[gone, true, gone, false],
		);
	}
	{
		// Refresh on the pull request's branch fetches it; with uncommitted
		// changes to a file the pull changes it pulls nothing, says how far
		// behind it is and why, and its Pull button runs VS Code's own Pull
		const { fake, activate, calls } = start({
			gitReply: (args) => (args.includes("rev-list") ? ["3\n"] : args.includes("diff") && args.includes("--name-only") ? ["src/cart/total.js\0"] : undefined),
		});
		fake.commandResults["git.pull"] = () => undefined;
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		await settle(30);
		const why = "Not pulled: this worktree has uncommitted changes to files the pull changes (total.js). Commit or stash them, then Pull for the 3 commits it's behind.";
		const before = fake.executed.length;
		fake.answers.push("Pull");
		await fake.run("pullRequests.refreshThisPullRequest");
		await settle(30);
		check(
			"Refresh fetches the branch, pulls nothing over uncommitted changes to a file the pull changes, and says it's behind",
			[calls.some((c) => c.includes("fetch --quiet origin +refs/heads/branch-7:refs/remotes/origin/branch-7")), calls.some((c) => c.includes("merge --ff-only")), files.description.startsWith("behind - 3 commits")],
			[true, false, true],
		);
		check(
			"Refresh says why it didn't pull, and its Pull button runs VS Code's own Pull",
			[fake.messages.at(-1).text, fake.messages.at(-1).items, fake.executed.slice(before).includes("git.pull")],
			[why, ["Pull"], true],
		);
		check("the Pull button shows", behindKey(fake), true);
		await fake.run("pullRequests.pull");
		check("Pull says why it can't", fake.messages.at(-1).text, why);
	}
	{
		// A failed fetch of the upstream: Refresh says so, with the Pull button
		const { fake, activate } = start({
			gitReply: (args) => (args.includes("fetch") ? ["", "fatal: unable to access the remote"] : args.includes("config") && args.includes("branch.branch-7.remote") ? ["origin\n"] : undefined),
		});
		await activate();
		await settle(30);
		await fake.run("pullRequests.refreshThisPullRequest");
		await settle(30);
		check("Refresh says a failed fetch couldn't pull, with a Pull button", [fake.messages.at(-1).text, fake.messages.at(-1).items], ["Couldn't pull: fatal: unable to access the remote", ["Pull"]]);
	}
	{
		// No upstream and no branch of its name on origin: Refresh says nothing
		const { fake, activate } = start({ gitReply: (args) => (args.includes("fetch") ? ["", "fatal: couldn't find remote ref"] : undefined) });
		await activate();
		await settle(30);
		const messages = fake.messages.length;
		await fake.run("pullRequests.refreshThisPullRequest");
		await settle(30);
		check("Refresh on a branch with no upstream says nothing", fake.messages.length, messages);
	}
	{
		// A clean branch behind is fast-forwarded by Refresh
		let pulled = false;
		const { fake, activate } = start({
			gitReply: (args) => (args.includes("merge") && args.includes("--ff-only") ? ((pulled = true), [""]) : args.includes("rev-list") ? ["2\n"] : args.includes("--is-ancestor") ? [""] : undefined),
		});
		await activate();
		await settle(30);
		await fake.run("pullRequests.refreshThisPullRequest");
		await settle(30);
		check("Refresh fast-forwards a clean branch", [pulled, fake.status.at(-1), !!behindKey(fake)], [true, "Pulled 2 commits", false]);
	}
	{
		// Coming back to the window fast-forwards a clean branch behind, says
		// so in the status bar alone, asks GitHub nothing, and does it at most
		// once a minute
		let merges = 0;
		const { fake, activate, calls } = start({
			gitReply: (args) => (args.includes("merge") && args.includes("--ff-only") ? (merges++, [""]) : args.includes("rev-list") ? ["2\n"] : args.includes("--is-ancestor") ? [""] : undefined),
		});
		await activate();
		await settle(30);
		const before = calls.length;
		const messages = fake.messages.length;
		fake.fireWindowState({ focused: false });
		fake.fireWindowState({ focused: true });
		await settle(30);
		const focusCalls = calls.slice(before);
		check(
			"focusing the window fast-forwards a clean branch behind, says Pulled in the status bar, and shows no message",
			[merges, fake.status.at(-1), fake.messages.length - messages, focusCalls.filter((c) => c.includes("fetch --quiet origin")).length],
			[1, "Pulled 2 commits", 0, 1],
		);
		fake.fireWindowState({ focused: false });
		fake.fireWindowState({ focused: true });
		await settle(30);
		check("focusing again within a minute neither fetches nor pulls", [merges, calls.slice(before).filter((c) => c.includes("fetch --quiet origin")).length], [1, 1]);
	}
	{
		// The fast-forward on focus makes no GitHub API call of its own
		const { activate, calls } = start({
			gitReply: (args) => (args.includes("rev-list") ? ["2\n"] : args.includes("--is-ancestor") ? [""] : undefined),
		});
		const tree = await activate();
		await settle(30);
		const before = calls.length;
		await tree.thisPullRequest.focusCatchUp();
		await settle(30);
		const made = calls.slice(before);
		check("the fast-forward on focus asks git, never gh", [made.some((c) => c.startsWith("git ") && c.includes("fetch")), made.filter((c) => c.startsWith("gh ")).length], [true, 0]);
	}
	{
		// With uncommitted changes in the way, focusing says nothing
		const { fake, activate } = start({
			gitReply: (args) => (args.includes("rev-list") ? ["3\n"] : args.includes("diff") && args.includes("--name-only") ? ["src/cart/total.js\0"] : undefined),
		});
		await activate();
		await settle(30);
		const messages = fake.messages.length;
		fake.fireWindowState({ focused: true });
		await settle(30);
		check("focusing over uncommitted changes the pull touches pulls nothing and says nothing", fake.messages.length, messages);
	}
	{
		// A file the pull request has on GitHub that this worktree lacks opens
		// no tab: the message says the branch is behind, and its Pull button
		// fast-forwards
		let pulled = false;
		const { fake, activate } = start({
			missing: ["src/cart/tax.js"],
			gitReply: (args) => (args.includes("merge") && args.includes("--ff-only") ? ((pulled = true), [""]) : args.includes("rev-list") ? ["4\n"] : args.includes("--is-ancestor") ? [""] : undefined),
		});
		await activate();
		fake.treeViews["pullRequests.files"].fireVisible(true);
		await settle(30);
		const before = fake.executed.length;
		fake.answers.push("Pull");
		await fake.run("pullRequests.openFile", "src/cart/tax.js");
		await settle(30);
		const opened = fake.executed.slice(before).filter((e) => ["vscode.open", "vscode.openWith", "vscode.diff"].includes(e[0]));
		check(
			"a file missing from the worktree opens no tab, says the branch is behind, and Pull fast-forwards",
			[opened.length, fake.messages.at(-1).text, fake.messages.at(-1).items, pulled],
			[0, "tax.js is in the pull request on GitHub but not in this worktree, because this branch is 4 commits behind.", ["Pull"], true],
		);
	}
	{
		// With uncommitted changes, or commits of its own, the message says why
		// it can't pull and what to do, with no Pull button
		for (const [label, gitReply, text] of [
			[
				"uncommitted changes",
				(args) => (args.includes("rev-list") ? ["1\n"] : args.includes("diff") && args.includes("--name-only") ? ["README.md\0"] : undefined),
				"total.js is in the pull request on GitHub but not in this worktree, because this branch is 1 commit behind and has uncommitted changes to files the pull changes (README.md), so it can't be pulled. Commit or stash them, then Pull.",
			],
			[
				"commits of its own",
				(args) => (args.includes("rev-list") ? ["2\n"] : args.includes("--is-ancestor") ? ["", "not an ancestor"] : undefined),
				"total.js is in the pull request on GitHub but not in this worktree, because this branch is 2 commits behind and has commits the pull request doesn't, so it can't be fast-forwarded. Rebase or merge by hand, then Pull.",
			],
		]) {
			const { fake, activate, calls } = start({ missing: ["src/cart/total.js"], gitReply });
			await activate();
			fake.treeViews["pullRequests.files"].fireVisible(true);
			await settle(30);
			const before = fake.executed.length;
			await fake.run("pullRequests.openFile", "src/cart/total.js");
			await settle(30);
			const opened = fake.executed.slice(before).filter((e) => ["vscode.open", "vscode.openWith", "vscode.diff"].includes(e[0]));
			check(`a missing file with ${label} opens no tab and says why it can't pull`, [opened.length, fake.messages.at(-1).text, fake.messages.at(-1).items, calls.some((c) => c.includes("merge --ff-only"))], [0, text, [], false]);
		}
	}
	{
		// The overview's View changes: every file changed since the commit you
		// last looked at, in one editor, when git has both commits
		const since = "a".repeat(40);
		const { fake, activate, context } = start({ gitReply: (args) => (args.includes("cat-file") ? (args.at(-1).startsWith("9") ? ["", "missing"] : [""]) : undefined) });
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		const opened = await fake.run("pullRequests.openChangesSince", since, "h".repeat(40), 7);
		const changes = fake.executed.at(-1);
		check(
			"View changes opens the files changed from the commit last looked at to the head, in one editor",
			[opened, changes[0], changes[1], changes[2].map(([label, left, right]) => [label.fsPath, JSON.parse(left.query).ref, JSON.parse(right.query).ref])],
			[true, "vscode.changes", "#7: changes since aaaaaaa", [["/shop/src/cart/total.js", since, "h".repeat(40)]]],
		);
		await settle(30);
		const rangeOn = () => fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.commitRangeOn").at(-1)[2];
		check(
			"View changes also turns on Since You Viewed Each File, kept for the next window, turns Show Changes From blue, and keeps that commit as the one last viewed",
			[context.globalState.get("pullRequests.sinceLastViewed"), context.globalState.get("pullRequests.lastViewedCommits"), rangeOn()],
			[true, { "owner/shop#7": since }, true],
		);
		check(
			"with it on, every file stays listed, and the one viewed on GitHub with no newer change is marked unchanged",
			[await rows(files), files.description.startsWith("since you viewed each file"), files.message],
			[["[ ] docs", "  [ ] old.md (+3 −1)", "[ ] src/cart", "  [x] tax.js (unchanged)", "  [ ] total.js (+3 −1 · 1 unresolved)", "[ ] README.md (+3 −1)"], true, undefined],
		);
		check(
			"Show Changes From offers all commits, each file since you viewed it with a tick, each commit, then a range of commits",
			await (async () => {
				fake.answers.push(undefined);
				await fake.run("pullRequests.pickCommitRangeOn");
				return fake.messages.at(-1).items.map((i) => i.label);
			})(),
			["$(blank) All Commits", "$(check) Since You Viewed Each File", "One commit", "$(git-commit) Second step", "$(git-commit) First step", "", "$(git-compare) Range of Commits…"],
		);
		fake.answers.push((items) => items.find((i) => i.pick === "all"));
		await fake.run("pullRequests.pickCommitRangeOn");
		await settle(30);
		check("All Commits marks no file unchanged and turns the button grey", [(await rows(files)).some((r) => r.includes("unchanged")), context.globalState.get("pullRequests.sinceLastViewed"), rangeOn()], [false, false, false]);
		check(
			"with All Commits on, Show Changes From lists Since You Viewed Each File first, so Enter switches to it",
			await (async () => {
				fake.answers.push(undefined);
				await fake.run("pullRequests.pickCommitRangeOn");
				return fake.messages.at(-1).items.slice(0, 2).map((i) => i.label);
			})(),
			["$(blank) Since You Viewed Each File", "$(check) All Commits"],
		);
		const before = fake.executed.filter((e) => e[0] === "vscode.changes").length;
		check(
			"when git lacks the commit, or it's another pull request, nothing opens here and the overview opens GitHub's page",
			[await fake.run("pullRequests.openChangesSince", "9".repeat(40), "h".repeat(40), 7), await fake.run("pullRequests.openChangesSince", since, "h".repeat(40), 8), fake.executed.filter((e) => e[0] === "vscode.changes").length === before],
			[false, false, true],
		);
	}
	{
		// A renamed file shows where it came from, a file GitHub unticked after
		// it changed says so, and an added or deleted file has only its one side
		// in All Changes and View changes
		const since = "a".repeat(40);
		const node = detailNode(7, [changed("src/cart/total.js", "RENAMED"), changed("lib/util.js", "RENAMED"), { ...changed("README.md"), viewerViewedState: "DISMISSED" }, changed("src/new.js", "ADDED"), changed("src/gone.js", "DELETED")]);
		const { fake, activate } = start({
			detail: node,
			gitReply: (args) =>
				args.includes("cat-file")
					? [""]
					: args.includes("--name-status") && args.includes(since)
						? ["A\tsrc/new.js\nD\tsrc/gone.js\n"]
						: args.includes("--name-status")
							? ["R100\tsrc/cart/old.js\tsrc/cart/total.js\nR090\tsrc/util.js\tlib/util.js\nA\tsrc/new.js\nD\tsrc/gone.js\n"]
							: undefined,
		});
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		const items = async (element) => {
			const out = [];
			for (const child of (await files.provider.getChildren(element)) || []) {
				const item = files.provider.getTreeItem(child);
				out.push(item, ...(item.collapsibleState === 2 ? await items(child) : []));
			}
			return out;
		};
		const shown = await items();
		const row = (id) => shown.find((i) => i.id === `file:${id}`);
		check(
			"a renamed file's row shows its old name when it stayed in its folder, else its old path, and its tooltip starts old path → new path",
			[row("src/cart/total.js").label, row("lib/util.js").label, row("src/cart/total.js").tooltip.split("\n")[0], row("lib/util.js").tooltip.split("\n")[0]],
			["old.js → total.js", "src/util.js → util.js", "src/cart/old.js → src/cart/total.js", "src/util.js → lib/util.js"],
		);
		check("a file GitHub unticked because it changed after you viewed it says Changed since last viewed, as GitHub does", [row("README.md").tooltip.split("\n")[2], row("src/new.js").tooltip.split("\n")[2]], ["Changed since last viewed", "Not viewed yet"]);
		await fake.run("pullRequests.openAllChanges");
		const sides = (resources) => resources.map(([label, left, right]) => [label.fsPath, !!left, !!right]);
		check(
			"All Changes gives an added file only its new side and a deleted one only its old side, with no empty side to draw an empty line",
			sides(fake.executed.filter((e) => e[0] === "vscode.changes").at(-1)[2]).filter(([p]) => /new|gone/.test(p)),
			[
				["/shop/src/new.js", false, true],
				["/shop/src/gone.js", true, false],
			],
		);
		await fake.run("pullRequests.openChangesSince", since, "h".repeat(40), 7);
		check(
			"View changes does the same",
			sides(fake.executed.filter((e) => e[0] === "vscode.changes").at(-1)[2]),
			[
				["/shop/src/new.js", false, true],
				["/shop/src/gone.js", true, false],
			],
		);
	}
	{
		// GitHub's own mark of where you last looked is the commit last viewed
		const marked = { ...detailNode(7, FILES.map((f) => ({ ...f }))), lastViewed: { nodes: [{ lastSeenCommit: { oid: "c".repeat(40) } }] } };
		check("the pull request's files and commits keep the commit GitHub says you last viewed it at", [detailOf(marked).lastSeenOid, detailOf(detailNode(7, FILES)).lastSeenOid], ["c".repeat(40), undefined]);
		const { fake, activate, context } = start({ detail: marked, gitReply: (args) => (args.includes("cat-file") ? [""] : undefined) });
		await activate();
		fake.treeViews["pullRequests.files"].fireVisible(true);
		await settle(30);
		fake.answers.push((items) => items.find((i) => i.pick === "since"));
		await fake.run("pullRequests.pickCommitRange");
		await settle(30);
		check("it's kept per pull request", context.globalState.get("pullRequests.lastViewedCommits"), { "owner/shop#7": "c".repeat(40) });
	}
	{
		// Since You Viewed Each File: each file from the head it was marked
		// viewed at here, one viewed on github.com and changed since from
		// GitHub's mark, one never viewed with its whole change
		const head = "h".repeat(40);
		const earlier = "a".repeat(40);
		const files = [changed("src/cart/total.js"), changed("src/cart/tax.js", "ADDED", true), changed("README.md", "MODIFIED", true), changed("docs/old.md", "DELETED"), { ...changed("docs/guide.md"), viewerViewedState: "DISMISSED" }];
		const marked = { ...detailNode(7, files), lastViewed: { nodes: [{ lastSeenCommit: { oid: "c".repeat(40) } }] } };
		const viewedAt = { "owner/shop#7": { "src/cart/total.js": { oid: earlier, at: iso(60) }, "README.md": { oid: head, at: iso(30) } } };
		const { fake, activate, context, calls } = start({
			detail: marked,
			globalState: { "pullRequests.viewedAtCommits": viewedAt },
			gitReply: (args) => (args.includes("cat-file") ? [""] : args.includes("--name-status") && args.includes(earlier) ? ["M\tsrc/cart/total.js\n"] : args.includes("--name-status") && args.includes("c".repeat(40)) ? ["M\tdocs/guide.md\n"] : undefined),
		});
		const self = (await activate()).thisPullRequest;
		const view = fake.treeViews["pullRequests.files"];
		view.fireVisible(true);
		await settle(30);
		fake.answers.push((items) => items.find((i) => i.pick === "since"));
		await fake.run("pullRequests.pickCommitRange");
		await settle(30);
		check(
			"it lists every file, marking unchanged the ones viewed at the head",
			await rows(view),
			["[ ] docs", "  [ ] guide.md (+3 −1)", "  [ ] old.md (+3 −1)", "[ ] src/cart", "  [x] tax.js (unchanged)", "  [ ] total.js (+3 −1 · 1 unresolved)", "[x] README.md (unchanged)"],
		);
		check(
			"git is asked what changed from each commit compared from to the head, once each",
			[calls.filter((c) => c.includes("--name-status") && c.includes(`${earlier} ${head}`)).length, calls.filter((c) => c.includes("--name-status") && c.includes(`${"c".repeat(40)} ${head}`)).length],
			[1, 1],
		);
		const refs = (diff) => [JSON.parse(diff[1].query).ref, JSON.parse(diff[2].query).ref, diff[3]];
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		check("a file viewed earlier opens from the head it was viewed at to the pull request's head, not the worktree", refs(fake.executed.at(-1)), [earlier, head, "total.js (since aaaaaaa)"]);
		await fake.run("pullRequests.openFile", "docs/guide.md");
		check("one viewed on github.com opens from GitHub's mark", refs(fake.executed.at(-1)), ["c".repeat(40), head, "guide.md (since ccccccc)"]);
		await fake.run("pullRequests.openFile", "docs/old.md");
		{
			const [command, uri, editor] = fake.executed.at(-1);
			check("one deleted and never viewed opens its text from where the branch left main on its own, with no empty side to draw an empty added line", [command, JSON.parse(uri.query).ref, editor], ["vscode.openWith", "e".repeat(40), "default"]);
		}
		await fake.run("pullRequests.openFile", "README.md");
		check("one viewed at the head opens no diff, but a page saying these commits don't change it", [fake.panels.at(-1).title, fake.panels.at(-1).webview.html.includes("the commits since you viewed it")], ["README.md (no changes)", true]);
		{
			const note = fake.panels.at(-1);
			fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputWebview("mainThreadWebview-pullRequests.unchanged") };
			const readme = (await view.provider.getChildren()).find((n) => n.name === "README.md");
			view.fireCheckbox([[readme, fake.vscode.TreeItemCheckboxState.Unchecked]]);
			await settle(30);
			const diff = fake.executed.at(-1);
			check("unticking the file in front swaps its no-changes page for its whole change, keeping focus in the list", [note.disposed, diff[0], diff[3], diff[4] && diff[4].preserveFocus], [true, "vscode.diff", "README.md (#7, not viewed)", true]);
			fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputTextDiff(diff[1], diff[2]) };
			const [panels, executed] = [fake.panels.length, fake.executed.length];
			view.fireCheckbox([[(await view.provider.getChildren()).find((n) => n.name === "README.md"), fake.vscode.TreeItemCheckboxState.Checked]]);
			await settle(30);
			check("ticking it again leaves its diff on screen", [fake.panels.length, fake.executed.slice(executed).some((c) => c[0] === "vscode.diff" || c[0] === "vscode.open")], [panels, false]);
			fake.vscode.window.tabGroups.activeTabGroup.activeTab = undefined;
		}
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		await fake.run("pullRequests.nextFile");
		await settle();
		check("Cmd+E passes over the files the commits shown don't change", self.lastOpened, "src/cart/total.js");
		const all = await view.provider.getChildren();
		const total = all.find((n) => n.name === "src/cart").children.find((n) => n.name === "total.js");
		view.fireCheckbox([[total, fake.vscode.TreeItemCheckboxState.Checked]]);
		await settle(30);
		check(
			"marking a file viewed keeps the head it was viewed at, and its row stays, marked unchanged",
			[context.globalState.get("pullRequests.viewedAtCommits")["owner/shop#7"]["src/cart/total.js"].oid, (await rows(view)).find((r) => r.includes("total.js"))],
			[head, "  [x] total.js (1 unresolved · unchanged)"],
		);
		const docs = (await view.provider.getChildren()).find((n) => n.name === "docs");
		view.fireCheckbox([[docs, fake.vscode.TreeItemCheckboxState.Checked]]);
		await settle(30);
		check("with every file viewed at the head, every row stays, marked unchanged", [(await rows(view)).filter((r) => /\.(js|md)/.test(r) && !r.includes("unchanged")), view.message], [[], undefined]);
		await filter(fake, "Not Yet Viewed");
		await settle(30);
		check("a filter that leaves nothing says so in place of the rows", [await rows(view), view.message], [[], "No file is left with the filter Not Yet Viewed on. Filter Files turns it off."]);
		await filter(fake, "Has Comments");
		await settle(30);
		check("with more than one filter on and nothing left, the message names each of them", view.message, "No file is left with the filters Not Yet Viewed and Has Comments on. Filter Files turns them off.");
		await filter(fake, "Clear All Filters");
		check("Clear All Filters turns every filter off", [view.message, context.globalState.get("pullRequests.hideViewedFiles"), context.globalState.get("pullRequests.onlyCommentedFiles")], [undefined, false, false]);
		view.fireCheckbox([[docs, fake.vscode.TreeItemCheckboxState.Unchecked]]);
		await settle(30);
		check("marking a file not viewed forgets the head it was viewed at", context.globalState.get("pullRequests.viewedAtCommits")["owner/shop#7"]["docs/old.md"], undefined);
	}
	{
		// Since You Viewed Each File when the head a file was viewed at is gone
		// or missing, when main was merged in since, and for a file viewed
		// elsewhere with no mark from GitHub
		const [head, rewritten, missing, merged, previous, then] = ["h", "a", "d", "m", "p", "t"].map((c) => c.repeat(40));
		const dismissed = (p, change) => ({ ...changed(p, change), viewerViewedState: "DISMISSED" });
		const files = [dismissed("src/cart/total.js"), dismissed("src/cart/tax.js", "ADDED"), dismissed("README.md"), dismissed("docs/guide.md"), dismissed("docs/notes.md"), dismissed("docs/old.md", "DELETED")];
		const viewedAt = {
			"owner/shop#7": {
				"src/cart/total.js": { oid: rewritten, at: iso(5) },
				"src/cart/tax.js": { oid: missing, at: iso(4) },
				"README.md": { oid: merged, at: iso(6) },
				"docs/guide.md": { oid: merged, at: iso(6) },
				"docs/notes.md": { oid: merged, at: iso(6) },
			},
		};
		const patches = { [`${then} ${merged} -- README.md`]: "+a\n-b", [`${"f".repeat(40)} ${head} -- README.md`]: "+a\n-b", [`${then} ${merged} -- docs/guide.md`]: "+a", [`${"f".repeat(40)} ${head} -- docs/guide.md`]: "+a\n+c", [`${then} ${merged} -- docs/notes.md`]: "+a", [`${"f".repeat(40)} ${head} -- docs/notes.md`]: "+a\n+d" };
		const gitReply = (args) => {
			const line = args.join(" ");
			if (args.includes("cat-file")) return line.includes(missing) ? ["", "missing"] : [""];
			if (args.includes("--is-ancestor")) return line.includes(rewritten) ? ["", "not an ancestor"] : [""];
			if (args.includes("rev-list")) return line.includes(`${merged}..${head}`) ? ["9".repeat(40) + "\n"] : [""];
			if (args.includes("merge-base") && line.includes(merged)) return [then + "\n"];
			if (args.includes("--unified=0")) {
				const key = Object.keys(patches).find((k) => line.endsWith(k));
				return [key ? `diff --git a b\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n${patches[key]}\n` : ""];
			}
			if (args.includes("--name-only") && line.includes(`${then} ${"f".repeat(40)}`)) return ["docs/guide.md\ndocs/notes.md\nsrc/other.js\n"];
			if (args.includes("--name-status") && line.includes(`${merged} ${head}`)) return ["M\tREADME.md\nM\tdocs/guide.md\nM\tdocs/notes.md\n"];
			if (args.includes("--name-status") && line.includes(`${previous} ${head}`)) return ["D\tdocs/old.md\n"];
			return undefined;
		};
		const { fake, activate, context } = start({ detail: detailNode(7, files), globalState: { "pullRequests.viewedAtCommits": viewedAt, "pullRequests.shownHeads": { "owner/shop#7": { head: previous } } }, gitReply });
		await activate();
		const view = fake.treeViews["pullRequests.files"];
		view.fireVisible(true);
		await settle(30);
		check("a refresh nobody looked at leaves the head kept from the last file opened as it was", context.globalState.get("pullRequests.shownHeads"), { "owner/shop#7": { head: previous } });
		fake.answers.push((items) => items.find((i) => i.pick === "since"));
		await fake.run("pullRequests.pickCommitRange");
		await settle(30);
		check(
			"a file GitHub says changed since you viewed it is unticked, and none of them is marked unchanged, even one whose only change since came from merging main",
			await rows(view),
			["[ ] docs", "  [ ] guide.md (+3 −1)", "  [ ] notes.md (+3 −1)", "  [ ] old.md (+3 −1)", "[ ] src/cart", "  [ ] tax.js (+3 −1)", "  [ ] total.js (+3 −1 · 1 unresolved)", "[ ] README.md (+3 −1)"],
		);
		const opened = async (file) => {
			await fake.run("pullRequests.openFile", file);
			const diff = fake.executed.at(-1);
			return [JSON.parse(diff[1].query).ref, JSON.parse(diff[2].query).ref, diff[3]];
		};
		check("a file viewed at a head since force-pushed away opens its whole change and says why", await opened("src/cart/total.js"), ["e".repeat(40), head, "total.js (#7, whole change: aaaaaaa viewed, since force-pushed away)"]);
		await fake.run("pullRequests.openFile", "src/cart/tax.js");
		{
			const [command, uri, editor] = fake.executed.at(-1);
			check("an added one viewed at a head this worktree's git lacks opens its text at the head on its own, with no empty side to draw an empty removed line", [command, JSON.parse(uri.query).ref, editor], ["vscode.openWith", head, "default"]);
		}
		check("the title says which head is missing", view.description.split(" · ").slice(0, 2), ["since you viewed each file", "no ddddddd here, Refresh to fetch it"]);
		check(
			"one main and the pull request both changed, whose copies git can't give, opens from the head it was viewed at, and says main's changes are in it",
			await opened("docs/notes.md"),
			[merged, head, "notes.md (since mmmmmmm, with main's changes: they touch the same lines)"],
		);
		await fake.run("pullRequests.openFile", "docs/old.md");
		{
			const [command, uri] = fake.executed.at(-1);
			check("one viewed elsewhere with no mark from GitHub and deleted since opens its text at the head a file was last opened at here, on its own", [command, JSON.parse(uri.query).ref], ["vscode.openWith", previous]);
		}
		check("an unticked file whose only change since came from merging main opens its whole change, not No changes", await opened("README.md"), ["e".repeat(40), head, "README.md (#7, not viewed)"]);
		check("opening a file keeps the head it was opened at, with the one before it", context.globalState.get("pullRequests.shownHeads"), { "owner/shop#7": { head, previous } });
		fake.answers.push((items) => items.find((i) => i.label.includes("Second step")));
		await fake.run("pullRequests.pickCommitRangeOn");
		await settle(30);
		const picks = fake.messages.filter((m) => m.level === "quickPick").length;
		check(
			"picking a commit in Show Changes From shows that commit alone, in one pick, in place of each file since you viewed it",
			[view.description.split(" · ")[0], context.globalState.get("pullRequests.sinceLastViewed"), fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.commitRangeOn").at(-1)[2], fake.answers.length],
			["2222222", false, true, 0],
		);
		fake.answers.push(undefined);
		await fake.run("pullRequests.pickCommitRangeOn");
		check(
			"while commits are compared, Show Changes From lists them ticked",
			fake.messages.at(-1).items.slice(0, 3).map((i) => i.label),
			["$(blank) All Commits", "$(blank) Since You Viewed Each File", "$(check) Commits 2222222"],
		);
		fake.answers.push((items) => items.find((i) => i.pick === "between"), (items) => items.find((i) => i.label.includes("Second step")), (items) => items[1]);
		await fake.run("pullRequests.pickCommitRangeOn");
		await settle(30);
		check(
			"Range of Commits asks for one end, then the other, and shows the range",
			[view.description.split(" · ")[0], fake.messages.filter((m) => m.level === "quickPick").length - picks],
			["1111111..2222222", 4],
		);
	}
	{
		// A commit picked while another pull request came up, Compare from the
		// Commits view with Since You Viewed Each File on, a result found for
		// an older head, and the head kept only when a file is opened
		const [first, second, next] = ["h", "n"].map((c) => c.repeat(40)).concat(["n".repeat(40)]);
		let head7 = first;
		const detail = (number) => {
			const files = FILES.map((f) => ({ ...f }));
			if (number === 7) files[2] = changed("README.md", "MODIFIED", head7 === first);
			if (number === 7 && head7 !== first) files[2].viewerViewedState = "DISMISSED";
			return { ...detailNode(number, files), headRefOid: number === 7 ? head7 : first };
		};
		const viewedAt = { "owner/shop#7": { "README.md": { oid: first, at: iso(5) } } };
		const gitReply = (args) => (args.includes("cat-file") ? [""] : args.includes("--name-status") && args.join(" ").includes(`${first} ${second}`) ? ["M\tREADME.md\n"] : undefined);
		const { fake, activate, context, calls } = start({ list: [listed(7), listed(8)], detail, globalState: { "pullRequests.viewedAtCommits": viewedAt }, gitReply });
		const self = (await activate()).thisPullRequest;
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		check("a refresh while the views show keeps no head until a file is opened", context.globalState.get("pullRequests.shownHeads"), undefined);
		const compared = () => calls.filter((c) => c.includes(`diff --name-status -M ${"1".repeat(40)}^`)).length;
		const switchTo = (branch, pick) => async (items) => {
			fake.checkout(branch);
			await settle(30);
			return pick(items);
		};
		fake.answers.push(switchTo("branch-8", (items) => items.find((i) => i.commit && i.commit.oid === "1".repeat(40))), (items) => items[0]);
		await fake.run("pullRequests.pickCommitRange");
		await settle(30);
		fake.answers.length = 0;
		check("a commit picked in Show Changes From after another pull request came up is dropped", [self.key, compared(), !!self.range], ["owner/shop#8", 0, false]);
		fake.answers.push(switchTo("branch-7", (items) => items[1]));
		await fake.run("pullRequests.compareFrom", { commit: { oid: "2".repeat(40) } });
		await settle(30);
		check("the other end picked in Compare after another pull request came up is dropped", [self.key, compared(), !!self.range], ["owner/shop#7", 0, false]);
		fake.answers.push((items) => items.find((i) => i.pick === "since"));
		await fake.run("pullRequests.pickCommitRange");
		await settle(30);
		fake.answers.push((items) => items[1]);
		await fake.run("pullRequests.compareFrom", { commit: { oid: "2".repeat(40) } });
		await settle(30);
		check(
			"Compare from the Commits view turns Since You Viewed Each File off, as the two are one choice",
			[files.description.split(" · ")[0], context.globalState.get("pullRequests.sinceLastViewed"), fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.sinceLastViewed").at(-1)[2]],
			["1111111..2222222", false, false],
		);
		fake.answers.push((items) => items.find((i) => i.pick === "since"));
		await fake.run("pullRequests.pickCommitRange");
		await settle(30);
		check("Since You Viewed Each File turns the commits compared off", [!!self.range, (await rows(files)).find((r) => r.includes("README"))], [false, "[x] README.md (unchanged)"]);
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		await settle(30);
		check("opening a file keeps the head it was opened at", context.globalState.get("pullRequests.shownHeads"), { "owner/shop#7": { head: first } });
		head7 = next;
		await fake.run("pullRequests.refreshThisPullRequest");
		check("right after a refresh brings a new head, no row is marked unchanged from the result for the old one", (await rows(files)).find((r) => r.includes("README")), "[ ] README.md (+3 −1)");
		check("and the refresh leaves the head kept from the last file opened as it was", context.globalState.get("pullRequests.shownHeads"), { "owner/shop#7": { head: first } });
		await fake.run("pullRequests.openFile", "README.md");
		const diff = fake.executed.at(-1);
		check("a file opened before the new result is found waits for it, and opens from the head it was viewed at", [diff[0], JSON.parse(diff[1].query).ref, diff[3]], ["vscode.diff", first, "README.md (since hhhhhhh)"]);
	}
	{
		// The pull request's head missing from this worktree's git
		const { fake, activate } = start({ gitReply: (args) => (args.includes("cat-file") ? ["", "missing"] : undefined) });
		await activate();
		const view = fake.treeViews["pullRequests.files"];
		view.fireVisible(true);
		await settle(30);
		fake.answers.push((items) => items.find((i) => i.pick === "since"));
		await fake.run("pullRequests.pickCommitRange");
		await settle(30);
		check(
			"when git lacks the pull request's head, the list says so above its rows",
			[(await rows(view)).length, view.message],
			[6, "This worktree doesn't have hhhhhhh, the pull request's head. Refresh to fetch it, or show changes from all commits."],
		);
	}
	{
		// The pull request's head and a commit a file was viewed at missing
		// until fetched
		const viewed = "a".repeat(40);
		const fetched = new Set();
		const gitReply = (args) => {
			if (args.includes("fetch")) return fetched.add(args.at(-1)), [""];
			if (args.includes("cat-file")) return fetched.has(args.at(-1).replace("^{commit}", "")) ? [""] : ["", "missing"];
		};
		const { fake, activate, calls } = start({ gitReply, globalState: { "pullRequests.viewedAtCommits": { "owner/shop#7": { "src/cart/total.js": { oid: viewed, at: new Date().toISOString() } } } } });
		await activate();
		const view = fake.treeViews["pullRequests.files"];
		view.fireVisible(true);
		await settle(30);
		fake.answers.push((items) => items.find((i) => i.pick === "since"));
		await fake.run("pullRequests.pickCommitRange");
		await settle(30);
		check(
			"Since You Viewed Each File fetches the commits git lacks, and needs no Refresh",
			[view.message, calls.filter((c) => c.includes(" fetch ")).map((c) => c.split(" ").at(-1)).sort()],
			[undefined, [viewed, "h".repeat(40)].sort()],
		);
	}
	{
		// Show Commits on a pull request whose head this clone lacks, as a
		// merged one's deleted branch leaves: fetched by number first
		const fetched = new Set();
		let refuse = false;
		const gitReply = (args) => {
			if (args.includes("fetch")) return refuse ? ["", "network down"] : (fetched.add("pull"), [""]);
			if (args.includes("cat-file")) return fetched.has("pull") ? [""] : ["", "missing"];
		};
		const { fake, activate, calls } = start({ gitReply });
		await activate();
		fake.treeViews["pullRequests.files"].fireVisible(true);
		await settle(30);
		fake.vscode.commands.getCommands = async () => ["betterGit.showPullRequestCommits"];
		await fake.run("pullRequests.showCommits");
		const fetches = calls.filter((c) => c.startsWith("git") && c.includes(" fetch "));
		check(
			"Show Commits fetches a pull request's commits this clone lacks into their own ref, with progress, then opens Cmd+6 on them",
			[fetches[0] && fetches[0].split(" ").at(-1), fake.progress.some((p) => /Loading the commits of #7/.test(p.title)), fake.executed.filter((e) => e[0] === "betterGit.showPullRequestCommits").length],
			["+pull/7/head:refs/pull-requests/merged/7", true, 1],
		);
		fetched.clear();
		refuse = true;
		await fake.run("pullRequests.showCommits");
		check(
			"and says so, opening nothing, when the fetch fails",
			[fake.messages.some((m) => m.level === "error" && /Couldn't fetch the commits of #7/.test(m.text)), fake.executed.filter((e) => e[0] === "betterGit.showPullRequestCommits").length],
			[true, 1],
		);
	}
	{
		// Off the pull request's branch, Refresh never fetches
		const { fake, activate, calls } = start({ branch: "main", list: [listed(7)] });
		await activate();
		await settle(30);
		await fake.run("pullRequests.refreshThisPullRequest");
		await settle(30);
		check("Refresh off the pull request's branch fetches nothing", calls.some((c) => c.startsWith("git") && c.includes(" fetch ")), false);
	}
	{
		// A binary file and a large change ask before their diff opens
		const heavyFiles = [changed("src/cart/total.js"), { ...changed("lib/tool.bin"), additions: 0, deletions: 0 }, { ...changed("data/rows.csv"), additions: 6000, deletions: 10 }];
		const { fake, activate } = start({
			detail: detailNode(7, heavyFiles),
			gitReply: (args) => (args.includes("--numstat") ? ["3\t1\tsrc/cart/total.js\n-\t-\tlib/tool.bin\n6000\t10\tdata/rows.csv\n"] : undefined),
		});
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		const described = async () => (await rows(files)).filter((r) => /tool|rows|total/.test(r)).map((r) => r.trim());
		check(
			"a binary file's row says so in place of its line counts, and a large diff's says it's large",
			await described(),
			["[ ] rows.csv (+6000 −10 · large diff)", "[ ] tool.bin (binary)", "[ ] total.js (+3 −1 · 1 unresolved)"],
		);
		const diffs = () => fake.executed.filter((e) => e[0] === "vscode.diff").length;
		const page = () => fake.panels.filter((p) => p.viewType === "pullRequests.unchanged").at(-1);
		const messages = fake.messages.length;
		let before = diffs();
		await fake.run("pullRequests.openFile", "data/rows.csv");
		check(
			"opening a large diff shows a page in its place saying so, with Load Diff and Mark Viewed, and no pop-up",
			[page().title, page().webview.html.includes("This file has a large diff (6,010 lines changed), so it isn't loaded yet."), page().webview.html.includes('href="command:pullRequests.loadHeldDiff?%5B%22data%2Frows.csv%22%5D"'), page().webview.html.includes('href="command:pullRequests.markFileViewed?%5B%22data%2Frows.csv%22%5D"'), page().options.enableCommandUris.includes("pullRequests.loadHeldDiff"), fake.messages.length - messages, diffs() - before],
			["rows.csv (large diff)", true, true, true, true, 0, 0],
		);
		check("the page says Load Diff shows it as the file, as so large a diff takes seconds", page().webview.html.includes("Load Diff shows it as the file with its changes marked, as a diff this large takes seconds to show."), true);
		const held = page();
		asFileEditors(fake);
		const shownFile = () => fake.shown.filter((s) => s.uri.fsPath === "/shop/data/rows.csv").length;
		const shownBefore = shownFile();
		await fake.run("pullRequests.loadHeldDiff", "data/rows.csv");
		check("Load Diff opens a large file as the file with its changes marked, not as VS Code's diff, and closes the page", [diffs() - before, shownFile() - shownBefore, held.disposed], [0, 1, true]);
		before = diffs();
		await fake.run("pullRequests.openFile", "data/rows.csv");
		check("from then on it opens without the page, as the file again", [diffs() - before, shownFile() - shownBefore, fake.panels.filter((p) => p.viewType === "pullRequests.unchanged" && !p.disposed).length], [0, 2, 0]);
		await fake.run("pullRequests.openFile", "lib/tool.bin");
		check(
			"a binary file's page offers Open File too, which opens the file itself",
			[page().title, page().webview.html.includes("This is a binary file, so its diff isn't shown."), page().webview.html.includes('href="command:pullRequests.openHeldFile?%5B%22lib%2Ftool.bin%22%5D"')],
			["tool.bin (binary)", true, true],
		);
		await fake.run("pullRequests.openHeldFile", "lib/tool.bin");
		check("Open File opens the file itself", fake.executed.at(-1).slice(0, 2).map((a) => (a && a.fsPath) || a), ["vscode.open", "/shop/lib/tool.bin"]);
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputWebview("mainThreadWebview-pullRequests.unchanged") };
		const opened = fake.executed.length;
		await fake.run("pullRequests.nextFile");
		await settle();
		check(
			"Cmd+E on the page goes on to the next file in the list",
			fake.executed.slice(opened).filter((e) => e[0] === "vscode.diff").map((e) => e[3]),
			["total.js (#7)"],
		);
		fake.answers.push(undefined);
		await fake.run("pullRequests.openAllChanges");
		const all = fake.executed.filter((e) => e[0] === "vscode.changes").at(-1);
		check(
			"Open All Changes leaves out a binary file whose diff wasn't asked for, and says so",
			[all[2].map((r) => r[0].fsPath), fake.messages.filter((m) => /^Left out of All Changes/.test(m.text || "")).at(-1).text],
			[["/shop/src/cart/total.js", "/shop/data/rows.csv"], "Left out of All Changes, as large, binary or generated: tool.bin."],
		);
	}
	{
		// A generated file that is also large says both, and Load Diff opens
		// it as the file; a small generated one's Load Diff opens its diff
		const files = [changed("src/cart/total.js"), { ...changed("build/deps.txt"), additions: 6000, deletions: 10 }, changed("build/small.txt")];
		const { fake, activate } = start({
			detail: detailNode(7, files),
			gitReply: (args) => (args.includes("check-attr") ? [args.slice(args.indexOf("--") + 1).map((p) => `${p}\0linguist-generated\0${p.startsWith("build/") ? "set" : "unspecified"}\0`).join("")] : undefined),
		});
		await activate();
		fake.treeViews["pullRequests.files"].fireVisible(true);
		await settle(30);
		asFileEditors(fake);
		const diffs = () => fake.executed.filter((e) => e[0] === "vscode.diff").map((e) => e[3]);
		const page = () => fake.panels.filter((p) => p.viewType === "pullRequests.unchanged").at(-1);
		const shown = (p) => fake.shown.filter((s) => s.uri.fsPath === `/shop/${p}`).length;
		await fake.run("pullRequests.openFile", "build/deps.txt");
		check(
			"a large generated file's page says it's generated and that Load Diff shows it as the file",
			[page().title, page().webview.html.includes("This is a generated file"), page().webview.html.includes("Load Diff shows it as the file with its changes marked")],
			["deps.txt (generated)", true, true],
		);
		const before = diffs().length;
		await fake.run("pullRequests.loadHeldDiff", "build/deps.txt");
		check("Load Diff on a large generated file opens it as the file, not as VS Code's diff", [diffs().length - before, shown("build/deps.txt")], [0, 1]);
		await fake.run("pullRequests.openFile", "build/small.txt");
		check("a small generated file's page doesn't say it opens as the file", page().webview.html.includes("Load Diff shows it as the file"), false);
		await fake.run("pullRequests.loadHeldDiff", "build/small.txt");
		check("Load Diff on a small generated file opens its diff", [diffs().slice(before), shown("build/small.txt")], [["small.txt (#7)"], 0]);
	}
	{
		// A file whose either side git says is over 1 MB is held back, though
		// its counts are small and the worktree's copy is no help; so is one
		// GitHub gives no changed lines for, as for a diff too big for it
		const files = [changed("src/cart/total.js"), { ...changed("deps.txt"), additions: 1, deletions: 2 }, { ...changed("classpath.txt"), additions: 0, deletions: 0 }];
		const sizes = { [`${"h".repeat(40)}:deps.txt`]: "7740570\n" };
		const { fake, activate, calls } = start({
			detail: detailNode(7, files),
			gitReply: (args) => (args.includes("cat-file") && args.includes("-s") ? [sizes[args.at(-1)] || "120\n"] : undefined),
		});
		await activate();
		const view = fake.treeViews["pullRequests.files"];
		view.fireVisible(true);
		await settle(30);
		asFileEditors(fake);
		const diffs = () => fake.executed.filter((e) => e[0] === "vscode.diff").map((e) => e[3]);
		const page = () => fake.panels.filter((p) => p.viewType === "pullRequests.unchanged" && !p.disposed).at(-1);
		const shown = (p) => fake.shown.filter((s) => s.uri.fsPath === `/shop/${p}`).length;
		check("a file GitHub gives no changed lines for says large diff in its row", (await rows(view)).filter((r) => /classpath/.test(r)).map((r) => r.trim()), ["[ ] classpath.txt (+0 −0 · large diff)"]);
		const before = diffs().length;
		await fake.run("pullRequests.openFile", "deps.txt");
		check(
			"a file whose head side git says is 7.4 MB opens to a page saying so, not to VS Code's diff, git asked only for the sizes",
			[page() && page().title, page() && page().webview.html.includes("This file is 7.4 MB, so its diff isn&#39;t loaded yet.") || (page() && page().webview.html.includes("This file is 7.4 MB, so its diff isn't loaded yet.")), diffs().length - before, calls.some((c) => c.includes(`show ${"h".repeat(40)}:deps.txt`))],
			["deps.txt (large diff)", true, 0, false],
		);
		await fake.run("pullRequests.loadHeldDiff", "deps.txt");
		check("its Load Diff opens it as the file with its changes marked", [diffs().length - before, shown("deps.txt")], [0, 1]);
		await fake.run("pullRequests.openFile", "classpath.txt");
		check(
			"a file GitHub gives no changed lines for opens to a page saying so",
			[page() && page().title, page() && (page().webview.html.includes("GitHub gives no count of its changed lines")), diffs().length - before],
			["classpath.txt (large diff)", true, 0],
		);
		await fake.run("pullRequests.loadHeldDiff", "classpath.txt");
		check("and its Load Diff opens it as the file too", [diffs().length - before, shown("classpath.txt")], [0, 1]);
	}
	{
		// A UTF-16 file's old side is read in UTF-16, as VS Code reads the
		// worktree's copy, so the diff shows the one line changed and not every
		// line, which VS Code's diff gives up on after 5 seconds
		const text = "+--- com.example:one:1.0.0\r\n+--- com.example:two:1.0.0\r\n";
		const encoded = {
			"utf16le.txt": Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]),
			"utf16be.txt": Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, "utf16le").swap16()]),
			"marked.txt": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]),
			"plain.txt": Buffer.from(text),
		};
		const files = Object.keys(encoded).map((p) => changed(p));
		const { fake, activate } = start({
			detail: detailNode(7, files),
			gitReply: (args) => {
				if (!args.includes("show")) return undefined;
				const name = Object.keys(encoded).find((p) => args.at(-1).endsWith(`:${p}`));
				return name ? [encoded[name]] : undefined;
			},
		});
		await activate();
		fake.treeViews["pullRequests.files"].fireVisible(true);
		await settle(30);
		const oldSides = [];
		for (const p of Object.keys(encoded)) {
			await fake.run("pullRequests.openFile", p);
			const diff = fake.executed.filter((e) => e[0] === "vscode.diff").at(-1);
			oldSides.push((await fake.vscode.workspace.openTextDocument(diff[1])).getText());
		}
		check("a diff's old side is read as UTF-16 by its byte order mark, and as UTF-8 with or without one", oldSides, [text, text, text, text]);
	}
	{
		// A UTF-16 file git calls binary is text: its row has line counts,
		// from GitHub or from its two sides when GitHub gave none, and it
		// opens straight into its diff; a file that is really binary stays so
		const utf16 = (s) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, "utf16le")]);
		const before = "+--- a:one:1.0.0\r\n+--- a:two:1.0.0\r\n+--- a:three:1.0.0\r\n";
		const after = "+--- a:one:1.0.0\r\n+--- a:two:2.0.0\r\n+--- a:three:1.0.0\r\n+--- a:four:1.0.0\r\n";
		const files = [changed("src/cart/total.js"), { ...changed("deps.txt"), additions: 0, deletions: 0 }, { ...changed("counted.txt"), additions: 4, deletions: 2 }, { ...changed("tool.bin"), additions: 0, deletions: 0 }];
		const { fake, activate } = start({
			detail: detailNode(7, files),
			gitReply: (args) => {
				if (args.includes("--numstat")) return ["3\t1\tsrc/cart/total.js\n-\t-\tdeps.txt\n-\t-\tcounted.txt\n-\t-\ttool.bin\n"];
				const spec = args.at(-1);
				if (!args.includes("cat-file") || !args.includes("blob")) return undefined;
				if (spec.endsWith(":tool.bin")) return [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])];
				if (spec.endsWith(".txt")) return [utf16(spec.startsWith("hhh") ? after : before)];
				return undefined;
			},
		});
		await activate();
		const view = fake.treeViews["pullRequests.files"];
		view.fireVisible(true);
		await settle(30);
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		await settle(30);
		check(
			"a UTF-16 file's row has its line counts, worked out from its sides when GitHub gave none, and a really binary file's says binary",
			(await rows(view)).filter((r) => /deps|counted|tool/.test(r)).map((r) => r.trim()),
			["[ ] counted.txt (+4 −2)", "[ ] deps.txt (+2 −1)", "[ ] tool.bin (binary)"],
		);
		const diffs = () => fake.executed.filter((e) => e[0] === "vscode.diff").map((e) => e[3]);
		const page = () => fake.panels.filter((p) => p.viewType === "pullRequests.unchanged" && !p.disposed).at(-1);
		const count = diffs().length;
		await fake.run("pullRequests.openFile", "deps.txt");
		check("a UTF-16 file opens straight into its diff, with no binary page", [diffs().slice(count), !!page()], [["deps.txt (#7)"], false]);
		await fake.run("pullRequests.openFile", "tool.bin");
		check("a really binary file still opens to its binary page", [page() && page().title, diffs().length - count], ["tool.bin (binary)", 1]);
	}
	{
		// A file whose only change is its line endings says so in its row,
		// opens to a page saying so, and Show Diff marks each changed ending;
		// a file that also changes text opens straight into its diff, its
		// changed endings marked too
		const lf = "Feature: garden\n  Scenario: one\n    Given a flower\n";
		const crlf = lf.replace(/\n/g, "\r\n");
		const mixedBefore = "one\ntwo\nthree\n";
		const mixedAfter = "one\r\nTWO\nthree\r\n";
		const files = [changed("src/cart/total.js"), { ...changed("e2e/garden.feature"), additions: 3, deletions: 3 }, { ...changed("notes.txt"), additions: 3, deletions: 3 }];
		const { fake, activate } = start({
			detail: detailNode(7, files),
			gitReply: (args) => {
				if (args.includes("--numstat")) return args.includes("--ignore-cr-at-eol") ? ["3\t1\tsrc/cart/total.js\n0\t0\te2e/garden.feature\n1\t1\tnotes.txt\n"] : ["3\t1\tsrc/cart/total.js\n3\t3\te2e/garden.feature\n3\t3\tnotes.txt\n"];
				if (!args.includes("cat-file") || !args.includes("blob")) return undefined;
				const spec = args.at(-1);
				const now = spec.startsWith("hhh");
				if (spec.endsWith(":e2e/garden.feature")) return [Buffer.from(now ? crlf : lf)];
				if (spec.endsWith(":notes.txt")) return [Buffer.from(now ? mixedAfter : mixedBefore)];
				return undefined;
			},
		});
		await activate();
		const view = fake.treeViews["pullRequests.files"];
		view.fireVisible(true);
		await settle(30);
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		await settle(30);
		check(
			"a file whose only change is its line endings says so in its row, in place of its line counts; one that also changes text keeps its counts",
			(await rows(view)).filter((r) => /garden|notes/.test(r)).map((r) => r.trim()),
			["[ ] garden.feature (line endings only · LF → CRLF)", "[ ] notes.txt (+3 −3)"],
		);
		const diffs = () => fake.executed.filter((e) => e[0] === "vscode.diff");
		const page = () => fake.panels.filter((p) => p.viewType === "pullRequests.unchanged" && !p.disposed).at(-1);
		const count = diffs().length;
		await fake.run("pullRequests.openFile", "e2e/garden.feature");
		check(
			"opening it shows a page saying only its line endings changed, on how many lines, with Show Diff and Mark Viewed, and no diff",
			[page() && page().title, page() && page().webview.html.includes("Only line endings changed: LF → CRLF on 3 lines."), page() && page().webview.html.includes('href="command:pullRequests.loadHeldDiff?%5B%22e2e%2Fgarden.feature%22%5D">Show Diff</a>'), page() && page().webview.html.includes("Mark Viewed</a>"), diffs().length - count],
			["garden.feature (line endings)", true, true, true, 0],
		);
		await fake.run("pullRequests.loadHeldDiff", "e2e/garden.feature");
		await settle(30);
		const shown = diffs().at(-1);
		const editorOf = (uri) => ({ document: { uri }, setDecorations: (type, ranges) => fake.decorations.push({ uri, ranges }) });
		const marks = async (diff) => {
			fake.decorations.length = 0;
			fake.vscode.window.visibleTextEditors = [editorOf(diff[1]), editorOf(diff[2])];
			fake.fireVisibleEditors();
			await settle(30);
			return fake.decorations.filter((d) => d.ranges.length).map((d) => [d.uri.scheme, d.ranges.map((r) => `${r.range.start.line}${r.renderOptions.after.contentText}`)]);
		};
		check(
			"Show Diff opens its diff, with each line's old ending marked on the old side and its new ending on the new side",
			[shown[3], await marks(shown)],
			["garden.feature (#7)", [["pullRequests-git", ["0 ↵ LF", "1 ↵ LF", "2 ↵ LF"]], ["file", ["0 ↵ CRLF", "1 ↵ CRLF", "2 ↵ CRLF"]]]],
		);
		await fake.run("pullRequests.openFile", "notes.txt");
		await settle(30);
		const mixed = diffs().at(-1);
		check(
			"a file that also changes text opens straight into its diff, with only the kept lines whose ending changed marked",
			[mixed[3], await marks(mixed)],
			["notes.txt (#7)", [["pullRequests-git", ["0 ↵ LF", "2 ↵ LF"]], ["file", ["0 ↵ CRLF", "2 ↵ CRLF"]]]],
		);
		fake.vscode.window.visibleTextEditors = [];
	}
	{
		// A file the head's .gitattributes marks linguist-generated is held
		// back as GitHub holds it, and one button marks them all viewed
		const generatedFiles = [changed("src/cart/total.js"), changed("dist/app.js"), changed("dist/app.map"), changed("dist/kept.js", "MODIFIED", true)];
		const attrs = { "dist/app.js": "set", "dist/app.map": "true", "dist/kept.js": "set", "src/cart/total.js": "unspecified" };
		const asked = [];
		const { fake, activate, calls } = start({
			detail: detailNode(7, generatedFiles),
			gitReply: (args) => {
				if (!args.includes("check-attr")) return undefined;
				asked.push(args);
				const paths = args.slice(args.indexOf("--") + 1);
				return [paths.map((p) => `${p}\0linguist-generated\0${attrs[p] || "unspecified"}\0`).join("")];
			},
		});
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		check("the attribute is read from the pull request's head", (asked[0] || []).slice((asked[0] || []).indexOf("--source"), (asked[0] || []).indexOf("--source") + 2), ["--source", "h".repeat(40)]);
		check(
			"a generated file's row says so",
			(await rows(files)).filter((r) => /app|kept|total/.test(r)).map((r) => r.trim()),
			["[ ] app.js (+3 −1 · generated)", "[ ] app.map (+3 −1 · generated)", "[x] kept.js (+3 −1 · generated)", "[ ] total.js (+3 −1 · 1 unresolved)"],
		);
		const shown = () => (fake.executed.filter((e) => e[0] === "setContext" && e[1] === "pullRequests.generatedUnviewed").at(-1) || [])[2];
		check("Mark Generated Files as Viewed is in the Command Palette while a generated file isn't viewed", shown(), true);
		const diffs = () => fake.executed.filter((e) => e[0] === "vscode.diff").length;
		const page = () => fake.panels.filter((p) => p.viewType === "pullRequests.unchanged").at(-1);
		const messages = fake.messages.length;
		const before = diffs();
		await fake.run("pullRequests.openFile", "dist/app.js");
		const markAll = 'href="command:pullRequests.markGeneratedViewed?%5B%5D">Mark All Generated Files as Viewed (2)</a>';
		check(
			"opening a generated file shows a page in its place saying why, with Load Diff, Mark Viewed and Mark All Generated Files as Viewed, and no pop-up",
			[page().title, page().webview.html.includes("This is a generated file: the pull request&#39;s .gitattributes marks it linguist-generated") || page().webview.html.includes("This is a generated file: the pull request's .gitattributes marks it linguist-generated"), page().webview.html.includes('href="command:pullRequests.loadHeldDiff?%5B%22dist%2Fapp.js%22%5D"'), page().webview.html.includes('href="command:pullRequests.markFileViewed?%5B%22dist%2Fapp.js%22%5D"'), page().webview.html.includes(markAll), fake.messages.length - messages, diffs() - before],
			["app.js (generated)", true, true, true, true, 0, 0],
		);
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		check("opening another file's diff closes the page", fake.panels.filter((p) => p.viewType === "pullRequests.unchanged" && !p.disposed).length, 0);
		await fake.run("pullRequests.previousFile");
		await settle(30);
		check("Cmd+Q still steps onto a generated file, which shows its page", [page().title, page().disposed], ["kept.js (generated)", false]);
		await fake.run("pullRequests.openFile", "dist/app.js");
		await fake.run("pullRequests.markFileViewed", "dist/app.js");
		await settle(30);
		check(
			"Mark Viewed marks this file viewed, and the page then says so and counts one generated file left",
			[(graphqlCalls(calls, "markFileAsViewed").at(-1) || "").includes("dist/app.js"), page().webview.html.includes("Mark Viewed</a>"), page().webview.html.includes("Viewed · ") , page().webview.html.includes("Mark All Generated Files as Viewed (1)")],
			[true, false, true, true],
		);
		await fake.run("pullRequests.markGeneratedViewed");
		await settle(30);
		const marked = graphqlCalls(calls, "markFileAsViewed").at(-1) || "";
		check(
			"Mark All Generated Files as Viewed marks every generated file not yet viewed in one request, and then leaves the page and the Command Palette",
			[marked.includes("dist/app.map"), marked.includes("dist/kept.js"), marked.includes("total.js"), shown(), page().webview.html.includes("Mark All Generated")],
			[true, false, false, false, false],
		);
		check(
			"their boxes are ticked",
			(await rows(files)).filter((r) => /app\./.test(r)).map((r) => r.trim().slice(0, 3)),
			["[x]", "[x]"],
		);
	}
	{
		// A file .gitattributes says nothing of is generated when Linguist's
		// own rules say so, by its path or by its text at the head, and
		// linguist-generated=false takes a file back out
		const files = [changed("package-lock.json"), changed("api/types.go"), changed("api/client.go"), changed("web/yarn.lock"), changed("tools/pnpm-lock.yaml"), changed("old/gone.go", "DELETED")];
		const attrs = { "tools/pnpm-lock.yaml": "false" };
		const texts = { "api/types.go": "// Code generated by protoc-gen-go. DO NOT EDIT.\npackage api\n", "api/client.go": "package api\n\nfunc New() {}\n" };
		const read = [];
		const { fake, activate } = start({
			detail: detailNode(7, files),
			gitReply: (args) => {
				if (args.includes("check-attr")) return [args.slice(args.indexOf("--") + 1).map((p) => `${p}\0linguist-generated\0${attrs[p] || "unspecified"}\0`).join("")];
				if (!args.includes("show") || !args.at(-1).startsWith("h".repeat(40) + ":")) return undefined;
				const file = args.at(-1).slice(41);
				read.push(file);
				return [texts[file] || ""];
			},
		});
		await activate();
		const view = fake.treeViews["pullRequests.files"];
		view.fireVisible(true);
		await settle(30);
		check(
			"Linguist's rules mark a lock file by its path and a Go file by its header; an attribute of false wins",
			(await rows(view)).filter((r) => /lock|\.go/.test(r)).map((r) => r.trim()),
			["[ ] client.go (+3 −1)", "[ ] types.go (+3 −1 · generated)", "[ ] gone.go (+3 −1)", "[ ] pnpm-lock.yaml (+3 −1)", "[ ] yarn.lock (+3 −1)", "[ ] package-lock.json (+3 −1 · generated)"],
		);
		check("only the files a text rule could match are read, at the head, and not a deleted one", read.sort(), ["api/client.go", "api/types.go"]);
	}
	{
		// An image file opens to its images, as GitHub shows them, without asking
		const imageFiles = [changed("img/logo.png"), changed("img/new.png", "ADDED"), changed("img/old.gif", "DELETED"), changed("img/icon.svg"), changed("img/huge.png")];
		const { fake, vscode, activate } = start({
			detail: detailNode(7, imageFiles),
			gitReply: (args) => {
				if (args.includes("--numstat")) return ["-\t-\timg/logo.png\n-\t-\timg/new.png\n-\t-\timg/old.gif\n4\t1\timg/icon.svg\n-\t-\timg/huge.png\n"];
				if (args.includes("cat-file") && args.includes("-s")) return [args.at(-1).endsWith("huge.png") ? `${30 * 1024 * 1024}\n` : "9\n"];
				if (args.includes("show") && /:img\//.test(args.at(-1))) return [`old bytes`];
				return undefined;
			},
		});
		vscode.workspace.fs.stat = async (uri) => ({ size: uri.fsPath.endsWith("huge.png") ? 30 * 1024 * 1024 : 9 });
		vscode.workspace.fs.readFile = async () => Buffer.from("new bytes");
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		const page = () => fake.panels.filter((p) => p.viewType === "pullRequests.image").at(-1);
		const shown = (panel) => {
			const html = panel.kept.webview.html;
			return {
				sides: [...html.matchAll(/<figure class="side (\w+)">/g)].map((m) => m[1]),
				images: [...html.matchAll(/src="data:([^;]+);base64,([^"]*)"/g)].map((m) => [m[1], Buffer.from(m[2], "base64").toString()]),
				notes: [...html.matchAll(/<p class="note">([^<]*)<\/p>/g)].map((m) => m[1]),
				buttons: [...html.matchAll(/<button id="(\w+)"/g)].map((m) => m[1]),
			};
		};
		const diffs = () => fake.executed.filter((e) => e[0] === "vscode.diff").length;
		const asked = fake.messages.length;
		const before = diffs();
		await fake.run("pullRequests.openFile", "img/logo.png");
		await settle();
		check(
			"a changed image opens to its old and new images side by side, asking nothing and opening no diff",
			[fake.messages.length - asked, diffs() - before, page().title, shown(page())],
			[0, 0, "logo.png (#7)", { sides: ["old", "new"], images: [["image/png", "old bytes"], ["image/png", "new bytes"]], notes: [], buttons: ["open"] }],
		);
		check("each side is labelled with its size", (page().kept.webview.html.match(/<span class="bytes">9 B<\/span>/g) || []).length, 2);
		await fake.run("pullRequests.openFile", "img/new.png");
		await settle();
		check(
			"an added image shows its new image alone, in the same page",
			[fake.panels.filter((p) => p.viewType === "pullRequests.image").length, shown(page()).sides, shown(page()).images],
			[1, ["new"], [["image/png", "new bytes"]]],
		);
		await fake.run("pullRequests.openFile", "img/old.gif");
		await settle();
		check("a deleted image shows its old image alone, read from git, with no Open File", [shown(page()).sides, shown(page()).images, shown(page()).buttons], [["old"], [["image/gif", "old bytes"]], []]);
		await fake.run("pullRequests.openFile", "img/huge.png");
		await settle();
		check(
			"a side past 20 MB isn't loaded, and says how big it is",
			[shown(page()).images, shown(page()).notes],
			[[], ["30.0 MB is too large to show here. Open the file to see it.", "30.0 MB is too large to show here. Open the file to see it."]],
		);
		await fake.run("pullRequests.openFile", "img/icon.svg");
		await settle();
		const svg = shown(page());
		check("an SVG is drawn as an image from a data URI, never as markup, with Show Text Diff", [svg.images.map((i) => i[0]), svg.buttons, /<svg/.test(page().kept.webview.html)], [["image/svg+xml", "image/svg+xml"], ["text", "open"], false]);
		const textBefore = diffs();
		page().receive({ type: "text" });
		await settle();
		check("Show Text Diff opens the SVG's text as a diff", [diffs() - textBefore, fake.executed.filter((e) => e[0] === "vscode.diff").at(-1)[3]], [1, "icon.svg (text)"]);
		page().receive({ type: "open" });
		check("Open File opens the image in VS Code's image preview", fake.executed.at(-1).slice(0, 3).map((a) => (a && a.fsPath) || a), ["vscode.openWith", "/shop/img/icon.svg", "imagePreview.previewEditor"]);
		vscode.window.tabGroups.activeTabGroup.activeTab = { input: new vscode.TabInputWebview("mainThreadWebview-pullRequests.image") };
		const marked = fake.executed.length;
		await fake.run("pullRequests.markViewedAndNext");
		await settle(30);
		check("Cmd+Enter on the image page marks its file viewed", (await rows(files)).map((r) => r.trim()).includes("[x] icon.svg (+3 −1)"), true);
		check("and opens the next file", fake.executed.length > marked, true);
	}
	{
		// A PDF file opens to its two versions drawn side by side by the PDF
		// Viewer's page, without asking and with no diff of its bytes
		const pdfFiles = [changed("docs/steps.pdf"), changed("docs/new.pdf", "ADDED"), changed("docs/old.pdf", "DELETED")];
		const { fake, vscode, activate } = start({
			detail: detailNode(8, pdfFiles),
			gitReply: (args) => {
				if (args.includes("--numstat")) return ["-\t-\tdocs/steps.pdf\n-\t-\tdocs/new.pdf\n-\t-\tdocs/old.pdf\n"];
				if (args.includes("cat-file") && args.includes("-s")) return ["9\n"];
				if (args.includes("show") && /:docs\//.test(args.at(-1))) return [`%PDF old`];
				return undefined;
			},
		});
		vscode.workspace.fs.stat = async () => ({ size: 9 });
		vscode.workspace.fs.readFile = async () => Buffer.from("%PDF new");
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		const page = () => fake.panels.filter((p) => p.viewType === "pullRequests.pdf").at(-1);
		// What the page is sent once it says it's ready: each side's label and text
		const sent = async (panel) => {
			panel.posted.length = 0;
			await panel.receive({ type: "ready" });
			const load = panel.posted.find((m) => m.type === "load");
			return load && load.sides.map((s) => [s.side, s.label, s.data ? Buffer.from(s.data).toString() : s.note]);
		};
		const diffs = () => fake.executed.filter((e) => e[0] === "vscode.diff").length;
		const asked = fake.messages.length;
		const before = diffs();
		await fake.run("pullRequests.openFile", "docs/steps.pdf");
		await settle();
		check(
			"a changed PDF opens to the PDF page, asking nothing and opening no diff of its bytes",
			[fake.messages.length - asked, diffs() - before, fake.panels.some((p) => p.viewType === "pullRequests.unchanged" || /binary/.test(p.title || "")), page() && page().title],
			[0, 0, false, "steps.pdf (#8)"],
		);
		check("its old version from git and its new one from the worktree are sent side by side", await sent(page()), [["old", "Before", "%PDF old"], ["new", "After", "%PDF new"]]);
		const html = page().kept.webview.html;
		check(
			"the page is the PDF Viewer's, loading its script and PDF.js from the pdfjs-dist package the PDF Viewer installs",
			[/src="webview:[^"]*pdf-viewer\/media\/diff\.js"/.test(html), /data-pdfjs="webview:[^"]*pdf-viewer\/node_modules\/pdfjs-dist\/legacy\/build\/pdf\.min\.mjs"/.test(html), /data-worker="webview:[^"]*pdf-viewer\/node_modules\/pdfjs-dist\/legacy\/build\/pdf\.worker\.min\.mjs"/.test(html)],
			[true, true, true],
		);
		check("and may load nothing else", page().options.localResourceRoots.map((u) => u.path.split("/pdf-viewer/").pop()), ["media", "node_modules/pdfjs-dist/legacy/build"]);
		await fake.run("pullRequests.openFile", "docs/new.pdf");
		await settle();
		check("an added PDF shows its new version alone, in the same page", [fake.panels.filter((p) => p.viewType === "pullRequests.pdf").length, await sent(page())], [1, [["new", "Added", "%PDF new"]]]);
		await fake.run("pullRequests.openFile", "docs/old.pdf");
		await settle();
		const deleted = await sent(page());
		check("a deleted PDF shows its old version alone, read from git, with no Open File", [deleted, page().posted.find((m) => m.type === "load").canOpen], [[["old", "Deleted", "%PDF old"]], false]);
		await fake.run("pullRequests.openFile", "docs/steps.pdf");
		await settle();
		await sent(page());
		page().receive({ type: "open" });
		check("Open File opens the new version, which the PDF Viewer shows", fake.executed.at(-1).slice(0, 2).map((a) => (a && a.fsPath) || a), ["vscode.open", "/shop/docs/steps.pdf"]);
		const side = vscode.Uri.from({ scheme: "pullRequests-git", path: "/docs/steps.pdf", query: JSON.stringify({ dir: "/shop", ref: "abc123", file: "docs/steps.pdf" }) });
		const bytes = await fake.run("pullRequests.readBytes", side);
		check("a side from git is read as bytes for the PDF Viewer, which VS Code's file system can't read", Buffer.from(bytes || []).toString(), "%PDF old");
		vscode.window.tabGroups.activeTabGroup.activeTab = { input: new vscode.TabInputWebview("mainThreadWebview-pullRequests.pdf") };
		await fake.run("pullRequests.markViewedAndNext");
		await settle(30);
		check("Cmd+Enter on the PDF page marks its file viewed", (await rows(files)).map((r) => r.trim()).some((r) => r.startsWith("[x] steps.pdf")), true);
	}
	{
		// CODEOWNERS read as GitHub reads it, the last matching line winning
		const { parse, ownersFor, ownedBy } = require("../code-owners");
		const rules = parse(
			[
				"# comments and blank lines are skipped",
				"",
				"*       @everyone",
				"*.md    @writers @Me",
				"/src/   @builders",
				"docs/*  @docs-team",
				"apps/   @apps",
				"/src/vendor",
				"build/logs @org/ops",
			].join("\n"),
		);
		check(
			"each path's owners come from the last line matching it: wildcards in one folder, / from the top, a folder covering what's under it, a line with no owners leaving none",
			["notes.txt", "guide/README.md", "src/app.js", "src/vendor/lib.js", "docs/intro.txt", "docs/deep/more.txt", "web/apps/x.js", "build/logs/a.log", "src/README.md"].map((p) => ownersFor(rules, p)),
			[["@everyone"], ["@writers", "@Me"], ["@builders"], [], ["@docs-team"], ["@everyone"], ["@apps"], ["@org/ops"], ["@builders"]],
		);
		check("you own a file when CODEOWNERS names you, whatever the case, but not a team", [ownedBy(["@writers", "@Me"], "me"), ownedBy(["@org/ops"], "ops"), ownedBy([], "me")], [true, false, false]);
	}
	{
		// The name filter's words
		const { fileFilter } = require("../file-filter");
		const paths = ["src/cart/total.js", "README.md", "docs/guides/setup.md", "docs/old.md", "src/app.js"];
		const pick = (text) => paths.filter(fileFilter(text));
		check(
			"a word is found anywhere in the path; a glob without / matches the name and one with / the whole path; several words list a file matching any",
			[pick("cart"), pick("*.md"), pick("docs/*.md"), pick("docs/**"), pick("CART, readme"), fileFilter("  ")],
			[["src/cart/total.js"], ["README.md", "docs/guides/setup.md", "docs/old.md"], ["docs/old.md"], ["docs/guides/setup.md", "docs/old.md"], ["src/cart/total.js", "README.md"], undefined],
		);
	}
	{
		// The Files view's name filter and code owners
		const codeowners = "*.md @me\n/src/ @builders\n";
		const base = "b".repeat(40);
		const { fake, activate, context } = start({
			gitReply: (args) => {
				if (!args.includes("show") || !String(args.at(-1)).endsWith("CODEOWNERS")) return undefined;
				return args.at(-1) === `${base}:.github/CODEOWNERS` ? [codeowners] : ["", "no such path"];
			},
		});
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		const contextOf = (key) => (fake.executed.filter((e) => e[0] === "setContext" && e[1] === key).at(-1) || [])[2];
		const itemOf = async (name) => {
			const walk = async (nodes) => {
				for (const node of nodes) {
					const item = files.provider.getTreeItem(node);
					if (item.label === name) return item;
					if (node.children) {
						const found = await walk(node.children);
						if (found) return found;
					}
				}
			};
			return walk(await files.provider.getChildren());
		};
		check(
			"the base's .github/CODEOWNERS is read, a file you own says so in its row, and each row's tooltip names its owners",
			[contextOf("pullRequests.hasCodeOwners"), (await itemOf("README.md")).description, /Code owners: @me/.test((await itemOf("README.md")).tooltip), /Code owners: @builders/.test((await itemOf("total.js")).tooltip)],
			[true, "+3 −1 · yours", true, true],
		);
		await filter(fake, "Only Files I Own");
		check(
			"the funnel's Only Files I Own lists the files CODEOWNERS names you owner of, says so in the title, and is kept for the next window",
			[await rows(files), files.description.startsWith("yours"), context.globalState.get("pullRequests.onlyOwnedFiles")],
			[["[ ] docs", "  [ ] old.md (+3 −1 · yours)", "[ ] README.md (+3 −1 · yours)"], true, true],
		);
		await filter(fake, "Only Files I Own");
		await filter(fake, "By Name");
		const box = fake.inputBoxes.at(-1);
		box.setValue("cart");
		check(
			"the filter narrows the list as you type, and the title says what it matches",
			[await rows(files), files.description.startsWith('matching "cart"'), contextOf("pullRequests.filesFiltered")],
			[["[ ] src/cart", "  [x] tax.js (+3 −1)", "  [ ] total.js (+3 −1 · 1 unresolved)"], true, true],
		);
		box.setValue("*.md");
		box.accept();
		check("Enter keeps the filter", [(await rows(files)).length, box.visible], [3, false]);
		await fake.run("pullRequests.filterFilesByName");
		const again = fake.inputBoxes.at(-1);
		check("the box opens on the filter that's on", again.value, "*.md");
		again.setValue("nothing-like-it");
		check("a filter nothing matches says so in place of the rows", [await rows(files), files.message], [[], 'No file is left with the filter name "nothing-like-it" on. Filter Files turns it off.']);
		again.hide();
		check("Escape puts back the filter that was on", (await rows(files)).length, 3);
		await filter(fake, "Has Comments");
		check("with other filters on, the empty list names them all", files.message, 'No file is left with the filters name "*.md" and Has Comments on. Filter Files turns them off.');
		await fake.run("pullRequests.clearFilesFilter");
		check("Clear File Filters lists every file again", [(await rows(files)).length, contextOf("pullRequests.filesFiltered")], [6, false]);
	}
	{
		// A base with no CODEOWNERS
		const { fake, activate } = start({ gitReply: (args) => (args.includes("show") && String(args.at(-1)).endsWith("CODEOWNERS") ? ["", "no such path"] : undefined) });
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		const contextOf = (key) => (fake.executed.filter((e) => e[0] === "setContext" && e[1] === key).at(-1) || [])[2];
		const last = files.provider.getTreeItem((await files.provider.getChildren()).at(-1));
		check("with no CODEOWNERS, Only Files I Own isn't offered and rows say nothing of owners", [contextOf("pullRequests.hasCodeOwners"), /owner/i.test(last.tooltip)], [false, false]);
	}
	{
		// Moving to another pull request's branch while the first one's files
		// are still being asked for: the second one is asked for once the
		// first answer lands, so its files show instead of grey bars
		let release;
		const held = new Promise((r) => (release = r));
		const detail = (number) => detailNode(number, number === 9 ? [changed("docs/nine.md")] : FILES.map((f) => ({ ...f })));
		const { fake, activate, calls } = start({ list: [listed(7), listed(9)], detail, detailHeld: { then: (f) => held.then(f) } });
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		files.fireVisible(true);
		await settle(30);
		fake.checkout("branch-9");
		await settle(30);
		release();
		await settle(60);
		check(
			"a branch switched while the last pull request's files are asked for gets its own files asked for and shown",
			[graphqlCalls(calls, "PullRequestDetail").some((c) => c.includes("number=9")), await rows(files)],
			[true, ["[ ] docs", "  [ ] nine.md (+3 −1)"]],
		);
	}
	{
		// The Show Changes From view, between This Pull Request and Files,
		// chooses what Files shows, in place of the Files title bar's button
		const { fake, activate, calls } = start({});
		await activate();
		const files = fake.treeViews["pullRequests.files"];
		const changes = fake.treeViews["pullRequests.changesFrom"];
		files.fireVisible(true);
		await settle(30);
		const rowsNow = async () => (await changes.provider.getChildren()) || [];
		const shown = async () =>
			(await rowsNow()).map((row) => {
				const item = changes.provider.getTreeItem(row);
				const mark = item.checkboxState === undefined ? (item.iconPath && item.iconPath.id === "check" ? "(on)" : "(  )") : item.checkboxState ? "[x]" : "[ ]";
				return `${mark} ${item.label}`;
			});
		const tick = async (n, state) => {
			const row = (await rowsNow()).find((r) => r.oid === String(n).repeat(40));
			changes.fireCheckbox([[row, state ? fake.vscode.TreeItemCheckboxState.Checked : fake.vscode.TreeItemCheckboxState.Unchecked]]);
			await settle(30);
		};
		check("All commits is on, then Since you viewed each file, then both commits with their boxes", await shown(), ["(on) All commits", "(  ) Since you viewed each file", "[ ] Second step", "[ ] First step"]);
		await tick(2, true);
		check("ticking a commit shows that commit alone in Files", [files.description.startsWith("2222222"), await shown()], [true, ["(  ) All commits", "(  ) Since you viewed each file", "[x] Second step", "[ ] First step"]]);
		await tick(1, true);
		check(
			"ticking another takes in every commit between them, oldest first for git",
			[files.description.startsWith("1111111..2222222"), (await shown()).slice(2), calls.some((c) => c.includes(`--name-status -M ${"1".repeat(40)}^ ${"2".repeat(40)}`))],
			[true, ["[x] Second step", "[x] First step"], true],
		);
		await tick(2, false);
		await tick(1, false);
		check("unticking the last one goes back to all commits", [(await shown())[0], /\.\./.test(files.description || "")], ["(on) All commits", false]);
		await fake.run("pullRequests.showChangesFrom", "since");
		await settle(30);
		check("Since you viewed each file's row turns it on", [(await shown())[1], files.description.startsWith("since you viewed each file")], ["(on) Since you viewed each file", true]);
		await tick(1, true);
		await fake.run("pullRequests.showChangesFrom", "all");
		await settle(30);
		check("All commits' row unticks every commit", (await shown()).filter((r) => r.startsWith("[x]") || r.startsWith("(on)")), ["(on) All commits"]);
	}
	{
		// The head merged in main commits that GitHub hasn't compared from yet:
		// origin/main is past GitHub's base, and already has the file's change
		const base = "b".repeat(40);
		const { fake, activate } = start({ gitReply: (args) => (args.includes("merge-base") && args.includes(base) ? [`${base}\n`] : undefined) });
		await activate();
		fake.treeViews["pullRequests.files"].fireVisible(true);
		await settle(30);
		await fake.run("pullRequests.openFile", "src/cart/total.js");
		const diff = fake.executed.find((e) => e[0] === "vscode.diff");
		check(
			"a file's old side is at GitHub's base, which its counts are taken from, not where the branch left a newer origin/main",
			JSON.parse(diff[1].query).ref,
			base,
		);
	}
	fs.rmSync(storageRoot, { recursive: true, force: true });
	check.done();
})();
