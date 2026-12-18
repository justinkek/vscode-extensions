// Checks who @ suggests in the overview's comment boxes: the pull request's
// author, reviewers, commenters and commit authors first, then who can be
// assigned, and a word typed after @ asked of the repository once, with each
// person's avatar. Against a stand-in for VS Code and for GitHub.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { Overviews } = require("../overview");
const { githubSource } = require("../source-github");

const avatar = (login) => `https://avatars/${login}`;
const said = (id, author, comments) => ({ kind: comments ? "review" : "comment", id, author, avatar: avatar(author), body: "x", bodyHtml: "<p>x</p>", at: new Date().toISOString(), reactions: [], ...(comments ? { comments } : {}) });

(async () => {
	const storage = fs.mkdtempSync(path.join(os.tmpdir(), "mentions-test-"));
	const context = { extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(storage), subscriptions: [] };
	const overview = {
		id: "PR58", number: 58, title: "Add a colour picker to the canvas", url: "https://github.com/owner/repo/pull/58", state: "OPEN", head: "feat/colour-picker", headOid: "abc1234567",
		author: "justinkek", avatar: avatar("justinkek"), body: "", checks: [], assignees: [], labels: [], issues: [], mergeState: "CLEAN",
		reviewers: [{ login: "lee", avatar: avatar("lee"), state: "REQUESTED" }, { login: "platform", team: "platform", state: "REQUESTED" }],
		timeline: [
			{ kind: "commit", oid: "a1", authors: [{ login: "octo-reviewer", avatar: avatar("octo-reviewer") }, { login: "Someone Offline" }] },
			said("IC1", "sam"),
			said("R1", "kim", [{ id: "C1", author: "ana", avatar: avatar("ana") }]),
			said("IC2", "justinkek"),
		],
	};
	let asked = [];
	const source = {
		repo: "owner/repo",
		overview: async () => ({ overview }),
		assigneeChoices: async () => ({ users: [{ login: "ana", name: "Ana Diaz" }, { login: "zed", name: "Zed" }] }),
		mentionChoices: async (q) => (asked.push(q), { users: [{ login: "octo-reviewer", name: "Octo Reviewer", avatar: avatar("octo-reviewer") }, { login: "octocat", name: "", avatar: avatar("octocat") }] }),
	};
	const overviews = new Overviews(context, () => source, () => "main", { changed: () => {} });
	await overviews.open(58, "Add a colour picker");
	await settle();
	const panel = fake.panels.filter((p) => p.viewType === "pullRequests.overview").pop();
	const people = panel.posted.filter((m) => m.type === "people").pop();
	check(
		"@ suggests the pull request's author, reviewers, commenters and commit authors first, then who can be assigned",
		people && people.people.map((p) => p.login),
		["justinkek", "lee", "sam", "kim", "ana", "octo-reviewer", "zed"],
	);
	check("each with their avatar, and a name from the repository when it has one", people && people.people.find((p) => p.login === "ana"), { login: "ana", name: "Ana Diaz", avatar: avatar("ana") });

	panel.posted.length = 0;
	await panel.receive({ type: "mentionQuery", q: "Octo" });
	await panel.receive({ type: "mentionQuery", q: "octo" });
	await settle();
	check(
		"a word typed after @ is asked of the repository once, and its people go back to the page",
		[asked, panel.posted.filter((m) => m.type === "morePeople").map((m) => m.people.map((p) => p.login))],
		[["octo"], [["octo-reviewer", "octocat"], ["octo-reviewer", "octocat"]]],
	);
	await panel.receive({ type: "mentionQuery", q: "x y" });
	check("a word that can't be a login isn't asked", asked, ["octo"]);

	// The query GitHub is sent: who can be assigned, matching the word
	const calls = [];
	const github = githubSource({ dir: "/repo", repo: "owner/repo", run: async (cmd, args) => {
		calls.push(args);
		return { out: JSON.stringify({ data: { repository: { assignableUsers: { nodes: [{ login: "octo-reviewer", name: null, avatarUrl: avatar("octo-reviewer") }] } } } }) };
	} });
	const found = github.mentionChoices ? await github.mentionChoices("octo") : undefined;
	const sent = calls.flat().join(" ");
	check(
		"GitHub is asked for the people who can be assigned matching the word, with their avatars",
		[found, /assignableUsers\(first: 10, query: \$q\)/.test(sent), sent.includes("q=octo")],
		[{ users: [{ login: "octo-reviewer", name: "", avatar: avatar("octo-reviewer") }] }, true, true],
	);
	fs.rmSync(storage, { recursive: true, force: true });
	check.done();
})();
