// Kills a window (killed-sends.js) during the first request of a change on
// GitHub, and checks the rest is still made, once. gh is a stand-in on PATH
// and fetch one given to every process, so nothing reaches GitHub.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const { checker, fakeVscode, fakeContext, load } = require("../../test-support/fake-vscode");
const { Jobs } = require("../background-jobs");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "killed-sends.")));
const bin = path.join(home, "bin");
fs.mkdirSync(bin);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready, ms = 20000) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(30))
		try {
			if (ready()) return true;
		} catch {}
	return false;
}
// A change waits a second and says when it starts and ends; a read answers
fs.writeFileSync(
	path.join(bin, "gh"),
	`#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
const all = args.join(" ");
const change = args.includes("-X") || /query=\\s*mutation/.test(all) || ["run", "pr"].includes(args[0]);
const name = (all.match(/(?:\\{|\\s)((?:f0: )?\\w+)\\(\\s*input:/) || [])[1] || all.replace(/^api (-i )?-X /, "").split(" ").slice(0, 2).join(" ");
const note = (text) => fs.appendFileSync(process.env.LOG, text + "\\n");
const link = all.includes("user-attachments") ? " with its link" : "";
const answer = () => {
	if (!change) return process.stdout.write(/jq .id/.test(all) ? "42" : process.env.READ || "{}");
	note("done " + name + link);
	if (process.env.REFUSE && all.includes(process.env.REFUSE)) return process.stderr.write("gh: no (HTTP " + process.env.STATUS + ")"), process.exit(1);
	process.stdout.write(JSON.stringify({ data: { addPullRequestReview: { pullRequestReview: { id: "R1" } } } }));
};
if (!change && process.env.SLOW_READ && all.includes("reviewThreads")) note("start read"), setTimeout(answer, 1000);
else if (!change) answer();
else note("start " + name), setTimeout(answer, 1000);
`,
	{ mode: 0o755 },
);
const fetchStub = path.join(home, "fetch.js");
fs.writeFileSync(
	fetchStub,
	`const fs = require("fs");
globalThis.fetch = async (url, { method, headers = {} }) => {
	fs.appendFileSync(process.env.LOG, "start " + method + " " + (headers.authorization === "Bearer sekret-token-123") + "\\n");
	await new Promise((r) => setTimeout(r, 1000));
	fs.appendFileSync(process.env.LOG, "done " + method + "\\n");
	return { ok: true, status: 201, json: async () => ({ form: {}, asset: { name: "cart.png", href: "https://github.com/user-attachments/assets/1" }, upload_url: "https://uploads.test", asset_upload_url: "/done" }) };
};
`,
);
let count = 0;
function place() {
	const root = path.join(home, `w${++count}`);
	const dir = path.join(root, "shop");
	fs.mkdirSync(dir, { recursive: true });
	const git = (...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
	git("init", "-q", "-b", "topic");
	git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first");
	git("remote", "add", "origin", "https://github.com/acme/shop.git");
	return { dir, storage: path.join(root, "storage", "justinkek.markdown-diff-kek"), log: path.join(root, "log") };
}
const lines = (log) => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : []);
const done = (log) => lines(log).filter((l) => l.startsWith("done ")).map((l) => l.slice(5));
const jobDir = (storage) => path.join(storage, "jobs");
const ids = (storage) => (fs.existsSync(jobDir(storage)) ? fs.readdirSync(jobDir(storage)).filter((n) => n !== "lanes") : []);
const texts = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }) : []).map((n) => path.join(dir, n)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, "utf8")).join("\n");

async function killed(action, env = {}, midway = () => {}) {
	const at = place();
	const window = spawn(process.execPath, [path.join(__dirname, "killed-sends.js"), action, at.dir, at.storage], {
		env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOG: at.log, NODE_OPTIONS: `--require ${fetchStub}`, ...env },
		stdio: "pipe",
		detached: true,
	});
	let said = "";
	window.stdout.on("data", (d) => (said += d));
	window.stderr.on("data", (d) => (said += d));
	const started = await until(() => lines(at.log).some((l) => l.startsWith("start ")) || window.exitCode !== null);
	if (!started || window.exitCode !== null) console.log(`     the window ended first: ${said}`);
	await midway(at);
	try {
		process.kill(-window.pid, "SIGKILL");
	} catch {}
	await sleep(1500);
	await until(() => ids(at.storage).every((id) => fs.existsSync(path.join(jobDir(at.storage), id, "result.json"))), 15000);
	return at;
}
async function next(at, settle) {
	const jobs = new Jobs(jobDir(at.storage));
	const shown = [];
	const watch = jobs.watch([at.dir], (...said) => shown.push(said), settle);
	await watch.first;
	watch.dispose();
	return shown;
}

(async () => {
	const many = [
		["merge", "merge, then delete the branch", ["mergePullRequest", "deleteRef"]],
		["reply", "reply, then resolve", ["addPullRequestReviewThreadReply", "resolveReviewThread"]],
		["reviewers", "reviewers added, then removed", ["POST repos/acme/shop/pulls/9/requested_reviewers", "DELETE repos/acme/shop/pulls/9/requested_reviewers"]],
		["assignees", "assignees added, then removed", ["POST repos/acme/shop/issues/9/assignees", "DELETE repos/acme/shop/issues/9/assignees"]],
		["viewed", "viewed marks past one request's worth", ["f0: markFileAsViewed", "f0: markFileAsViewed", "f0: markFileAsViewed"]],
		["startReview", "a review started, its reply, then resolve", ["addPullRequestReview", "addPullRequestReviewThreadReply", "resolveReviewThread"]],
	];
	for (const [action, what, calls] of many) {
		const at = await killed(action);
		check(`${what}: all made once though the window was killed`, done(at.log), calls);
		check("  and the next window says nothing", await next(at), []);
		check("  with nothing kept", ids(at.storage), []);
	}
	for (const [action, what, calls] of [
		["hide", "hiding a comment on the overview", ["minimizeComment"]],
		["unhide", "showing it again", ["unminimizeComment"]],
		["textHide", "hiding a comment in a text editor", ["minimizeComment"]],
		["textUnhide", "showing that again", ["unminimizeComment"]],
		["attach", "a file attached to a comment, then the comment with its link", ["POST", "POST", "PUT", "addPullRequestReviewThreadReply with its link"]],
	]) {
		const at = await killed(action);
		await until(() => done(at.log).length >= calls.length, 8000);
		await until(() => ids(at.storage).every((id) => fs.existsSync(path.join(jobDir(at.storage), id, "result.json"))));
		check(`${what}: made once though the window was killed`, done(at.log), calls);
		check("  and the next window says nothing", await next(at), []);
	}
	{
		const comment = { id: "C1", databaseId: 11, state: "SUBMITTED", body: "Why" };
		const pull = { id: "PR9", headRefOid: "h", reviews: { nodes: [] }, reviewThreads: { pageInfo: {}, nodes: [{ id: "T9", comments: { pageInfo: {}, nodes: [comment] } }] } };
		const at = await killed("justPosted", { SLOW_READ: "1", READ: JSON.stringify({ data: { viewer: { login: "me" }, repository: { pullRequest: pull }, nodes: [] } }) });
		await until(() => done(at.log).length, 6000);
		check("a reply to a comment just posted is sent once, though the window was killed while its thread was looked up", done(at.log), ["addPullRequestReviewThreadReply"]);
		await until(() => ids(at.storage).every((id) => fs.existsSync(path.join(jobDir(at.storage), id, "result.json"))));
		await next(at);
	}
	{
		const at = place();
		const window = spawn(process.execPath, [path.join(__dirname, "killed-sends.js"), "identical", at.dir, at.storage], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOG: at.log }, stdio: "ignore" });
		await until(() => window.exitCode !== null);
		check("the same comment asked for twice at once is posted once, and again after that, a second time", done(at.log), ["addComment", "addComment"]);
	}
	{
		const READ = JSON.stringify({ data: { repository: { pullRequest: { id: "PR9", number: 9, title: "Add cart", author: { login: "ana" }, files: { nodes: [] }, commits: { nodes: [] }, comments: { nodes: [] }, labels: { nodes: [] }, assignees: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { nodes: [] }, timelineItems: { nodes: [] } } } } });
		const at = await killed("comment", { READ, REFUSE: "issues/9/comments", STATUS: "422" });
		check("a comment REST refuses is still sent through GraphQL", done(at.log), ["POST repos/acme/shop/issues/9/comments", "addComment"]);
		check("a sent comment's text is kept nowhere", [ids(at.storage).length, texts(at.storage).includes("Quick thought")], [1, false]);
		await next(at);
	}
	{
		const pull = { id: "PR9", number: 9, baseRefName: "main", baseRefOid: "b", headRefOid: "h", viewerDidAuthor: false, files: { nodes: [], pageInfo: {} }, reviews: { nodes: [{ id: "R9", viewerDidAuthor: true }] }, reviewThreads: { nodes: [], pageInfo: {} } };
		const READ = JSON.stringify({ data: { viewer: { login: "me" }, repository: { pullRequest: pull, open: { nodes: [pull] }, latest: { nodes: [] } } } });
		const at = await killed("finishReview", { READ });
		check("a review on this branch is submitted, the review read before it included", done(at.log), ["submitPullRequestReview"]);
		check("  by a process of its own", lines(at.log).length && ids(at.storage).length, 1);
		await next(at);
	}
	{
		const seen = {};
		const at = await killed("upload", {}, (given) => {
			seen.token = texts(jobDir(given.storage)).includes("sekret-token-123");
			seen.modes = ids(given.storage).flatMap((id) => [id, ...fs.readdirSync(path.join(jobDir(given.storage), id)).map((n) => path.join(id, n))]).filter((n) => fs.statSync(path.join(jobDir(given.storage), n)).mode & 0o077);
		});
		await until(() => done(at.log).length === 3, 6000);
		await until(() => ids(at.storage).every((id) => fs.existsSync(path.join(jobDir(at.storage), id, "result.json"))));
		check("an upload's steps are all made, with the sign-in", lines(at.log).filter((l) => l.startsWith("start")), ["start POST true", "start POST false", "start PUT true"]);
		check("  whose token is in no file, and no file is another's to read", [seen, texts(at.storage).includes("sekret-token-123")], [{ token: false, modes: [] }, false]);
		check("  and the next window gives its link", await next(at), [["cart.png uploaded after its window had gone.", "![cart.png](https://github.com/user-attachments/assets/1)"]]);
	}
	{
		const at = await killed("merge", { REFUSE: "deleteRef", STATUS: "403" });
		check("a step refused is told once by the next window", [await next(at), await next(at)], [[["Deleting a branch failed: gh: no (HTTP 403)", undefined]], []]);
	}
	{
		const at = await killed("startReview", { REFUSE: "resolveReviewThread", STATUS: "403" });
		await until(() => ids(at.storage).every((id) => fs.existsSync(path.join(jobDir(at.storage), id, "result.json"))));
		check("a reply taken whose thread wasn't resolved says so in the next window, and gives no text back to send again", await next(at), [["GitHub took the reply but didn't resolve the conversation: gh: no (HTTP 403)", undefined]]);
	}

	// What's typed, in the next window
	const fake = fakeVscode({});
	load(path.join(__dirname, "..", "..", "pull-requests"), fake.vscode);
	const { Overviews } = require("../../pull-requests/overview");
	const drafts = async (action, box, text, env, more) => {
		const at = await killed(action, env);
		const context = Object.assign(fakeContext({ globalStorage: at.storage }), { extensionUri: fake.vscode.Uri.file("/ext") });
		await context.globalState.update("overviewDrafts", { "acme/shop#9": { [box]: { text } } });
		let review = text;
		const overviews = new Overviews(context, () => undefined, () => "main", { draft: () => review, draftChanged: (n, t) => (review = t) });
		const key = "acme/shop#9";
		const read = () => (box === "review" ? overviews.reviewDraft && overviews.reviewDraft(key, 9) : (overviews.drafts(key)[box] || {}).text);
		const held = read();
		if (more) await context.globalState.update("overviewDrafts", { [key]: { [box]: { text: more } } });
		const said = await next(at, (meta, failed) => overviews.settle && overviews.settle(meta, failed));
		return [held, read(), said];
	};
	const refuse = { REFUSE: "addPullRequestReviewThreadReply", STATUS: "403" };
	const failure = "Your reply failed: gh: no (HTTP 403)";
	check("a reply GitHub took isn't put back, so it can't be sent twice", await drafts("reply", "reply:T1", "Because"), [undefined, undefined, []]);
	check("one it refused is back in its box", await drafts("reply", "reply:T1", "Because", refuse), [undefined, "Because", [[failure, undefined]]]);
	check("with more typed since, that stays, and the text sent can be copied", await drafts("reply", "reply:T1", "Because", refuse, "Something else"), [undefined, "Something else", [[failure, "Because"]]]);
	check("the review box's goes once sent", await drafts("reviewBox", "review", "Overall"), ["", "", []]);

	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
