// Checks that every Refresh button of the extension asks for every view at
// once, and that clicks during a round join it rather than asking again,
// against a stand-in for VS Code, git and gh.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pull-requests-refresh-all."));
const storage = path.join(storageRoot, "justinkek.pull-requests");
fs.mkdirSync(storage);
fs.watch = () => ({ close() {} });
global.fetch = async () => ({ ok: false, status: 404 });

const listed = {
	number: 7,
	title: "Checkout total",
	url: "https://github.com/owner/repo/pull/7",
	headRefName: "feature/cart",
	author: { login: "me" },
	isDraft: false,
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
	reviewDecision: "",
	reviewRequests: { nodes: [] },
	latestReviews: { nodes: [] },
	commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
	files: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] },
};

(async () => {
	const fake = fakeVscode({ folders: ["/repo"] });
	const { vscode } = fake;
	vscode.RelativePattern = class {};
	vscode.workspace.createFileSystemWatcher = () => ({ onDidChange: () => ({ dispose() {} }), onDidCreate: () => ({ dispose() {} }), dispose() {} });
	const page = () => ({
		visible: true,
		onDidChangeVisibility: () => ({ dispose() {} }),
		webview: { html: "", options: {}, cspSource: "vscode-resource:", posted: [], postMessage: async () => true, onDidReceiveMessage: () => ({ dispose() {} }), asWebviewUri: (uri) => vscode.Uri.parse(`webview:${uri.path}`) },
	});
	const providers = {};
	vscode.window.registerWebviewViewProvider = (id, provider) => ((providers[id] = provider), { dispose() {} });
	let listAsked = 0;
	let held = [];
	const child_process = {
		execFile(command, args, options, done) {
			const reply = (out) => setImmediate(() => done(null, out, ""));
			if (command === "git" && args.includes("get-url")) return reply("git@github.com:owner/repo.git\n");
			if (command === "git" && args.includes("--abbrev-ref")) return reply("feature/cart\n");
			if (command === "git" && args.includes("--absolute-git-dir")) return reply("/repo/.git\n");
			if (command === "gh" && args[1] === "user") return reply("me\n");
			const query = args.find((a) => a.startsWith("query=")) || "";
			if (command === "gh" && query.includes("pullRequests(states: OPEN")) {
				listAsked++;
				const answer = () => reply(JSON.stringify({ data: { repository: { pullRequests: { nodes: [listed] } } } }));
				if (held) return held.push(answer);
				return answer();
			}
			reply(JSON.stringify({ data: {} }));
		},
	};
	const context = fakeContext({ globalStorage: storage });
	context.extensionUri = vscode.Uri.file("/ext");
	const extension = load(path.join(__dirname, ".."), vscode, { child_process });
	const activating = extension.activate(context);
	await settle(10);
	held.forEach((answer) => answer());
	held = undefined;
	await activating;
	providers["pullRequests.list"].resolveWebviewView(page());
	providers["pullRequests.block"].resolveWebviewView(page());
	await settle(30);

	for (const command of ["pullRequests.refresh", "pullRequests.refreshThisPullRequest", "pullRequests.refreshOverview", "pullRequests.refreshChecks"]) {
		const before = listAsked;
		await fake.run(command);
		await settle(10);
		check(`${command} asks for the pull request list`, listAsked > before, true);
	}

	held = [];
	const before = listAsked;
	const first = fake.run("pullRequests.refresh");
	const second = fake.run("pullRequests.refreshOverview");
	const third = fake.run("pullRequests.refreshChecks");
	await settle(10);
	const asked = listAsked - before;
	held.forEach((answer) => answer());
	held = undefined;
	await Promise.all([first, second, third]);
	check("Refresh clicked in three views while a round runs asks GitHub once", asked, 1);

	{
		// Every open overview is asked again, the ones behind too
		const { Overviews } = require("../overview");
		const overviewAsked = [];
		const source = {
			repo: "owner/repo",
			overview: async (number) => (overviewAsked.push(number), { overview: { id: `PR${number}`, number, title: "T", url: "", state: "OPEN", timeline: [], checks: [], reviewers: [], assignees: [], labels: [], issues: [] } }),
		};
		const overviews = new Overviews(context, () => source, () => "main", {});
		await overviews.open(7, "Seven");
		await overviews.open(8, "Eight");
		[...overviews.panels.values()][0].panel.active = false;
		overviewAsked.length = 0;
		await overviews.refreshAll();
		check("a shared Refresh asks again for every open overview, in front or not", overviewAsked.sort(), [7, 8]);
	}

	fs.rmSync(storageRoot, { recursive: true, force: true });
	check.done();
})();
