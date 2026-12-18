// Checks that closing the overview or Actions tab while GitHub is answering
// throws nothing, and that what follows a merge still runs: the list asked
// again. Against a stand-in for VS Code that throws on a closed page's
// webview, as VS Code does.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { Overviews } = require("../overview");
const { ActionRuns } = require("../actions");

// A promise and the function that settles it, for an answer held back
const held = () => {
	let release;
	const promise = new Promise((resolve) => (release = resolve));
	return { promise, release };
};

(async () => {
	const storage = fs.mkdtempSync(path.join(os.tmpdir(), "closed-tab-test-"));
	const context = { extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(storage), subscriptions: [] };
	{
		const answer = held();
		const actions = new ActionRuns(context, () => ({ repo: "owner/repo", actionRuns: () => answer.promise }));
		const opening = actions.open({ sha: "abc1234567", number: 9 });
		await settle();
		fake.panels.filter((p) => p.viewType === "pullRequests.actions").pop().dispose();
		answer.release({ runs: [{ id: 11, name: "CI", status: "in_progress", sha: "abc1234567" }] });
		let error;
		await opening.catch((e) => (error = e.message));
		check("the Actions tab closed while its runs load throws nothing and asks no more", [error, actions.pages.size], [undefined, 0]);
	}
	{
		const overview = { id: "PR9", number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", head: "feature/cart", headOid: "abc1234567", author: "ana", body: "", timeline: [], checks: [], reviewers: [], assignees: [], labels: [], issues: [], mergeState: "CLEAN" };
		const merging = held();
		let fetched = 0;
		let changed = 0;
		const source = { repo: "owner/repo", overview: async () => (fetched++, { overview }), merge: () => merging.promise };
		const overviews = new Overviews(context, () => source, () => "main", { changed: () => changed++ });
		await overviews.open(9, "Add cart");
		await settle();
		const panel = fake.panels.filter((p) => p.viewType === "pullRequests.overview").pop();
		fake.answers.push("Merge");
		const acting = panel.receive({ type: "merge", method: "SQUASH" });
		await settle();
		panel.dispose();
		const before = fetched;
		merging.release({});
		let error;
		await acting.catch((e) => (error = e.message));
		check("the overview closed while a merge is sent throws nothing, and the pull request and list are asked again", [error, fetched > before, changed], [undefined, true, 1]);
	}
	{
		// The people @ suggests in the overview's comment boxes: who can be
		// assigned, with their names, sent to the page once it's open
		const overview = { id: "PR8", number: 8, title: "Fix tax", url: "https://github.com/owner/repo/pull/8", state: "OPEN", head: "fix/tax", headOid: "def4567890", author: "ana", body: "", timeline: [], checks: [], reviewers: [], assignees: [], labels: [], issues: [], mergeState: "CLEAN" };
		let asked = 0;
		const source = { repo: "owner/repo", overview: async () => ({ overview }), assigneeChoices: async () => (asked++, { users: [{ login: "ana", name: "Ana Diaz" }, { login: "lee", name: "" }] }) };
		const overviews = new Overviews(context, () => source, () => "main", { changed: () => {} });
		await overviews.open(8, "Fix tax");
		await settle();
		const panel = fake.panels.filter((p) => p.viewType === "pullRequests.overview").pop();
		const sent = panel.posted.filter((m) => m.type === "people").slice(-1);
		await overviews.open(8, "Fix tax");
		await settle();
		check(
			"the overview sends its page the people @ suggests, with their names, asked once for the tab",
			[sent, asked],
			[[{ type: "people", people: [{ login: "ana", name: "Ana Diaz", avatar: "" }, { login: "lee", name: "", avatar: "" }] }], 1],
		);
	}
	fs.rmSync(storage, { recursive: true, force: true });
	check.done();
})();
