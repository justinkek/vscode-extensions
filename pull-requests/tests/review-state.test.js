// Checks that a pull request list row says approved or changes requested from
// each reviewer's latest review when GitHub gives no review decision, and
// colours those words; against a stand-in for VS Code.
const fs = require("fs");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
const extension = load(path.join(__dirname, ".."), fake.vscode);
const { summary } = require("../source-github");

const now = new Date().toISOString();
const reviewed = (decision, ...states) => summary({ number: 3, title: "Fix", author: { login: "ana" }, reviewDecision: decision, latestReviews: { nodes: states.map((state, i) => ({ author: { login: `r${i}` }, state })) } }).review;

check(
	"with no review decision, the latest reviews decide: changes requested before approved, and a comment alone says nothing",
	[reviewed("", "APPROVED"), reviewed("", "APPROVED", "CHANGES_REQUESTED"), reviewed("", "COMMENTED"), reviewed("", "DISMISSED"), reviewed(null)],
	["APPROVED", "CHANGES_REQUESTED", "", "", ""],
);
check("GitHub's review decision wins when it gives one", [reviewed("REVIEW_REQUIRED", "APPROVED"), reviewed("APPROVED", "CHANGES_REQUESTED")], ["REVIEW_REQUIRED", "APPROVED"]);

const row = (review) => extension.blockHtml({ number: 3, title: "Fix", author: "ana", branch: "fix", url: "https://github.com/owner/repo/pull/3", updated: now, created: now, review }, { now: Date.now() });
const words = (html) => (html.match(/<span class="review (\w+)">([^<]+)<\/span>/) || []).slice(1);
check(
	"the row's review words carry their state's class",
	["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED", ""].map((r) => words(row(r))),
	[["approved", "approved"], ["changes", "changes requested"], ["awaiting", "awaiting review"], []],
);
check("and still read after the author", row("APPROVED").replace(/<[^>]+>/g, "").includes("ana · approved"), true);
const css = fs.readFileSync(path.join(__dirname, "..", "media", "page.css"), "utf8");
check("approved is coloured as a passed check, changes requested as a failed one", [/\.review\.approved\s*\{\s*color: var\(--check-pass\)/.test(css), /\.review\.changes\s*\{\s*color: var\(--check-fail\)/.test(css)], [true, true]);
check.done();
