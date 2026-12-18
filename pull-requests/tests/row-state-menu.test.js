// Checks the pull request rows' right-click menu: its groups, and Mark as
// Ready for Review, Convert to Draft, Merge Pull Request…, Close and Reopen
// acting as the overview's merge box does, against a stand-in for VS Code
// and GitHub.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pull-requests-row-menu."));
const storage = path.join(storageRoot, "justinkek.pull-requests");
fs.mkdirSync(storage);
fs.watch = () => ({ close() {} });

const manifest = require("../package.json");
const menu = manifest.contributes.menus["webview/context"];
const ROWS = "webviewId =~ /^pullRequests\\.(list|overlay|block)$/";
const rowEntries = menu.filter((m) => /list\|overlay|'pullRequests\.block'/.test(m.when));
const groupOf = (command, when) => (rowEntries.find((m) => m.command === command && (!when || m.when.includes(when))) || {}).group;

check(
	"a row's menu is grouped Open, GitHub, Copy, then its state, with Refresh last",
	[
		groupOf("pullRequests.openOverview", "list|overlay)"),
		groupOf("pullRequests.openOnGitHub"),
		groupOf("pullRequests.copyLink"),
		groupOf("pullRequests.copyTitle"),
		groupOf("pullRequests.markReady"),
		groupOf("pullRequests.convertToDraft"),
		groupOf("pullRequests.mergePullRequest"),
		groupOf("pullRequests.closePullRequest"),
		groupOf("pullRequests.reopenPullRequest"),
		groupOf("pullRequests.refreshThisPullRequest"),
	],
	["1_open@2", "2_github@0", "3_copy@0", "3_copy@1", "4_state@0", "4_state@0", "4_state@1", "4_state@2", "4_state@3", "5_refresh@0"],
);
check(
	"a draft offers Mark as Ready for Review; a ready one Convert to Draft and Merge; an open one Close; a closed one Reopen",
	["pullRequests.markReady", "pullRequests.convertToDraft", "pullRequests.mergePullRequest", "pullRequests.closePullRequest", "pullRequests.reopenPullRequest"].map((c) => rowEntries.find((m) => m.command === c && m.when.startsWith(ROWS)).when),
	[
		`${ROWS} && webviewSection == 'pullRequest' && draft`,
		`${ROWS} && webviewSection == 'pullRequest' && !draft`,
		`${ROWS} && webviewSection == 'pullRequest' && !draft`,
		`${ROWS} && webviewSection == 'pullRequest'`,
		`${ROWS} && webviewSection == 'closedPullRequest'`,
	],
);
const titles = Object.fromEntries(manifest.contributes.commands.map((c) => [c.command, c.title]));
check(
	"their names, and none of them in the Command Palette",
	[
		["pullRequests.markReady", "pullRequests.convertToDraft", "pullRequests.mergePullRequest", "pullRequests.closePullRequest", "pullRequests.reopenPullRequest"].map((c) => titles[c]),
		["pullRequests.convertToDraft", "pullRequests.mergePullRequest", "pullRequests.closePullRequest", "pullRequests.reopenPullRequest"].every((c) => manifest.contributes.menus.commandPalette.some((m) => m.command === c && m.when === "false")),
	],
	[["Mark as Ready for Review", "Convert to Draft", "Merge Pull Request…", "Close Pull Request", "Reopen Pull Request"], true],
);

const base = { id: "PR7", number: 7, title: "Checkout total", state: "OPEN", conflict: false, checksState: "SUCCESS", reviewDecision: "", mergeState: "CLEAN", methods: ["SQUASH", "MERGE"], headRefId: "REF7", base: "main", head: "feature/cart" };

(async () => {
	const fake = fakeVscode({ folders: ["/repo"] });
	const { vscode } = fake;
	const context = fakeContext({ globalStorage: storage });
	context.extensionUri = vscode.Uri.file("/ext");
	load(path.join(__dirname, ".."), vscode, {});
	const { Overviews } = require("../overview");
	let overview = { ...base };
	const done = [];
	let asked = 0;
	const source = {
		repo: "owner/repo",
		overview: async (number) => (asked++, { overview: { ...overview, number } }),
		markReady: async (id) => (done.push(["ready", id]), {}),
		convertToDraft: async (id) => (done.push(["draft", id]), {}),
		merge: async (id, method) => (done.push(["merge", id, method]), {}),
		deleteBranch: async (id) => (done.push(["deleteBranch", id]), {}),
		close: async (id) => (done.push(["close", id]), {}),
		reopen: async (id) => (done.push(["reopen", id]), {}),
	};
	let changed = 0;
	const overviews = new Overviews(context, () => source, () => "other", { login: () => "me", changed: () => changed++ });

	overview = { ...base, state: "DRAFT" };
	await overviews.fromMenu(7, "ready");
	check(
		"Mark as Ready for Review from a row asks GitHub for the pull request once, marks it ready, says so while working and after, and the list is drawn again",
		[asked, done, fake.progress.at(-1).title, fake.status.at(-1), changed],
		[1, [["ready", "PR7"]], "Marking ready #7", "#7 is ready for review", 1],
	);
	done.length = 0;

	overview = { ...base };
	await overviews.fromMenu(7, "close");
	check("Close Pull Request closes it without asking first", [done, fake.messages.filter((m) => m.level === "warning").length, fake.status.at(-1)], [[["close", "PR7"]], 0, "#7 is closed"]);
	done.length = 0;

	fake.answers.push((items) => items.find((i) => i.method === "MERGE"));
	fake.answers.push("Merge");
	await overviews.fromMenu(7, "merge");
	const pick = fake.messages.filter((m) => m.level === "quickPick").at(-1);
	check(
		"Merge Pull Request… picks the method from those the repository allows, in the merge box's order, then asks as the merge box does, merges and deletes the branch as its box is ticked",
		[pick.items.map((i) => i.label), pick.options.title, fake.messages.at(-1).text, done],
		[["Squash and merge", "Create a merge commit"], "Merge #7 into main", "Merge #7 into main?", [["merge", "PR7", "MERGE"], ["deleteBranch", "REF7"]]],
	);
	done.length = 0;

	fake.answers.push(undefined);
	await overviews.fromMenu(7, "merge");
	check("Escape on the method merges nothing", done, []);

	overview = { ...base, checksState: "FAILURE" };
	fake.answers.push(undefined);
	await overviews.fromMenu(7, "merge");
	check("a merge its box would block says why, and asks nothing", [fake.messages.at(-1).level, fake.messages.at(-1).text, done], ["error", "#7 can't merge yet: Merging waits for its checks to pass", []]);

	overview = { ...base };
	const askedBefore = fake.messages.length;
	await overviews.fromMenu(7, "convertToDraft");
	check("Convert to Draft asks nothing and makes it a draft", [fake.messages.length - askedBefore, done], [0, [["draft", "PR7"]]]);
	done.length = 0;

	overview = { ...base, state: "CLOSED" };
	await overviews.fromMenu(7, "reopen");
	check("Reopen Pull Request opens a closed one again", [done, fake.status.at(-1)], [[["reopen", "PR7"]], "#7 is open again"]);
	done.length = 0;

	source.close = async () => ({ error: "not allowed" });
	overview = { ...base };
	const before = changed;
	fake.answers.push(undefined);
	await overviews.fromMenu(7, "close");
	check("GitHub's refusal is shown, and the list isn't drawn again", [fake.messages.at(-1).level, fake.messages.at(-1).text, changed], ["error", "#7: GitHub didn't close it: not allowed", before]);

	await settle();
	check.done();
})().catch((err) => {
	console.error(err);
	process.exit(1);
});
