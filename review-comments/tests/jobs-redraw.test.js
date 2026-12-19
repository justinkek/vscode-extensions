// Checks that a send an earlier window left, once it has ended, has Review
// Comments load the comments again, so rendered pages and code files show
// what it did, and that several ending together load them once
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jobs-redraw.")));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready, ms = 10000) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) if (ready()) return true;
	return false;
}
// A send left by a window that has gone, already answered
function left(storage, name, result) {
	const dir = path.join(storage, "justinkek.markdown-diff-kek", "jobs", name);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ module: "send-job", job: "send", key: name, lane: `send:${name}`, repo: home, label: "Your reply", report: true, at: Date.now(), waiter: { pid: 999999, start: "gone" } }));
	fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(result));
}

(async () => {
	const storage = fs.mkdtempSync(path.join(home, "storage."));
	left(storage, "1", { value: {} });
	left(storage, "2", { error: { message: "no such thread" } });
	const fake = fakeVscode({ folders: [home] });
	const context = fakeContext({ globalStorage: path.join(storage, "justinkek.review-comments-kek") });
	// Each run of Refresh Comments counted, the command run as registered
	let refreshed = 0;
	const register = fake.vscode.commands.registerCommand;
	fake.vscode.commands.registerCommand = (id, run) => register(id, id === "reviewComments.refreshComments" ? (...args) => (refreshed++, run(...args)) : run);
	load(path.join(__dirname, ".."), fake.vscode).activate(context);
	const refreshes = () => refreshed;
	await until(() => refreshes());
	await sleep(1000);
	check("sends an earlier window left, once ended, load the comments again, once for both", refreshes(), 1);
	check("and the one GitHub refused is told", fake.messages.map((m) => m.text), ["Your reply failed: no such thread"]);
	context.subscriptions.forEach((s) => s.dispose && s.dispose());
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
