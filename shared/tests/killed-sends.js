// One window for killed-sends.test.js: makes one change on GitHub, given as
// <action> <repository> <storage>, then exits.
const path = require("path");
const { fakeVscode, fakeContext, load } = require("../../test-support/fake-vscode");

// The changes are made as a real window makes them
delete globalThis[Symbol.for("dotfiles.shared.jobsInline")];
const [action, dir, storage] = process.argv.slice(2);
const extension = (name) => path.join(__dirname, "..", "..", name);
const fake = fakeVscode({ folders: [dir] });
const { vscode } = fake;
const context = Object.assign(fakeContext({ globalStorage: storage }), { extensionUri: vscode.Uri.file("/ext") });

async function pullRequests() {
	load(extension("pull-requests"), vscode);
	const { execFile } = require("child_process");
	const { githubSource } = require("../../pull-requests/source-github");
	const { Overviews } = require("../../pull-requests/overview");
	const run = (command, args, cwd) => new Promise((resolve) => execFile(command, args, { cwd }, (err, out, stderr) => resolve({ err: err && (stderr.trim() || err.message), out: out || "" })));
	let source = githubSource({ run, dir, repo: "acme/shop" });
	try {
		source = require("../../pull-requests/sends").inBackground(source, require("../background-jobs").jobsOf(context));
	} catch {}
	const thread = { kind: "review", comments: [{ conversation: { id: "T1", canReply: true, canResolve: true } }] };
	const page = { overview: { id: "PR9", number: 9, state: "OPEN", base: "main", head: "topic", headRefId: "REF1", mergeState: "CLEAN", checks: [], reviewers: [], timeline: [thread] }, refresh: async () => {} };
	const overviews = new Overviews(context, () => source, () => "other", { dir: () => dir });
	if (action === "merge") {
		fake.answers.push("Merge");
		return overviews.act(page, { type: "merge", method: "MERGE", deleteBranch: true });
	}
	if (action === "reply") return overviews.onThread(page, { type: "replyThread", thread: "T1", body: "Because", resolve: true });
	if (action === "reviewers") return source.setReviewers(9, { add: { users: ["ana"], teams: [] }, remove: { users: ["bob"], teams: [] } });
	if (action === "assignees") return source.setAssignees(9, { add: ["ana"], remove: ["bob"] });
	if (action === "viewed") return source.setViewedMany("PR9", Array.from({ length: 120 }, (_, n) => `file${n}.txt`), true);
	if (action === "comment") {
		await source.overview(9);
		return source.addComment("PR9", "Quick thought");
	}
	if (action === "upload") {
		vscode.authentication = { getSession: async () => ({ accessToken: "sekret-token-123" }) };
		return overviews.upload({ name: "cart.png", mime: "image/png", data: Buffer.from("picture").toString("base64") });
	}
	if (action === "identical") {
		const one = () => source.addComment("PR9", "Thanks");
		await Promise.all([one(), one()]);
		return one();
	}
	if (action === "hide") {
		const comment = { kind: "comment", id: "IC1", author: "lee", canMinimize: true };
		page.overview.timeline.push(comment);
		fake.answers.push("Spam");
		return overviews.onComment(page, { type: "minimize", id: "IC1" });
	}
	if (action === "unhide") {
		page.overview.timeline.push({ kind: "comment", id: "IC1", author: "lee", canMinimize: true });
		return overviews.onComment(page, { type: "unminimize", id: "IC1" });
	}
	if (action === "reviewBox") return overviews.act(page, { type: "review", event: "COMMENT", body: "Overall" });
}

async function markdownDiff() {
	load(extension("markdown-diff"), vscode);
	const review = require("../review/review");
	const { gh } = require("../review/reviews").reviewsOf();
	const run = Object.assign((args) => gh(args, dir), { folder: dir });
	const state = { id: "PR9", threads: [{ id: "T1", comments: { nodes: [] } }] };
	let sends;
	try {
		sends = require("../review/sends").sendsOf(require("../background-jobs").jobsOf(context), review);
	} catch {}
	if (!sends) {
		await review.pendingReview(run, state);
		await review.reply(run, state, "T1", "Because");
		return review.resolve(run, "T1", true);
	}
	return sends.reply(run, state, { pr: { owner: "acme", repo: "shop", number: 9 }, thread: "T1", body: "Because", start: true, resolve: true });
}

// A thread's actions in a text editor's comment box
async function textComments() {
	load(extension("markdown-diff"), vscode);
	const review = require("../review/review");
	const { gh } = require("../review/reviews").reviewsOf();
	const { uploadFile } = require("../upload");
	const { TextComments } = require("../../review-comments/text-comments");
	let sends;
	try {
		sends = require("../review/sends").sendsOf(require("../background-jobs").jobsOf(context), review);
	} catch {}
	const place = { folder: dir, owner: "acme", repo: "shop", number: 9, path: "a.txt", side: "right" };
	const state = { id: "PR9", threads: [{ id: "T1", comments: { nodes: [] } }] };
	const token = "sekret-token-123";
	const comments = new TextComments(vscode, {
		...(sends ? { sends } : {}),
		review,
		run: () => Object.assign((args) => gh(args, dir), { folder: dir }),
		placeOf: async () => place,
		saved: () => state,
		keyOf: () => "acme/shop#9",
		load: async () => state,
		watchers: new Set(),
		upload: (_, file) => uploadFile({ ...file, repositoryId: 42, token }),
		uploadToken: async () => token,
		postSingle: async () => undefined,
	});
	const comment = { prComment: { id: "C1" } };
	const thread = { uri: vscode.Uri.file(path.join(dir, "a.txt")), comments: [comment] };
	Object.assign(comments.about(thread), { place, prThread: { id: action === "justPosted" ? "posted:C1" : "T1" } });
	comments.threadOf = () => thread;
	if (action === "textHide") {
		fake.answers.push("Spam");
		return comments.minimize(comment);
	}
	if (action === "textUnhide") return comments.unminimize(comment);
	if (action === "justPosted") return comments.send({ thread, text: "Because" }, false);
	const file = path.join(dir, "cart.png");
	require("fs").writeFileSync(file, "picture");
	fake.answers.push([vscode.Uri.file(file)]);
	return comments.attach({ thread, text: "Look" });
}

async function finishReview() {
	const activated = load(extension("markdown-diff"), vscode);
	await activated.activate(context);
	return fake.run("reviewComments.submitReview", { folder: dir, event: "COMMENT", body: "Overall" });
}

const work = { startReview: markdownDiff, finishReview, textHide: textComments, textUnhide: textComments, attach: textComments, justPosted: textComments }[action] || pullRequests;
work().then(
	(answer) => (console.log(JSON.stringify(answer)), process.exit(0)),
	(err) => (console.error(err), process.exit(1)),
);
