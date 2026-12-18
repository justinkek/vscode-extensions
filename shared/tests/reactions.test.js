// A reaction's hover names who gave it, as GitHub's does, on the rendered
// page and the overview; each emoji in a reaction picker says which it is;
// and both pages draw those hovers themselves, since VS Code's page frame
// draws none
const fs = require("fs");
const path = require("path");
const { fakeVscode, load } = require("../../test-support/fake-vscode");
fs.watch = () => ({ close() {} });
load(path.join(__dirname, "../../pull-requests"), fakeVscode());
const { reactedText, reactionsFrom } = require("../reactions");
const { QUERIES: PR_QUERIES } = require("../../pull-requests/source-github");
const { QUERIES: REVIEW_QUERIES } = require("../review/review");
const { threadHtml } = require("../review/thread-html");
const { pageHtml } = require("../../markdown-diff/page");
const { commentHtml } = require("../../pull-requests/overview");

let failed = 0;
const check = (name, actual, expected) => {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (!ok) failed++;
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `\n  expected ${JSON.stringify(expected)}\n  got      ${JSON.stringify(actual)}`}`);
};

const up = (who, count = who.length) => ({ content: "THUMBS_UP", count, who });
check("one reactor is named", reactedText(up(["alice"])), "alice reacted with thumbs up emoji");
check("two reactors are joined with and", reactedText(up(["alice", "bob"])), "alice and bob reacted with thumbs up emoji");
check("three reactors take commas and a last and", reactedText(up(["alice", "bob", "carol"])), "alice, bob and carol reacted with thumbs up emoji");
check("reactors past the names GitHub gave are counted", reactedText(up(["alice", "bob"], 5)), "alice, bob and 3 others reacted with thumbs up emoji");
check("one past them is one other", reactedText(up(["alice"], 2)), "alice and 1 other reacted with thumbs up emoji");
check("no names gives how many", reactedText({ content: "HEART", count: 2 }), "2 people reacted with heart emoji");

check(
	"GitHub's reaction groups keep their reactors' logins",
	reactionsFrom([
		{ content: "THUMBS_UP", viewerHasReacted: true, reactors: { totalCount: 2, nodes: [{ login: "alice" }, { login: "me" }] } },
		{ content: "EYES", viewerHasReacted: false, reactors: { totalCount: 0, nodes: [] } },
	]),
	[{ content: "THUMBS_UP", count: 2, who: ["alice", "me"], mine: true }],
);

const asksLogins = (query) => /reactors\(first: \d+\) \{ totalCount nodes \{ \.\.\. on Actor \{ login \} \} \}/.test(query);
check("the overview's query asks reactors' logins", asksLogins(PR_QUERIES.OVERVIEW), true);
check("the review's reactors' logins are asked, by the query for the comments with reactions", asksLogins(REVIEW_QUERIES.REACTOR_NAMES), true);

const reaction = { content: "THUMBS_UP", count: 3, who: ["alice", "me"], mine: true };
const thread = threadHtml({ id: "t1", comments: [{ id: "c1", author: "alice", body: "hi", reactions: [reaction] }] }, ["<p>hi</p>"], Date.now(), { login: "me" });
check("a rendered-page reaction's hover names who gave it", thread.includes('title="alice, me and 1 other reacted with thumbs up emoji"'), true);
check("each emoji in the rendered page's picker says which it is", thread.includes('data-content="ROCKET" title="React with rocket" aria-label="rocket"'), true);

const comment = commentHtml({ id: "c1", author: "alice", at: new Date().toISOString(), bodyHtml: "<p>hi</p>", reactions: [reaction], canReact: true }, Date.now());
check("an overview reaction's hover names who gave it, then what a click does", comment.includes('title="alice, me and 1 other reacted with thumbs up emoji\nClick to take your reaction off"'), true);
const readOnly = commentHtml({ id: "c1", author: "alice", at: new Date().toISOString(), bodyHtml: "<p>hi</p>", reactions: [reaction], canReact: false }, Date.now());
check("an overview reaction you can't change still names who gave it", readOnly.includes('<span class="reaction" title="alice, me and 1 other reacted with thumbs up emoji">'), true);

const page = pageHtml({ css: () => "", title: "a.md", rows: [], layout: "inline" });
check("the rendered page draws its own hovers", [page.includes('tip.id = "tip"'), page.includes("#tip {")], [true, true]);

process.exit(failed ? 1 : 0);
