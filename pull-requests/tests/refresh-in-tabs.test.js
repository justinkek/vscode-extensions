// Checks Refresh in the overview's and the Actions page's title: last of
// their title buttons, as in every view, and it asks GitHub again for the
// page in front; against a stand-in for VS Code.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { Overviews } = require("../overview");
const { ActionRuns } = require("../actions");

(async () => {
	const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
	const titleOf = (panelId) =>
		pkg.contributes.menus["editor/title"]
			.filter((m) => m.when.includes(`activeWebviewPanelId == '${panelId}'`) && m.group.startsWith("navigation"))
			.sort((a, b) => Number(a.group.split("@")[1]) - Number(b.group.split("@")[1]))
			.map((m) => m.command);
	check("Refresh is the last button in the overview's title and the Actions page's", [titleOf("pullRequests.overview").at(-1), titleOf("pullRequests.actions").at(-1)], ["pullRequests.refreshOverview", "pullRequests.refreshChecks"]);
	const command = (id) => pkg.contributes.commands.find((c) => c.command === id) || {};
	check("both are called Refresh with the refresh icon, as the views' are", [command("pullRequests.refreshOverview").title, command("pullRequests.refreshOverview").icon, command("pullRequests.refreshChecks").title, command("pullRequests.refreshChecks").icon], ["Refresh", "$(refresh)", "Refresh", "$(refresh)"]);
	const extension = fs.readFileSync(path.join(__dirname, "..", "extension.js"), "utf8");
	check("the extension registers both", [/registerCommand\("pullRequests\.refreshOverview"/.test(extension), /registerCommand\("pullRequests\.refreshChecks"/.test(extension)], [true, true]);

	{
		const storage = fs.mkdtempSync(path.join(os.tmpdir(), "refresh-in-tabs-test-"));
		const asked = [];
		const overview = (number) => ({ number, title: `PR ${number}`, url: `https://github.com/owner/repo/pull/${number}`, state: "OPEN", headOid: "abc1234567", author: "ana", body: "", timeline: [], checks: [], reviewers: [], assignees: [], labels: [], issues: [] });
		const source = { repo: "owner/repo", overview: async (number) => (asked.push(number), { overview: overview(number) }), pendingReview: async () => ({}) };
		const overviews = new Overviews({ extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(storage), subscriptions: [] }, () => source);
		await overviews.open(9, "PR 9");
		await overviews.open(10, "PR 10");
		await settle();
		const [nine, ten] = fake.panels.filter((p) => p.viewType === "pullRequests.overview");
		nine.active = false;
		ten.active = true;
		asked.length = 0;
		await overviews.refreshActive();
		check("Refresh in the overview asks GitHub again for the one in front only", asked, [10]);
		asked.length = 0;
		ten.setActive(false);
		ten.setActive(true);
		await settle();
		check("coming back to the overview's tab within 5 seconds of its last ask doesn't ask GitHub again", asked, []);
		fs.rmSync(storage, { recursive: true, force: true });
	}
	{
		let runsAsked = 0;
		const source = { repo: "owner/repo", actionRuns: async () => (runsAsked++, { runs: [] }) };
		const actions = new ActionRuns({ extensionUri: fake.vscode.Uri.file("/ext"), subscriptions: [] }, () => source);
		await actions.open({ sha: "abc1234567", number: 9, title: "PR 9" });
		const before = runsAsked;
		await actions.refreshActive();
		check("Refresh on the Actions page asks GitHub again for its runs", runsAsked - before, 1);
	}
	check.done();
})();
