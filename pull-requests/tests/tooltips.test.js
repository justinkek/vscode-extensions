// Checks that every button the overview draws says what it does on hover,
// in every state a pull request can be in, and that the page draws those
// titles itself, against a stand-in for VS Code.
const fs = require("fs");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
fs.watch = () => ({ close() {} });
load(path.join(__dirname, ".."), fakeVscode());
const { overviewBody } = require("../overview");

const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000).toISOString();
const comment = (id, author, more = {}) => ({ kind: "comment", id, author, body: "Fine", bodyHtml: "<p>Fine</p>", at: iso(2), reactions: [{ content: "THUMBS_UP", count: 1, mine: true }], canReact: true, ...more });

// An open pull request with every control the overview offers: reviewers to
// ask again and dismiss, a failed check, comments you can change or hide,
// and new changes since you looked
const base = {
	id: "PR7",
	number: 7,
	title: "Checkout total",
	url: "https://github.com/owner/repo/pull/7",
	state: "OPEN",
	conflict: false,
	created: iso(48),
	checksState: "FAILURE",
	reviewDecision: "APPROVED",
	mergeState: "BLOCKED",
	methods: ["SQUASH", "MERGE"],
	headRefId: "REF7",
	author: "ana",
	base: "main",
	head: "feature/cart",
	body: "Totals the cart",
	bodyHtml: "<p>Totals the cart</p>",
	canEdit: true,
	canReact: true,
	canDismiss: true,
	canAdmin: true,
	canUpdateBranch: true,
	canAutoMerge: true,
	reactions: [{ content: "HEART", count: 1 }],
	labels: [],
	assignees: [{ login: "ana" }],
	reviewers: [
		{ login: "sam", state: "APPROVED", reviewId: "RV1" },
		{ login: "lee", state: "CHANGES_REQUESTED", reviewId: "RV2" },
		{ login: "kim", state: "COMMENTED" },
	],
	checks: [{ name: "tests", state: "fail", url: "https://github.com/owner/repo/actions/runs/42/job/1", conclusion: "Failed", title: "", summary: "", runId: 42 }],
	timeline: [
		comment("IC1", "me", { canEdit: true, canDelete: true, canMinimize: true }),
		comment("IC2", "sam", { canMinimize: true, minimized: true }),
		{ kind: "marker", since: "abc1234" },
	],
	comments: [],
};

// Each button drawn without a title, by the text it shows
const untitled = (html) => [...html.matchAll(/<button\b[^>]*>([^<]*)/g)].filter((m) => !/\stitle="[^"]+"/.test(m[0])).map((m) => m[1] || m[0]);
const states = {
	open: base,
	"open and mergeable": { ...base, mergeState: "CLEAN", checksState: "SUCCESS", checks: [] },
	"open with auto-merge on": { ...base, autoMerge: { method: "SQUASH" }, canStopAutoMerge: true },
	"open with conflicts": { ...base, conflict: true },
	draft: { ...base, state: "DRAFT" },
	merged: { ...base, state: "MERGED" },
	closed: { ...base, state: "CLOSED" },
};
for (const [name, o] of Object.entries(states)) {
	const html = overviewBody(o, Date.now(), "feature/cart", { login: "me", pending: 1 });
	check(`every button on a pull request that is ${name} has a title`, untitled(html), []);
}
check("so does every button on a pull request you wrote", untitled(overviewBody({ ...base, author: "me" }, Date.now(), "feature/cart", { login: "me" })), []);

// The buttons the page script makes after it's drawn
const script = fs.readFileSync(path.join(__dirname, "..", "media", "overview.js"), "utf8");
check("every button the page script writes out has a title", untitled(script.replace(/\\"/g, '"')), []);
check("Show more and Show less say what they do", /button\.dataset\.tip = /.test(script), true);

// Each page draws a title itself: VS Code's page frame shows none
const { TIP_CSS, TIP_SCRIPT } = require("../../shared/tooltip");
check(
	"the page moves a title it's hovered onto into its own tooltip",
	[/document\.addEventListener\("mouseover"/.test(TIP_SCRIPT), /el\.dataset\.tip = el\.title/.test(TIP_SCRIPT), /el\.removeAttribute\("title"\)/.test(TIP_SCRIPT), /tip\.id = "tip"/.test(TIP_SCRIPT)],
	[true, true, true, true],
);
check(
	"the tooltip sits above the page, never takes the pointer and keeps a block's lines apart",
	[/#tip \{[^}]*position: fixed/.test(TIP_CSS), /#tip \{[^}]*pointer-events: none/.test(TIP_CSS), /#tip \{[^}]*white-space: pre-line/.test(TIP_CSS)],
	[true, true, true],
);
const draws = (html) => [html.includes(TIP_SCRIPT), html.includes(TIP_CSS)];
const page = { cspSource: "vscode-resource:", nonce: "n", style: "page.css", script: "page.js" };
check("the overview draws its titles", draws(require("../overview").overviewPage({ ...page, body: "" })), [true, true]);
check("the Actions page draws its titles", draws(require("../actions").actionsPage({ ...page, body: "" })), [true, true]);
const { pageHtml, blockHtml } = require("../extension");
check("the pull request list and This Pull Request draw their titles", draws(pageHtml({ ...page, list: "", message: "" })), [true, true]);

// This Pull Request's block: Open Overview, Open on GitHub, its state and its
// checks' mark each say what they are
const pr = { number: 77, title: "Sort the shapes by size", branch: "feat/shape-sort", author: "ana", created: iso(30), updated: iso(11), checks: "running", files: 15, viewed: 15, reviewers: [] };
const block = blockHtml(pr, { branch: "feat/shape-sort", login: "me", now: Date.now(), codicons: true, worktree: false, overview: true });
const titleOf = (name) => (block.match(new RegExp(`<(?:span|button) (?:class="${name}[^"]*"|data-action="${name}")[^>]*title="([^"]*)"`)) || [])[1];
check("This Pull Request's buttons, state and checks mark are named", ["openOverview", "openOnGitHub", "state", "checks"].map(titleOf), ["Open Overview", "Open on GitHub", "Open", "Checks running"]);

check.done();
