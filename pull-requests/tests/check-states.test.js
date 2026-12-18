// Checks that how a check went is marked, worded and coloured the same on the
// pull request list, the overview, the Actions page and Better Git's
// commits, from shared/check-states.js; against a stand-in for VS Code.
const fs = require("fs");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
const extension = load(path.join(__dirname, ".."), fake.vscode);
const { overviewBody, overviewPage, timelineHtml } = require("../overview");
const { actionsBody, actionsPage } = require("../actions");
const commitsPage = require("../../better-git/commits-page");
const { CHECK_STATES, CHECK_STATE_CSS } = require("../../shared/check-states");

const now = new Date().toISOString();
const marks = (html, re) => [...html.matchAll(re)].map((m) => m.slice(1));

{
	const row = (checks) => extension.blockHtml({ number: 3, title: "Fix", author: "ana", branch: "fix", url: "https://github.com/owner/repo/pull/3", updated: now, created: now, checks, state: "open" }, { now: Date.now() });
	check(
		"the pull request list marks and words its checks as every page does",
		["failing", "running", "passed"].map((s) => marks(row(s), /<span class="checks \w+" title="([^"]+)">([^<]+)<\/span>/g)[0]),
		[
			["Checks failed", "✗"],
			["Checks running", "●"],
			["Checks passed", "✓"],
		],
	);
	check("and its page has the shared colours", extension.pageHtml({ cspSource: "c", nonce: "n", style: "s", script: "j", list: "", message: "" }).includes(CHECK_STATE_CSS), true);
}
{
	const o = { number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", headOid: "abc1234567", author: "ana", body: "", timeline: [], reviewers: [], assignees: [], labels: [], issues: [], checks: ["fail", "pending", "pass", "skipped"].map((state) => ({ name: state, state, conclusion: state })) };
	check(
		"the overview's checks have the same marks, each worded when hovered",
		marks(overviewBody(o, Date.now(), "main", {}), /<li class="check (\w+)"><details[^>]*><summary><span class="mark" title="([^"]+)">([^<]+)<\/span>/g),
		[
			["fail", "Failed", "✗"],
			["pending", "Running", "●"],
			["pass", "Passed", "✓"],
			["skipped", "Skipped", "–"],
		],
	);
	const timeline = timelineHtml({ ...o, timeline: [{ kind: "commit", oid: "1", short: "1111111", headline: "One", url: "u1", at: now, authors: [{ login: "ana" }], checks: "fail" }, { kind: "commit", oid: "2", short: "2222222", headline: "Two", url: "u2", at: now, authors: [{ login: "ana" }], checks: "pending" }] }, Date.now());
	check("a commit row's checks are worded the same", marks(timeline, /<span class="dot \w+" title="([^"]+)">([^<]+)<\/span>/g), [["Checks failed", "✗"], ["Checks running", "●"]]);
	check("and the overview has the shared colours", overviewPage({ cspSource: "c", nonce: "n", style: "s", script: "j", body: "" }).includes(CHECK_STATE_CSS), true);
}
{
	const view = { runs: [{ id: 1, name: "CI", status: "completed", conclusion: "failure" }, { id: 2, name: "Lint", status: "in_progress" }, { id: 3, name: "Docs", status: "completed", conclusion: "success" }, { id: 4, name: "Deploy", status: "completed", conclusion: "skipped" }], jobs: new Map(), logs: new Map(), open: new Set() };
	check("the Actions page marks its runs the same", marks(actionsBody({ sha: "abc" }, view), /<span class="mark \w+" title="[^"]*"[^>]*>([^<]+)<\/span>/g).flat(), ["✗", "●", "✓", "–"]);
	check("and has the shared colours", actionsPage({ cspSource: "c", nonce: "n", style: "s", script: "j", body: "" }).includes(CHECK_STATE_CSS), true);
}
{
	const html = commitsPage.pageHtml({ cspSource: "c", nonce: "n", script: "s", style: "c" });
	const words = JSON.parse(html.match(/const CHECK_WORDS = (\{[^}]*\});/)[1]);
	check("Better Git's commits word their checks the same, and have the shared colours", [words, html.includes(CHECK_STATE_CSS)], [{ success: "Checks passed", failure: "Checks failed", pending: "Checks running" }, true]);
	const script = fs.readFileSync(path.join(__dirname, "..", "..", "better-git", "media", "commits.js"), "utf8");
	check("its filter and each commit's checks take those words", [/\["success", CHECK_WORDS\.success/.test(script), /box\.title = `\$\{CHECK_WORDS\[s\.state\]\}/.test(script)], [true, true]);
}
{
	const css = ["pull-requests/media/page.css", "pull-requests/media/overview.css", "pull-requests/media/actions.css", "better-git/media/commits.css"].map((f) => fs.readFileSync(path.join(__dirname, "..", "..", f), "utf8"));
	check("each page colours a check from the shared colours, none of its own", [css.every((c) => /var\(--check-pass\)/.test(c) && /var\(--check-fail\)/.test(c) && /var\(--check-pending\)/.test(c)), css.some((c) => /testing-iconPassed/.test(c))], [true, false]);
	check("one set of marks", Object.values(CHECK_STATES).map((s) => s.mark), ["✓", "✗", "●", "–"]);
}
check.done();
