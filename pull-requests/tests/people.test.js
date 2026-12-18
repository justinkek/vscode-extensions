// Checks the people on the overview page: a commit author with no GitHub
// account shows the avatar GitHub draws for their email, an avatar with no
// address or one that fails to load shows GitHub's grey default, and resting
// the pointer on an avatar or a name shows a card of who it is, with the
// profile asked of GitHub once per login. The page half runs in the hidden
// window the Markdown page tests use (see markdown-diff/tests/page-window.js),
// skipped when VS Code isn't installed.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { Overviews, overviewPage, timelineHtml } = require("../overview");
const { overviewOf, githubSource, QUERIES } = require("../source-github");
const { DEFAULT_AVATAR } = require("../people");

const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000).toISOString();
const commit = (oid, authors) => ({
	__typename: "PullRequestCommit",
	commit: { oid: oid.repeat(40), abbreviatedOid: oid.repeat(7), messageHeadline: `Commit ${oid}`, committedDate: iso(1), url: `https://github.com/owner/repo/commit/${oid}`, authors: { nodes: authors }, signature: null, statusCheckRollup: null },
});
const gitOnly = { name: "Octo Reviewer", email: "octo@work.example", avatarUrl: "https://avatars.githubusercontent.com/u/e?email=octo%40work.example", user: null };
const linked = { name: "Ana", email: "ana@example.com", avatarUrl: "https://avatars/ana-email", user: { login: "ana", avatarUrl: "https://avatars/ana" } };
const o = overviewOf({
	id: "PR7", number: 7, title: "Cart", url: "https://github.com/owner/repo/pull/7", state: "OPEN",
	author: { login: "ana", avatarUrl: "https://avatars/ana" },
	timelineItems: { pageInfo: { hasNextPage: false }, nodes: [commit("1", [gitOnly, linked]), { __typename: "IssueComment", id: "IC1", url: "u", body: "hi", bodyHTML: "<p>hi</p>", createdAt: iso(1), author: { login: "sam", avatarUrl: null }, reactionGroups: [] }] },
});
const commits = o.timeline.filter((i) => i.kind === "commit");
check(
	"a commit author with no GitHub account keeps the avatar GitHub draws for their email, with the commit's name and email",
	commits[0] && commits[0].authors,
	[
		{ login: "Octo Reviewer", avatar: gitOnly.avatarUrl, git: true, name: "Octo Reviewer", email: "octo@work.example" },
		{ login: "ana", avatar: "https://avatars/ana" },
	],
);
check("GitHub is asked for a commit author's own avatar and email", /authors\(first: 3\) \{ nodes \{ name email avatarUrl user \{ login avatarUrl \} \} \}/.test(QUERIES.OVERVIEW), true);

const html = timelineHtml(o, Date.now());
const imgs = [...html.matchAll(/<img class="avatar" src="([^"]*)"[^>]*>/g)];
check("every avatar is an image, none an empty circle", [/<span class="avatar">/.test(html), imgs.length >= 3], [false, true]);
check("an avatar with no address shows GitHub's grey default", imgs.some((m) => m[1] === DEFAULT_AVATAR.replace(/&/g, "&amp;")), true);
check("the commit author with no account carries their name and email for the card", /data-who="Octo Reviewer"[^>]*data-who-git="Octo Reviewer" data-who-email="octo@work.example"/.test(html), true);
check("a name next to an avatar carries who it is too", /<b data-who="sam"/.test(html), true);

(async () => {
	// The extension asks GitHub for a login's profile once, and sends it back
	const storage = fs.mkdtempSync(path.join(os.tmpdir(), "people-test-"));
	const context = { extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(storage), subscriptions: [] };
	const asked = [];
	const source = {
		repo: "owner/repo",
		overview: async () => ({ overview: { ...o, checks: [], assignees: [], labels: [], issues: [], reviewers: [], mergeState: "CLEAN" } }),
		profile: async (login) => (asked.push(login), { login, name: "Sam Lee", avatar: "https://avatars/sam", bio: "Builds things", company: "Acme", location: "Leeds" }),
	};
	const overviews = new Overviews(context, () => source, () => "main", { changed: () => {} });
	await overviews.open(7, "Cart");
	await settle();
	const panel = fake.panels.filter((p) => p.viewType === "pullRequests.overview").pop();
	panel.posted.length = 0;
	await panel.receive({ type: "profile", login: "sam" });
	await panel.receive({ type: "profile", login: "Sam" });
	await panel.receive({ type: "profile", login: "not a login" });
	await settle();
	check(
		"a login's profile is asked of GitHub once and sent back to the page",
		[asked, panel.posted.filter((m) => m.type === "profile").map((m) => [m.login, m.profile.name])],
		[["sam"], [["sam", "Sam Lee"], ["Sam", "Sam Lee"], ["not a login", undefined]]],
	);

	const calls = [];
	const github = githubSource({
		dir: "/repo",
		repo: "owner/repo",
		run: async (cmd, args) => (calls.push(args), { out: JSON.stringify({ data: { user: { login: "sam", name: null, avatarUrl: "https://avatars/sam", bio: "Builds things", company: null, location: "Leeds" } } }) }),
	});
	check(
		"GitHub is asked for the login's name, avatar, bio, company and place",
		[await github.profile("sam"), calls.flat().join(" ").includes("login=sam"), typeof QUERIES.PROFILE],
		[{ login: "sam", name: "", avatar: "https://avatars/sam", bio: "Builds things", company: "", location: "Leeds" }, true, "string"],
	);
	fs.rmSync(storage, { recursive: true, force: true });

	if (!fs.existsSync(BINARY)) {
		console.log("  SKIP  VS Code isn't installed at " + APP);
		return check.done();
	}
	const media = path.join(__dirname, "..", "media");
	const broken = `file://${path.join(os.tmpdir(), "no-such-avatar.png")}`;
	const page = overviewPage({ cspSource: "file:", nonce: "test", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, body: timelineHtml({ ...o, timeline: o.timeline.map((i) => (i.kind === "comment" ? { ...i, avatar: broken } : i)) }, Date.now()) })
		.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
		.replace("<head>", '<head><script>window.acquireVsCodeApi = () => ({ postMessage: (m) => (window.__posted = window.__posted || []).push(m), getState: () => undefined, setState: () => {} });</script>');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pr-people."));
	const file = path.join(dir, "overview.html");
	fs.writeFileSync(file, page);
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the people checks finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(file, { locked: () => {} });
		await app.open();
		const wait = async (script, until = 2000) => {
			const end = Date.now() + until;
			let got;
			while (Date.now() < end) {
				if ((got = await app.page(script))) return got;
				await new Promise((r) => setTimeout(r, 25));
			}
			return got;
		};
		check(
			"an avatar that fails to load shows GitHub's grey default",
			await wait(`const img = document.querySelector('.comment img.avatar[data-who="sam"]'); return img && img.getAttribute("src") === ${JSON.stringify(DEFAULT_AVATAR)};`),
			true,
		);
		const at = async (selector) => app.page(`const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };`);
		let b = await at('b[data-who="sam"]');
		await app.pointer(b.x - 1, b.y);
		await app.pointer(b.x, b.y);
		const first = await wait(`const c = document.querySelector(".who-card"); return c && !c.hidden && c.innerText;`);
		const posted = await app.page(`return (window.__posted || []).filter((m) => m.type === "profile");`);
		await app.page(`window.postMessage({ type: "profile", login: "sam", profile: { name: "Sam Lee", bio: "Builds things", location: "Leeds" } }, "*");`);
		const filled = await wait(`const c = document.querySelector(".who-card"); return c && !c.hidden && /Sam Lee/.test(c.innerText) && c.innerText;`);
		check(
			"resting on a name shows its card, asks for the profile once, and fills in what comes back",
			[first && first.trim(), posted, (filled || "").split("\n").map((l) => l.trim()).filter(Boolean)],
			["sam", [{ type: "profile", login: "sam" }], ["Sam Lee", "sam", "Builds things", "Leeds"]],
		);
		await app.pointer(5, 5);
		check("moving away hides it", await wait(`const c = document.querySelector(".who-card"); return c && c.hidden;`), true);
		b = await at('.commit img.avatar[data-who="Octo Reviewer"]');
		await app.pointer(b.x - 1, b.y);
		await app.pointer(b.x, b.y);
		const git = await wait(`const c = document.querySelector(".who-card"); return c && !c.hidden && c.innerText;`);
		check(
			"a commit author with no account shows the commit's name and email, and nothing is asked",
			[(git || "").split("\n").map((l) => l.trim()).filter(Boolean), (await app.page(`return (window.__posted || []).filter((m) => m.type === "profile").length;`))],
			[["Octo Reviewer", "octo@work.example", "No GitHub account linked to this commit's email"], 1],
		);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
