// Checks that the overview folds a resolved or outdated review conversation
// to one line, as GitHub's page does, from GitHub's review threads, and
// leaves an open one as it was; against a stand-in for VS Code.
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewOf } = require("../source-github");
const { timelineHtml } = require("../overview");

const at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const user = (login) => ({ login, avatarUrl: `https://avatars/${login}` });
const comment = (id, file, body) => ({ id, url: "u", path: file, body, bodyHTML: `<p>${body}</p>`, createdAt: at, author: user("lee") });
const node = {
	id: "PR7",
	number: 7,
	title: "Cart",
	url: "https://github.com/owner/repo/pull/7",
	state: "OPEN",
	author: user("ana"),
	timelineItems: {
		pageInfo: { hasNextPage: false },
		nodes: [
			{
				__typename: "PullRequestReview",
				id: "R1",
				url: "u",
				state: "COMMENTED",
				body: "",
				bodyHTML: "",
				submittedAt: at,
				createdAt: at,
				author: user("lee"),
				reactionGroups: [],
				comments: { totalCount: 3, nodes: [comment("C1", "src/total.js", "Round this"), comment("C2", "src/tax.js", "Old name"), comment("C3", "src/cart.js", "Still open")] },
			},
		],
	},
	reviewThreads: {
		nodes: [
			{ isResolved: true, isOutdated: false, resolvedBy: { login: "ana" }, comments: { nodes: [{ id: "C1" }] } },
			{ isResolved: false, isOutdated: true, resolvedBy: null, comments: { nodes: [{ id: "C2" }] } },
			{ isResolved: false, isOutdated: false, resolvedBy: null, comments: { nodes: [{ id: "C3" }] } },
		],
	},
};

const overview = overviewOf(node);
const [resolved, outdated, open] = overview.timeline[0].comments;
check("Each review comment carries its conversation's state", [resolved.resolved, resolved.resolvedBy, outdated.outdated, !!outdated.resolved, !!open.resolved || !!open.outdated], [true, "ana", true, false, false]);

const html = timelineHtml(overview, Date.now());
const folds = html.match(/<details class="folded [a-z]+"/g) || [];
check("The resolved and the outdated conversation are folded, the open one isn't", folds, ['<details class="folded resolved"', '<details class="folded outdated"']);
check("The resolved one says who resolved it, with its file and a Show resolved", [html.includes("<b>ana</b> marked this conversation as resolved."), /folded resolved" data-key="fold-C1"><summary[^>]*>.*?src\/total\.js.*?Show resolved/.test(html)], [true, true]);
check("The outdated one is labelled Outdated, with a Show outdated", [/folded outdated"[^>]*>.*?<span class="badge outdated">Outdated<\/span>.*?Show outdated/.test(html)], [true]);
check("A folded comment keeps its Quote reply inside the fold", [/folded resolved"[^>]*>.*?<article class="comment" data-id="C1">.*?class="quote-reply"/.test(html)], [true]);
check("The open comment is drawn as before, outside any fold", [html.includes('</details><article class="comment" data-id="C3">')], [true]);
check.done();
