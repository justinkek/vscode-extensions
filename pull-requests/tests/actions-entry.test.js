// Checks the ways to the checks page from a pull request: Details on an
// Actions check in the overview, Show Checks on its Checks heading and in
// Files' title, and Show Checks for This Branch; against a stand-in for VS Code.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewBody, Overviews } = require("../overview");
const { ThisPullRequest } = require("../this-pull-request");

(async () => {
	{
		const overview = { number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", headOid: "abc1234567", author: "ana", body: "", timeline: [], checks: [{ name: "CI / test", state: "fail", conclusion: "Failed", url: "https://github.com/owner/repo/actions/runs/11/job/21", runId: 11 }, { name: "Vercel", state: "pass", conclusion: "Passed", url: "https://vercel.example.test" }], reviewers: [], assignees: [], labels: [], issues: [] };
		const html = overviewBody(overview, Date.now(), "feature/cart", {});
		check("an Actions check in the overview opens its run in a tab, and keeps Open on GitHub", [/data-open-run="11"/.test(html), /href="https:\/\/github.com\/owner\/repo\/actions\/runs\/11\/job\/21">Open on GitHub/.test(html)], [true, true]);
		check("a check that isn't GitHub Actions has no Details button", (html.match(/data-open-run/g) || []).length, 1);
		check("the Checks heading opens every run of the last commit", /data-all-runs/.test(html), true);
		check("the overview uses GitHub's words: Details on a check, Show Checks on the heading", [/data-open-run="11"[^>]*>Details<\/button>/.test(html), /data-all-runs[^>]*>Show Checks<\/button>/.test(html), /Open run|All runs/.test(html)], [true, true, false]);

		const storage = fs.mkdtempSync(path.join(os.tmpdir(), "actions-entry-test-"));
		const opened = [];
		fake.commandResults["pullRequests.showActions"] = (arg) => opened.push(arg);
		const overviews = new Overviews({ extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(storage), subscriptions: [] }, () => ({ repo: "owner/repo", overview: async () => ({ overview }) }));
		await overviews.open(9, "Add cart");
		await settle();
		const ov = fake.panels.filter((p) => p.viewType === "pullRequests.overview").pop();
		ov.receive({ type: "openRun", runId: "11", name: "CI / test" });
		ov.receive({ type: "allRuns" });
		await settle();
		check("Details opens its run on the Actions page at the check's job, and Show Checks opens every run of the last commit", opened, [
			{ sha: "abc1234567", number: 9, title: "Add cart", runId: 11, job: "CI / test" },
			{ sha: "abc1234567", number: 9, title: "Add cart" },
		]);
		fs.rmSync(storage, { recursive: true, force: true });
	}
	{
		const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
		const filesMenu = pkg.contributes.menus["view/title"].filter((m) => /view == pullRequests\.files(?![\w.])/.test(m.when));
		const files = filesMenu.filter((m) => m.group.startsWith("navigation")).sort((a, b) => Number(a.group.split("@")[1]) - Number(b.group.split("@")[1])).map((m) => m.command);
		const groupOf = (c) => filesMenu.find((m) => m.command === c).group;
		check("Show Commits and Show Checks are in Files' ... menu, in that order, and Refresh is still the bar's last button", [files.includes("pullRequests.showCommits"), files.includes("pullRequests.showChecks"), groupOf("pullRequests.showCommits"), groupOf("pullRequests.showChecks"), files[files.length - 1]], [false, false, "1_show@1", "1_show@2", "pullRequests.refreshThisPullRequest"]);
		const palette = pkg.contributes.menus.commandPalette;
		check("Show Checks for This Branch is in the Command Palette, and the page's own command isn't", [palette.some((m) => m.command === "pullRequests.showBranchActions"), palette.find((m) => m.command === "pullRequests.showActions").when], [false, "false"]);
		const title = (c) => pkg.contributes.commands.find((x) => x.command === c).title;
		check("the commands are named in GitHub's words", [title("pullRequests.showChecks"), title("pullRequests.showBranchActions")], ["Show Checks", "Show Checks for This Branch"]);
		check("no command or page says Actions runs", /Show Actions|Actions runs to show|`Actions: |>Actions of /.test(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8") + fs.readFileSync(path.join(__dirname, "..", "actions.js"), "utf8") + fs.readFileSync(path.join(__dirname, "..", "extension.js"), "utf8")), false);
		check("no Cmd+number key opens the Actions page", (pkg.contributes.keybindings || []).filter((k) => /Actions|Checks/.test(k.command)), []);
	}
	{
		const shown = [];
		fake.commandResults["pullRequests.showActions"] = (arg) => shown.push(arg);
		await ThisPullRequest.prototype.showChecks.call({ pr: { title: "Add cart" }, detail: { number: 9, headOid: "abc1234567" } });
		check("Show Checks opens the Actions page of the pull request's last commit", shown, [{ sha: "abc1234567", number: 9, title: "Add cart" }]);
	}
	check.done();
})();
