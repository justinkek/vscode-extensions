// Checks that a window already open hears what came of a job another window
// starts after it opened, once that window is gone, and that each job it
// tells of is passed on, so comments can be drawn again. Windows that are
// gone are child processes killed by the test.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const { checker, fakeVscode, fakeContext } = require("../../test-support/fake-vscode");
const { Jobs, watchJobs } = require("../background-jobs");

Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jobs-later.")));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready, ms = 20000) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) if (ready()) return true;
	return false;
}
const shop = path.join(home, "shop");
fs.mkdirSync(shop);
execFileSync("git", ["-C", shop, "init", "-q", "-b", "main"]);
const module_ = path.join(home, "jobs.js");
fs.writeFileSync(
	module_,
	`const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
exports.plain = async ({ ms = 1200 }) => { await sleep(ms); throw new Error("no such cart"); };`,
);
const spec = (job, params = {}) => ({ module: module_, job, params, lane: "shop", repo: shop, label: "Your reply" });
let stores = 0;
const store = () => new Jobs(path.join(home, `store-${++stores}`));

// A window that starts the job and is killed once its process runs
async function killedWindow(jobs, given) {
	const child = spawn(process.execPath, ["-e", `const { Jobs } = require(${JSON.stringify(require.resolve("../background-jobs"))}); new Jobs(${JSON.stringify(jobs.dir)}).run(${JSON.stringify(given)}).catch(() => {});`], { stdio: "ignore", detached: true });
	await until(() => jobs.ids().some((id) => jobs.read(id, "runner.json")));
	process.kill(-child.pid, "SIGKILL");
	await until(() => child.signalCode);
}

(async () => {
	{
		const jobs = store();
		const told = [];
		const ended = [];
		const watch = jobs.watch([shop], (text) => told.push(text), undefined, (job) => ended.push(job.label));
		await watch.first;
		// Started after this window's first look, by a window then closed
		await killedWindow(new Jobs(jobs.dir), spec("plain"));
		await until(() => told.length, 15000);
		check("a window already open says what came of a job a window closed since had started", told, ["Your reply failed: no such cart"]);
		check("and passes the job on once told", ended, ["Your reply"]);
		await new Jobs(jobs.dir).run(spec("plain", { ms: 100 })).catch(() => {});
		await sleep(1500);
		check("a job of this window's own is told by its own wait, not again", told.length, 1);
		watch.dispose();
	}
	{
		const jobs = store();
		await killedWindow(jobs, spec("plain", { ms: 100 }));
		await until(() => jobs.ids().every((id) => jobs.has(id, "result.json")));
		const fake = fakeVscode({ folders: [shop] });
		const context = fakeContext();
		const ended = [];
		watchJobs(fake.vscode, context, jobs, undefined, (job) => ended.push(job.label));
		await until(() => ended.length);
		check("an extension starting is passed each job it tells of", [fake.messages.map((m) => m.text), ended], [["Your reply failed: no such cart"], ["Your reply"]]);
		context.subscriptions.forEach((s) => s.dispose());
	}
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
