// Checks that a rendered page never keeps threads older than the ones loaded
// last: a thread resolved since shows as resolved
const path = require("path");
process.env.HOME = require("fs").mkdtempSync(path.join(require("os").tmpdir(), "stale-threads."));
const { fakeVscode, fakeContext, load, checker } = require("../../test-support/fake-vscode");
const check = checker();
// Longer than the stand-in's answers take, unless a test slows them
const pause = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

// One stand-in for every run: shared/gh.js keeps the first it's given
const github = {};
const child_process = {
	execFile: (file, args, options, done) => {
		const soon = (out, err) => setImmediate(() => done(err || null, out, err ? err.message : ""));
		if (file === "git") {
			if (args[0] === "cat-file" || args[0] === "show") return soon("", new Error("missing"));
			return soon({ "rev-parse": args[1] === "--abbrev-ref" ? "feature\n" : "/repo\n", "merge-base": "base1\n", remote: "git@github.com:o/r.git\n" }[args[0]] || "");
		}
		if (github.refuseAfter && args.some((a) => /^query=\s*mutation|^POST$/.test(a))) return setTimeout(() => done(new Error("refused"), "", "refused"), github.refuseAfter);
		if (args[1] !== "graphql" || !args[3].startsWith("query=query")) return soon("[]");
		if (!args[3].includes("reviewThreads")) return soon(JSON.stringify({ data: { nodes: [], repository: { assignableUsers: { nodes: [{ login: "sam", name: "Sam" }] } } } }));
		const comment = { id: "C1", body: github.body, createdAt: "2026-11-24T00:00:00Z", author: { login: "me" }, reactionGroups: [] };
		const thread = { id: "T1", isResolved: github.resolved, path: "docs/a.md", line: 1, originalLine: 1, diffSide: "RIGHT", comments: { nodes: [comment] } };
		const pull = { id: "PR1", headRefOid: "abc123", reviews: { nodes: [] }, reviewThreads: { nodes: [thread] } };
		const whole = { number: 7, baseRefName: "main", baseRefOid: "base9", files: { nodes: [{ path: "docs/a.md" }] }, ...pull };
		const repository = args[3].includes("headRefName") && args[3].includes("baseRefName") ? { open: { nodes: [whole] }, latest: { nodes: [] }, pullRequest: whole } : { pullRequest: pull };
		const out = JSON.stringify({ data: { viewer: { login: "me" }, repository } });
		const failed = github.fail.shift();
		setTimeout(() => (failed ? done(new Error("no network"), "", "no network") : done(null, out, "")), github.delays.shift() || 0);
	},
};

async function open() {
	Object.assign(github, { resolved: false, body: "Comment", delays: [], fail: [], refuseAfter: 0, text: "b" });
	const fake = fakeVscode({ appRoot: "/app", folders: ["/repo"] });
	load(path.join(__dirname, ".."), fake.vscode, { child_process }).activate(fakeContext());
	// Rendering a text takes the time given for it
	const slow = {};
	fake.commandResults["markdown.api.render"] = async (text) => (slow[text.trim()] && (await pause(slow[text.trim()])), `<p>${text}</p>`);
	fake.vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => github.text });
	await pause();
	const panel = await fake.openCustomEditor("markdownDiff.file", fake.vscode.Uri.file("/repo/docs/a.md"));
	panel.visible = true;
	await pause();
	// What the page shows: the threads in the html it last loaded, then those
	// sent since
	let loadedAt = 0;
	let html = panel.webview.html;
	Object.defineProperty(panel.webview, "html", { get: () => html, set: (text) => ((html = text), (loadedAt = panel.posted.length)) });
	const shown = () => {
		const sent = panel.posted.slice(loadedAt).filter((m) => m.type === "threads").pop();
		const threads = sent || JSON.parse(html.match(/const firstThreads = (.*?); const skeleton/)[1]);
		return threads.threads.map((t) => [/class="thread[^"]* resolved/.test(t.html), /Comment(?=<)|Edited/.exec(t.html.replace(/\n/g, ""))[0]]);
	};
	const hide = () => ((panel.visible = false), panel.setActive(false));
	// VS Code loads the html again, as no page is kept while out of view
	const comeBack = async () => {
		loadedAt = panel.posted.length;
		panel.visible = true;
		panel.setActive(true);
		await panel.receive({ type: "started" });
		await pause();
	};
	const refreshList = () => fake.run("reviewComments.refreshComments");
	return { fake, panel, github, slow, shown, hide, comeBack, refreshList };
}

(async () => {
	{
		const at = await open();
		at.github.resolved = true;
		await at.refreshList();
		await pause();
		const before = at.shown();
		at.hide();
		await at.comeBack();
		check("a thread resolved while the page was open is still resolved after the page goes out of view and back", [before, at.shown()], [[[true, "Comment"]], [[true, "Comment"]]]);
	}
	{
		const at = await open();
		at.hide();
		at.github.resolved = true;
		await at.refreshList();
		await pause();
		await at.comeBack();
		check("a thread resolved while the page is out of view is resolved when it comes back", at.shown(), [[true, "Comment"]]);
	}
	{
		const at = await open();
		// A page whose html says what GitHub does, drawn again from the review
		await at.fake.run("markdownDiff.hideWhitespace");
		await pause();
		at.hide();
		const sent = at.panel.posted.length;
		await at.comeBack();
		check("the page says when its script has started", at.panel.webview.html.includes('vscode.postMessage({ type: "started" })'), true);
		check("a page whose html has the threads as they are is sent none", at.panel.posted.slice(sent).filter((m) => m.type === "threads").length, 0);
	}
	{
		const at = await open();
		at.slow.Comment = 60;
		const redrawn = at.fake.run("markdownDiff.hideWhitespace");
		await pause(20);
		at.github.resolved = true;
		at.slow.Comment = 0;
		await at.refreshList();
		await redrawn;
		await pause(150);
		check("a page drawn again while a newer review comes shows the newer one", at.shown(), [[true, "Comment"]]);
	}
	{
		const at = await open();
		at.slow.Edited = 100;
		at.github.body = "Edited";
		await at.refreshList();
		at.github.body = "Comment";
		at.github.resolved = true;
		await at.refreshList();
		await pause(200);
		check("threads that rendered slowly don't replace newer ones that rendered fast", at.shown(), [[true, "Comment"]]);
	}
	{
		const at = await open();
		at.github.resolved = true;
		at.github.delays = [40];
		at.github.fail = [false, true];
		const list = at.refreshList();
		await pause(20);
		// The page's Refresh waits out the list's load, then fails
		at.panel.receive({ type: "refresh", request: 1 });
		await list;
		await pause(150);
		check("a review that came while the page's own load was going shows when that one fails", [at.shown(), at.github.fail.length], [[[true, "Comment"]], 0]);
	}
	{
		const at = await open();
		at.fake.commandResults["betterGit.blameLines"] = () => ({ lines: [], commits: {} });
		await at.fake.run("markdownDiff.annotate");
		await pause();
		at.hide();
		const from = at.panel.posted.length;
		await at.comeBack();
		const sent = at.panel.posted.slice(from);
		check(
			"a page coming back is sent the people @ suggests and its Annotate again",
			[sent.filter((m) => m.type === "people").map((m) => m.people[0].login), sent.filter((m) => m.type === "blame").map((m) => !!m.blame)],
			[["sam"], [true]],
		);
	}
	{
		const at = await open();
		await at.panel.receive({ type: "layout", value: "sides" });
		at.hide();
		const from = at.panel.posted.length;
		await at.comeBack();
		check("and the layout chosen since it was drawn", at.panel.posted.slice(from).filter((m) => m.type === "setLayout").map((m) => m.value), ["sides"]);
		await at.panel.receive({ type: "layout", value: "inline" });
	}
	{
		const at = await open();
		at.github.refuseAfter = 80;
		const refused = () => at.panel.posted.filter((m) => m.type === "refused").map((m) => [m.id, m.sent.body, /GitHub didn't take the reply/.test(m.error)]);
		at.panel.receive({ type: "reply", request: "qa.1", thread: "T1", body: "mine" });
		await pause(20);
		at.hide();
		await pause(150);
		const away = refused();
		await at.comeBack();
		const back = refused();
		await at.panel.receive({ type: "taken", id: "qa.1" });
		at.hide();
		await at.comeBack();
		check("a reply refused while the page is out of view is given back once it returns, until the page takes it", [away, back, refused()], [[], [["qa.1", "mine", true]], [["qa.1", "mine", true]]]);
	}
	{
		const at = await open();
		at.github.refuseAfter = 150;
		at.panel.receive({ type: "reply", request: "qb.1", thread: "T1", body: "mine" });
		await pause(20);
		at.hide();
		await at.comeBack();
		await pause(200);
		check("and one refused after the page came back is given to it then", at.panel.posted.filter((m) => m.type === "refused").map((m) => m.sent.body), ["mine"]);
	}
	{
		const at = await open();
		const errors = () => at.fake.messages.filter((m) => m.level === "error").map((m) => m.text);
		at.github.refuseAfter = 60;
		const reply = async (request) => {
			at.panel.receive({ type: "reply", request, thread: "T1", body: request });
			await pause(20);
		};
		await reply("qc.1");
		await pause(150);
		const inView = errors().length;
		await reply("qc.2");
		at.hide();
		await pause(150);
		check("a refusal shows as a notification at once only while its page is out of view", [inView, errors().map((e) => /GitHub didn't take the reply/.test(e))], [0, [true]]);
		// Written on a block, with another put above it before the answer
		await at.comeBack();
		const refused = (id) => at.panel.posted.filter((m) => m.type === "refused" && m.id === id).pop();
		at.panel.receive({ type: "comment", request: "qc.3", row: 0, side: "right", body: "here" });
		await pause(20);
		at.github.text = "new\n\nb";
		await at.fake.run("markdownDiff.hideWhitespace");
		at.hide();
		await pause(150);
		await at.comeBack();
		check("a refused comment is given back on the row its block has now", refused("qc.3").sent.row, 1);
		await at.panel.receive({ type: "unplaced", id: "qc.3" });
		check("text with nowhere to go is offered to copy", at.fake.messages.filter((m) => m.level === "error").pop().text, "GitHub didn't take the comment: refused. What it was on is gone from this page.");
	}
	{
		const at = await open();
		const offered = () => at.fake.messages.filter((m) => m.level === "error").map((m) => [m.text, m.items || []]);
		at.github.refuseAfter = 60;
		at.panel.receive({ type: "reply", request: "qd.1", thread: "T1", body: "no place" });
		await pause(20);
		at.hide();
		await pause(150);
		await at.comeBack();
		await at.panel.receive({ type: "unplaced", id: "qd.1" });
		const dismissed = at.fake.clipboardText;
		at.fake.answers.push("Copy Text");
		await at.panel.receive({ type: "unplaced", id: "qd.1" });
		await pause();
		check("Copy Text on a refusal with no place copies it, and dismissing doesn't", [dismissed, at.fake.clipboardText, offered().pop()[1]], ["", "no place", ["Copy Text"]]);
		for (const msg of [
			{ type: "comment", row: 0, side: "right", body: "a comment" },
			{ type: "reply", thread: "T1", body: "a reply" },
			{ type: "edit", comment: "C1", body: "an edit" },
		]) {
			const page = await open();
			page.fake.answers.push("Copy Text");
			page.github.refuseAfter = 60;
			page.panel.receive({ ...msg, request: "qe" });
			await pause(20);
			page.panel.dispose();
			await pause(150);
			const errors = page.fake.messages.filter((m) => m.level === "error");
			check(`${msg.body} refused after its tab closed is there to copy`, [errors.map((m) => /GitHub didn't take the/.test(m.text)), page.fake.clipboardText], [[true], msg.body]);
		}
		const page = await open();
		page.github.refuseAfter = 60;
		page.panel.receive({ type: "reply", request: "qf", thread: "T1", body: "closed later" });
		await pause(20);
		page.hide();
		await pause(150);
		page.fake.answers.push("Copy Text");
		page.panel.dispose();
		await pause();
		check("so is one refused while its tab was out of view, once that tab closes", page.fake.clipboardText, "closed later");
	}
	check.done();
})();
