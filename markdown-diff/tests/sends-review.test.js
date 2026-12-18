// Checks that the window knows the pending review its sends, made in processes
// of their own, start: gh is a stand-in on PATH, so nothing reaches GitHub
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
delete globalThis[Symbol.for("dotfiles.shared.jobsInline")];
const { Jobs } = require("../../shared/background-jobs");
const { sendsOf } = require("../../shared/review/sends");
const { ghExec } = require("../../shared/gh");
const review = require("../../shared/review/review");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sends-review.")));
fs.mkdirSync(path.join(home, "bin"));
fs.writeFileSync(
	path.join(home, "bin", "gh"),
	`#!/usr/bin/env node
const name = (process.argv.slice(2).join(" ").match(/(\\w+)\\(\\s*input:/) || [])[1];
require("fs").appendFileSync(process.env.LOG, name + "\\n");
if (process.env.REFUSE === name) process.stderr.write("gh: no"), process.exit(1);
const started = { nodes: [{ pullRequestReview: { id: "R1" } }] };
const data = { addPullRequestReview: { pullRequestReview: { id: "R1" } }, addPullRequestReviewThreadReply: { comment: { id: "C2" } }, addPullRequestReviewThread: { thread: { id: "T2", started } } };
setTimeout(() => process.stdout.write(JSON.stringify({ data })), Number(process.env.WAIT || 0));
`,
	{ mode: 0o755 },
);
const log = path.join(home, "log");
Object.assign(process.env, { PATH: `${path.join(home, "bin")}:${process.env.PATH}`, LOG: log });
const run = Object.assign((args) => ghExec(args, home), { folder: home });
const sends = sendsOf(new Jobs(path.join(home, "storage", "ext", "jobs")), review);
const pr = { owner: "acme", repo: "shop", number: 9 };
const pull = () => ({ id: "PR9", threads: [{ id: "T1", comments: { nodes: [] } }] });
const called = () => fs.readFileSync(log, "utf8").trim().split("\n");

(async () => {
	{
		const state = pull();
		const start = () => sends.reply(run, state, { pr, thread: "T1", body: "Why", start: true }).catch((err) => err.message);
		process.env.REFUSE = "addPullRequestReviewThreadReply";
		const refused = await start();
		delete process.env.REFUSE;
		await start();
		check("a reply refused after its review was started is sent again into that review, not a second one", [refused, called(), state.pendingReview], ["gh: no", ["addPullRequestReview", "addPullRequestReviewThreadReply", "addPullRequestReviewThreadReply"], "R1"]);
	}
	{
		const state = pull();
		process.env.WAIT = "1500";
		const reply = sends.reply(run, state, { pr, thread: "T1", body: "Slow" });
		fs.writeFileSync(log, "");
		for (const end = Date.now() + 10000; Date.now() < end && !called()[0]; ) await new Promise((resolve) => setTimeout(resolve, 20));
		const jobs = path.join(home, "storage", "ext", "jobs");
		const started = fs.readdirSync(jobs).filter((id) => id !== "lanes").map((id) => JSON.parse(fs.readFileSync(path.join(jobs, id, "job.json"), "utf8")).module);
		check("a send is started by the path windows have always named, so two windows on either side of an update share one", started, [fs.realpathSync(path.join(__dirname, "..", "send-job.js"))]);
		process.env.WAIT = "0";
		await sends.addToReview(run, state, { path: "a.md", start: 1, end: 1, side: "RIGHT", body: "Quick" });
		const review = state.pendingReview;
		await reply;
		check("a review started while a reply is still being sent is kept when the reply is done", [review, state.pendingReview], ["R1", "R1"]);
	}
	{
		const state = { ...pull(), pendingReview: "R1" };
		await sends.submit(run, state, "COMMENT", "Done");
		check("a review submitted is no longer pending", state.pendingReview, undefined);
	}
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
