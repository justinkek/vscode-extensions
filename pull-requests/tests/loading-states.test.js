// Checks the loading states: grey rows where rows will appear, and
// otherwise "Loading <thing>…"; against a stand-in for VS Code.
const fs = require("fs");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
const extension = load(path.join(__dirname, ".."), fake.vscode);
const { actionsBody } = require("../actions");

const greyRows = (html) => (html.match(/class="pr skeleton"/g) || []).length;
{
	const merged = (extra) => extension.listHtml([{ id: "merged", label: "Merged", merged: true, prs: [], count: false, ...extra }], { now: Date.now() });
	const loading = merged({ loading: "Loading merged and closed pull requests…" });
	check("Merged shows grey rows while it loads, read out as what it's loading", [greyRows(loading), /role="status" aria-label="Loading merged and closed pull requests…"/.test(loading), /Loading…</.test(loading)], [3, true, false]);
	const searching = merged({ loading: "Searching GitHub…" });
	check("and while it searches", [greyRows(searching), /aria-label="Searching GitHub…"/.test(searching)], [3, true]);
	const pr = { number: 1, title: "Old", author: "ana", branch: "old", url: "https://github.com/owner/repo/pull/1", updated: new Date().toISOString(), created: new Date().toISOString(), merged: new Date().toISOString(), state: "merged" };
	check("Load more says what it's loading while it's asked", /<span class="more-label">Loading merged and closed pull requests…<\/span>/.test(merged({ prs: [pr], more: "loading" })), true);
}
{
	const view = { runs: undefined, jobs: new Map(), logs: new Map(), open: new Set() };
	const runs = actionsBody({ sha: "abc" }, view);
	check("the Actions page shows grey rows where its runs will appear", [(runs.match(/class="skeleton-row"/g) || []).length, /aria-label="Loading the runs…"/.test(runs), /<li class="muted">Loading the runs…/.test(runs)], [3, true, false]);
	const open = actionsBody({ sha: "abc" }, { ...view, runs: [{ id: 1, name: "CI", status: "in_progress" }], open: new Set(["run:1"]) });
	check("and where an opened run's jobs will appear", [(open.match(/class="skeleton-row"/g) || []).length, /aria-label="Loading the jobs…"/.test(open)], [2, true]);
}
{
	const source = ["extension.js", "this-pull-request.js", "overview.js", "actions.js"].map((f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8")).join("\n");
	check("no loading text leaves out what's loading, or says Fetching", [/"Loading…"|>Loading…</.test(source), /Fetching the/.test(source)], [false, false]);
	const page = fs.readFileSync(path.join(__dirname, "..", "..", "markdown-diff", "extension.js"), "utf8");
	check("the rendered diff's first page says what it's loading", /">Loading the rendered diff…<\/body>/.test(page), true);
}
check.done();
