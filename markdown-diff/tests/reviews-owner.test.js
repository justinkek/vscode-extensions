// Checks that one owner of the reviews asks GitHub once for everything that
// shows them, tells each of what came, and sends through one place: gh is a
// stand-in
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
const { reviewsOf } = require("../../shared/review/reviews");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "reviews-owner.")));
fs.mkdirSync(path.join(home, "bin"));
const log = path.join(home, "log");
fs.writeFileSync(
	path.join(home, "bin", "gh"),
	`#!/usr/bin/env node
const query = (process.argv.find((a) => a.startsWith("query=")) || "").slice(6);
require("fs").appendFileSync(process.env.LOG, (query.includes("addReaction") ? "addReaction" : query.includes("reviewThreads") ? "threads" : "other") + "\\n");
const thread = { id: "T1", path: "a.md", line: 1, originalLine: 1, diffSide: "RIGHT", isResolved: false, isOutdated: false, comments: { totalCount: 0, nodes: [], pageInfo: {} } };
setTimeout(() => process.stdout.write(JSON.stringify({ data: { viewer: { login: "me" }, addReaction: {}, repository: { pullRequest: { id: "PR9", author: {}, reviews: { nodes: [] }, reviewThreads: { nodes: [thread], pageInfo: {} }, files: { nodes: [], pageInfo: {} } } } } })), 200);
`,
	{ mode: 0o755 },
);
Object.assign(process.env, { PATH: `${path.join(home, "bin")}:${process.env.PATH}`, LOG: log });
const called = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter((name) => name !== "other") : []);

(async () => {
	const storageDir = path.join(home, "storage");
	const own = reviewsOf({ storageDir });
	const pr = { owner: "acme", repo: "shop", number: 9, folder: home };
	const told = { page: [], box: [] };
	own.watchers.add((key, loaded) => told.page.push([key, loaded.threads.length]));
	own.watchers.add((key, loaded) => told.box.push([key, loaded.threads.length]));
	const [page, box] = await Promise.all([own.loadReview(pr, own.runIn(home)), own.loadReview(pr, own.runIn(home))]);
	check("a page and a comment box loading at once ask GitHub once and get the same review", [called(), page === box], [["threads"], true]);
	check("both are told of it once", told, { page: [["acme/shop#9", 1]], box: [["acme/shop#9", 1]] });
	check("what was loaded is what either reads next, without asking", [own.reviewNow(pr) === page, own.savedReview(pr) === page, own.loadedRecently(pr), own.onlySaved(pr), called().length], [true, true, true, false, 1]);
	await own.sends.react(own.runIn(home), "C1", "HEART", true);
	check("a send goes to GitHub in the pull request's folder", called().slice(1), ["addReaction"]);
	await own.cacheWritten();
	const next = reviewsOf({ storageDir });
	check("the next window draws it from disk, marked as only saved", [next.savedReview(pr).threads.length, next.onlySaved(pr), called().length], [1, true, 2]);
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
