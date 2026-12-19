// A comment deleted on GitHub goes from the text diff whatever the next load
// says, and one GitHub no longer has counts as deleted
const { fakeVscode, fakeContext, textDocument, settle, checker } = require("../../test-support/fake-vscode");
const { TextComments } = require("../text-comments");
const review = require("../../shared/review/review");
const check = checker();

const pending = (id, body) => ({ id, body, createdAt: "2026-11-25T00:00:00Z", viewerCanUpdate: true, viewerCanDelete: true, state: "PENDING", author: { login: "me" }, reactionGroups: [] });
const thread = (id, line, ...nodes) => ({ id, path: "src/a.js", line, originalLine: line, diffSide: "RIGHT", subjectType: "LINE", comments: { pageInfo: {}, nodes } });

// Boxes over a review kept as shared/review/reviews.js keeps it: a load tells
// only when it says something else than the load before it
async function boxes(first) {
	const fake = fakeVscode();
	const vscode = fake.vscode;
	const uri = vscode.Uri.file("/repo/src/a.js");
	const doc = textDocument(uri, "one\ntwo\nthree\n");
	vscode.workspace.textDocuments.push(doc);
	vscode.window.visibleTextEditors = [{ document: doc }];
	const github = { now: first, fail: false, edits: [], removed: [] };
	let kept = first;
	const watchers = new Set();
	const load = async () => {
		if (github.fail) throw new Error("no network");
		const before = kept;
		kept = JSON.parse(JSON.stringify(github.now));
		if (JSON.stringify(before) !== JSON.stringify(kept)) for (const watch of watchers) watch("k", kept);
		return kept;
	};
	const comments = new TextComments(vscode, {
		placeOf: async () => ({ folder: "/repo", owner: "o", repo: "r", number: 7, path: "src/a.js", side: "right", canAdd: true, hunks: [[1, 3]] }),
		saved: () => kept,
		load,
		run: () => async () => "",
		watchers,
		keyOf: () => "k",
		review: {
			addToReview: async () => thread("T2", 2, pending("C2", "new")),
			edit: async (run, id, body) => (github.edits.push(body), pending(id, body)),
			remove: async (run, id) => github.removed.push(id),
		},
		postSingle: async () => {},
		applySuggestion: async () => {},
	});
	comments.start(fakeContext());
	await settle();
	const controller = fake.commentControllers[0];
	const text = (body) => (typeof body === "string" ? body : body.value);
	const shown = () => controller.threads.filter((t) => !t.disposed).map((t) => t.comments.map((c) => text(c.body)));
	const find = (id) => controller.threads.filter((t) => !t.disposed).flatMap((t) => t.comments).find((c) => c.prComment.id === id);
	return { fake, vscode, uri, github, controller, shown, find, load };
}

(async () => {
	const one = { id: "PR7", pendingReview: "R1", viewer: { login: "me" }, threads: [thread("T1", 1, pending("C1", "first"))] };
	const add = async (at) => {
		const box = at.controller.createCommentThread(at.uri, new at.vscode.Range(1, 0, 1, 0), []);
		await at.fake.run("reviewComments.text.addReviewComment", { thread: box, text: "new" });
		await settle();
	};
	{
		const at = await boxes(one);
		// Added, and drawn from GitHub's answer; the load after it doesn't come
		at.github.fail = true;
		await add(at);
		const added = at.shown();
		at.github.fail = false;
		await at.fake.run("reviewComments.text.delete", at.find("C2"));
		await settle();
		check("a comment added and deleted between two loads that say the same goes", [added, at.shown(), at.github.removed], [[["first"], ["new"]], [["first"]], ["C2"]]);
	}
	{
		const at = await boxes(one);
		await add(at);
		check("a comment drawn from GitHub's answer goes when the next load doesn't list it, though it says what the last one did", at.shown(), [["first"]]);
	}
	{
		const at = await boxes(one);
		at.github.fail = true;
		await at.fake.run("reviewComments.text.delete", at.find("C1"));
		await settle();
		check("a deleted comment goes though the comments can't load again", at.shown(), []);
	}
	{
		const at = await boxes(one);
		const comment = at.find("C1");
		await at.fake.run("reviewComments.text.edit", comment);
		at.github.now = { ...one, threads: [] };
		await at.fake.run("reviewComments.text.delete", comment);
		await settle();
		check("a comment deleted while it's being edited goes with its box", at.shown(), []);
	}
	{
		// VS Code writes what the box holds into the comment before any of its
		// buttons run, Cancel included
		const at = await boxes(one);
		const comment = at.find("C1");
		await at.fake.run("reviewComments.text.edit", comment);
		comment.body = "";
		await at.fake.run("reviewComments.text.cancelEdit", comment);
		check("Cancel on an emptied edit shows the comment's own text", at.shown(), [["first"]]);
		const again = at.find("C1");
		await at.fake.run("reviewComments.text.edit", again);
		at.github.now = { ...one, threads: [] };
		await at.load();
		again.body = "";
		await at.fake.run("reviewComments.text.cancelEdit", again);
		check("a comment gone from GitHub while it was being edited goes once the edit is cancelled", at.shown(), []);
	}
	{
		const at = await boxes(one);
		const comment = at.find("C1");
		await at.fake.run("reviewComments.text.edit", comment);
		comment.body = "  ";
		await at.fake.run("reviewComments.text.saveEdit", comment);
		const emptied = [comment.mode === at.vscode.CommentMode.Editing, at.github.edits.length];
		comment.body = "first";
		await at.fake.run("reviewComments.text.saveEdit", comment);
		check("Save on an emptied box sends nothing and keeps it open, and on an unchanged one closes it", [emptied, at.find("C1").mode === at.vscode.CommentMode.Preview, at.github.edits], [[true, 0], true, []]);
	}
	{
		const gone = (id) => new Error(`gh: Could not resolve to a node with the global id of '${id}'.: Could not resolve to a node with the global id of '${id}'.`);
		const removing = async (message) => review.remove(async () => Promise.reject(message), "PRRC_1").then(() => "done", (err) => err.message);
		check(
			"a comment GitHub no longer has counts as deleted; another id or another failure is still an error",
			[await removing(gone("PRRC_1")), /PRRC_2/.test(await removing(gone("PRRC_2"))), await removing(new Error("no network"))],
			["done", true, "no network"],
		);
		review.useNamed([["PRRC_3", { owner: "o", repo: "r", db: 3, pending: false }]]);
		const asked = [];
		const run = (message) => async (args) => {
			asked.push(args.includes("DELETE") ? "rest" : "graphql");
			throw args.includes("DELETE") ? new Error("gh: Not Found (HTTP 404)") : message;
		};
		const ids = await review.remove(run(gone("PRRC_3")), "PRRC_3").then(() => "done", (err) => err.message);
		const refused = await review.remove(run(new Error("gh: no permission")), "PRRC_3").then(() => "done", (err) => err.message);
		check("a posted one REST doesn't find is asked of GraphQL, whose answer counts", [ids, refused, asked], ["done", "gh: no permission", ["rest", "graphql", "rest", "graphql"]]);
	}
	{
		const { githubSource } = require("../../pull-requests/source-github");
		const removing = (err) => githubSource({ run: async () => ({ err, out: "" }), dir: "/repo", repo: "o/r" }).deleteComment("IC_1");
		check(
			"a conversation comment GitHub no longer has counts as deleted too",
			[await removing("Could not resolve to a node with the global id of 'IC_1'."), await removing("no network")],
			[{}, { error: "no network" }],
		);
	}
	check.done();
})();
