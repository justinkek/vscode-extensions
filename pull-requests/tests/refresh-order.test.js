// Checks that an overview's older answer from GitHub arriving after a newer one
// isn't drawn over it, nor saved. Against a stand-in for VS Code.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { Overviews } = require("../overview");

(async () => {
	const storage = fs.mkdtempSync(path.join(os.tmpdir(), "refresh-order-test-"));
	const context = { extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(storage), subscriptions: [] };
	const overview = (title) => ({ id: "PR9", number: 9, title, url: "https://github.com/owner/repo/pull/9", state: "OPEN", head: "feature/cart", headOid: "abc1234567", author: "ana", body: "", timeline: [], checks: [], reviewers: [], assignees: [], labels: [], issues: [], mergeState: "CLEAN" });
	const asked = [];
	const source = { repo: "owner/repo", overview: () => new Promise((resolve) => asked.push(resolve)) };
	const overviews = new Overviews(context, () => source, () => "main", {});
	const opening = overviews.open(9, "Add cart");
	await settle();
	asked[0]({ overview: overview("First") });
	await opening;
	const page = [...overviews.panels.values()][0];
	const shown = () => [page.overview.title, overviews.saved("owner/repo", 9).title];
	const older = page.refresh();
	const newer = page.refresh();
	await settle();
	asked[2]({ overview: overview("New") });
	await newer;
	asked[1]({ overview: overview("Old") });
	await older;
	check("an older answer arriving after a newer one isn't drawn or saved", shown(), ["New", "New"]);
	const first = page.refresh();
	const failing = page.refresh();
	await settle();
	asked[4]({ error: "no network" });
	await failing;
	asked[3]({ overview: overview("Later") });
	await first;
	check("an answer is drawn when the refresh after it failed", shown(), ["Later", "Later"]);
	fs.rmSync(storage, { recursive: true, force: true });
	check.done();
})();
