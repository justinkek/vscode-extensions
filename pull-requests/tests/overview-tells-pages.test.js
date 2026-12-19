// Checks that a review comment changed in the overview is loaded again by
// Markdown Diff, for its pages, list and text diffs. Against a stand-in for
// VS Code.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { Overviews } = require("../overview");

const at = "2026-11-01T00:00:00Z";
const shown = { author: "lee", body: "Why", bodyHtml: "<p>Why</p>", at, reactions: [] };
const reply = { ...shown, id: "C2" };
const review = { ...shown, kind: "review", id: "R1", state: "COMMENTED", comments: [{ ...shown, id: "C1", path: "a.js", hunk: "@@ -1 +1 @@\n-a\n+b", conversation: { id: "T1", canReply: true, canResolve: true, line: 1, start: 1 }, replies: [reply] }] };
const said = { ...shown, kind: "comment", id: "IC1", canReact: true };
const overview = { id: "PR9", number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", head: "feature/cart", headOid: "abc1234567", author: "ana", body: "", bodyHtml: "", timeline: [said, review], comments: [said], checks: [], reviewers: [], assignees: [], labels: [], issues: [], reactions: [], mergeState: "CLEAN" };

(async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "overview-tells-pages."));
	const answers = {};
	const source = {
		repo: "owner/repo",
		overview: async () => ({ overview }),
		replyToThread: async () => answers.reply || {},
		resolveThread: async () => answers.resolve || {},
		react: async () => ({}),
	};
	const told = async (msg, branch = "feature/cart") => {
		const context = Object.assign(fakeContext({ globalStorage: root }), { extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(root) });
		await new Overviews(context, () => source, () => branch, {}).open(9, "Add cart");
		await settle();
		const panel = fake.panels.filter((p) => p.viewType === "pullRequests.overview").pop();
		fake.executed.length = 0;
		await panel.receive(msg);
		await settle();
		return fake.executed.filter((e) => e === "reviewComments.refreshComments").length;
	};
	const resolve = { type: "resolveThread", thread: "T1", on: true };
	const post = { type: "replyThread", thread: "T1", body: "Because" };
	check("a conversation resolved or answered has Markdown Diff load the comments again", [await told(resolve), await told(post)], [1, 1]);
	check("so does a reaction on a review comment or a reply, and not one on the conversation", [await told({ type: "react", id: "C1", content: "HEART", add: true }), await told({ type: "react", id: "C2", content: "HEART", add: true }), await told({ type: "react", id: "IC1", content: "HEART", add: true })], [1, 1, 0]);
	check("not on another branch's pull request, whose comments Markdown Diff's list doesn't show", await told(resolve, "main"), 0);
	answers.resolve = { error: "no" };
	check("not when GitHub refuses, but a reply it took counts though the conversation wasn't resolved", [await told(resolve), await told({ ...post, resolve: true })], [0, 1]);
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
