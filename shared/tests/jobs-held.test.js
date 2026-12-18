// Checks that a send left by a window that has gone holds its text out of
// its box for a minute at most: one GitHub hasn't answered by then gives the
// text back
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
const { Jobs } = require("../background-jobs");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jobs-held.")));
const jobs = new Jobs(path.join(home, "jobs"));
// A send another window asked for `ago` milliseconds back, still going
function left(name, ago) {
	const dir = path.join(jobs.dir, name);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ module: "send-job", job: "send", key: name, lane: name, repo: home, label: "Your comment", at: Date.now() - ago, waiter: { pid: 999999, start: "gone" }, meta: { key: "acme/shop#9", box: name } }));
}

left("new", 10 * 1000);
left("old", 90 * 1000);
check("a send asked for moments ago holds its text back, and one left unanswered for over a minute gives it back", jobs.metas().map((m) => m.box), ["new"]);
fs.rmSync(home, { recursive: true, force: true });
check.done();
