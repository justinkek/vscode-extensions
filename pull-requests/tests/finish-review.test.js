// Checks finishing a review the same way everywhere: one name, Finish
// Review…; Comment, Approve, Request changes in that order; and Discard
// review in the overview too; against a stand-in for VS Code.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { actionsHtml, Overviews } = require("../overview");
const { statusText } = require("../pending-review");

(async () => {
	{
		const own = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).contributes.commands;
		const diff = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "review-comments", "package.json"), "utf8")).contributes.commands;
		const title = (list, id) => (list.find((c) => c.command === id) || {}).title;
		check("Finish Review… is the one name in the Command Palette, a code file's thread and the status bar", [title(own, "pullRequests.finishReview"), title(diff, "reviewComments.text.submitReview"), /Finish Review$/.test(statusText(2))], ["Finish Review…", "Finish Review…", true]);
		const source = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "review", "thread-html.js"), "utf8") + fs.readFileSync(path.join(__dirname, "..", "..", "shared", "review", "finish-review.js"), "utf8");
		check("a rendered page's thread and the review picker say Finish Review too", [/"Finish Review…"/.test(source), /title: `Finish Review\$\{/.test(source), /Submit Review|Finish your review/.test(source)], [true, true, false]);
	}
	{
		const o = { number: 9, title: "Add cart", state: "OPEN", author: "ana", head: "feature/cart", checks: [], methods: ["MERGE"] };
		const order = (html) => [...html.matchAll(/data-review="(\w+)"/g)].map((m) => m[1]);
		check("the overview sends a review as Comment, Approve, Request changes, with Discard review while it has pending comments", order(actionsHtml(o, { here: true, login: "ben", pending: 2 })), ["DISCARD", "COMMENT", "APPROVE", "REQUEST_CHANGES"]);
		check("with nothing pending, or not on this window's branch, there's nothing to discard", [order(actionsHtml(o, { here: true, login: "ben", pending: 0 })), order(actionsHtml(o, { here: false, login: "ben", pending: 2 }))], [["COMMENT", "APPROVE", "REQUEST_CHANGES"], ["COMMENT", "APPROVE", "REQUEST_CHANGES"]]);
		check("on your own pull request only Comment and Discard review", order(actionsHtml(o, { here: true, login: "ana", pending: 1 })), ["DISCARD", "COMMENT"]);
	}
	{
		const storage = fs.mkdtempSync(path.join(os.tmpdir(), "finish-review-test-"));
		const overview = { number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", head: "feature/cart", headOid: "abc1234567", author: "ana", body: "", timeline: [], checks: [], reviewers: [], assignees: [], labels: [], issues: [] };
		const discarded = [];
		fake.commandResults["reviewComments.reviewState"] = () => ({ number: 9, pending: 2 });
		fake.commandResults["reviewComments.finishReview"] = (arg) => (discarded.push(arg), { discard: true });
		const overviews = new Overviews({ extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(storage), subscriptions: [] }, () => ({ repo: "owner/repo", overview: async () => ({ overview }) }), () => "feature/cart", { dir: () => "/repo", login: () => "ben" });
		await overviews.open(9, "Add cart");
		await settle();
		const panel = fake.panels.filter((p) => p.viewType === "pullRequests.overview").pop();
		panel.receive({ type: "discardReview" });
		await settle();
		const acted = panel.posted.filter((m) => m.type === "acted").pop();
		check("Discard review in the overview asks Markdown Diff to discard, which confirms first, and keeps the overall comment typed", [discarded, acted && acted.error, acted && acted.box, acted && acted.keep], [[{ folder: "/repo", discard: true }], undefined, "review", true]);
		fs.rmSync(storage, { recursive: true, force: true });
	}
	check.done();
})();
