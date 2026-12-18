// Runs background jobs for real, in processes of their own, on jobs written
// for the test and on throwaway repositories. Windows that are gone are child
// processes killed by the test.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const { checker, fakeVscode, fakeContext } = require("../../test-support/fake-vscode");
const { Jobs, watchJobs } = require("../background-jobs");

Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" });
const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "background-jobs.")));
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready, ms = 20000) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) if (ready()) return true;
	return false;
}
const repo = (name) => {
	const dir = path.join(home, name);
	fs.mkdirSync(dir);
	git(dir, "init", "-q", "-b", "main");
	git(dir, "commit", "-q", "--allow-empty", "-m", "first");
	return dir;
};
const shop = repo("shop");
const other = repo("other");

const module_ = path.join(home, "jobs.js");
fs.writeFileSync(
	module_,
	`const fs = require("fs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
exports.add = async ({ a, b }, { progress }) => { progress("adding"); await sleep(400); console.log("printed"); return a + b; };
exports.fail = async () => { throw Object.assign(new Error("no such cart"), { conflicted: ["cart.txt"] }); };
exports.plain = async ({ ms = 1200 }) => { await sleep(ms); throw new Error("no such cart"); };
exports.count = async ({ file, ms }) => { fs.appendFileSync(file, "x"); await sleep(ms); return fs.readFileSync(file, "utf8").length; };
exports.hang = async ({ file }, { keep }) => { keep({ left: "a file" }); fs.writeFileSync(file, String(process.pid)); await sleep(60000); };
exports.hang.recover = async (params, state) => { fs.appendFileSync(params.file + ".recovered", "x"); return "Removed " + state.left + "."; };
exports.after = async ({ file }) => { fs.writeFileSync(file, String(process.pid)); await sleep(60000); };
exports.after.recover = async () => ({ done: "The branch is now at abc1234." });
exports.soft = async () => (await sleep(1200), { state: "failed" });
exports.soft.unseen = (value) => "Couldn't pull: " + value.state;
`,
);
let stores = 0;
const store = () => new Jobs(path.join(home, `store-${++stores}`));
const spec = (job, params = {}, more = {}) => ({ module: module_, job, params, lane: "shop", repo: shop, label: "Reverting 3 commits", ...more });
const failure = (promise) => promise.then(() => "no error", (err) => err);
const left = (jobs) => [jobs.ids(), fs.readdirSync(jobs.lanes)];

// A window that starts the job and is killed `after` it has
async function killedWindow(jobs, given) {
	const child = spawn(process.execPath, ["-e", `const { Jobs } = require(${JSON.stringify(require.resolve("../background-jobs"))}); new Jobs(${JSON.stringify(jobs.dir)}).run(${JSON.stringify(given)}).catch(() => {}); `], { stdio: "ignore", detached: true });
	const running = await until(() => jobs.ids().some((id) => jobs.read(id, "runner.json")));
	process.kill(-child.pid, "SIGKILL");
	await until(() => child.signalCode);
	return running;
}
// What a window on these folders says, once nothing is left to wait for
async function said(jobs, folders, ready = () => false) {
	const texts = [];
	const watch = jobs.watch(folders, (text) => texts.push(text));
	await watch.first;
	await until(() => texts.length || ready(), 8000);
	watch.dispose();
	return texts;
}

(async () => {
	{
		const jobs = store();
		const progress = [];
		check("a job answers its value", await jobs.run(spec("add", { a: 1, b: 2 }, { progress: (m) => progress.push(m) })), 3);
		check("and says what it is doing", progress, ["adding"]);
		const err = await failure(jobs.run(spec("fail")));
		check("a job's error keeps its message and fields", [err.message, err.conflicted], ["no such cart", ["cart.txt"]]);
		check("a job waited for leaves nothing behind", left(jobs), [[], []]);
	}
	{
		const none = new Jobs("");
		check("with no storage folder the job runs here", await none.run(spec("add", { a: 2, b: 2 })), 4);
	}
	{
		const jobs = store();
		const first = jobs.run(spec("count", { file: path.join(home, "busy"), ms: 1500 }));
		await until(() => fs.existsSync(path.join(home, "busy")));
		const err = await failure(new Jobs(jobs.dir).run(spec("count", { file: path.join(home, "busy"), ms: 0 })));
		check("a second window is refused while the first one's job runs", [err.busy, err.message], [true, "Reverting 3 commits is still running. Wait for it to finish, then try again."]);
		check("and the job ran once", [await first, fs.readFileSync(path.join(home, "busy"), "utf8")], [1, "x"]);
		check("another lane isn't held up", await jobs.run(spec("add", { a: 1, b: 1 }, { lane: "other" })), 2);
	}
	{
		const jobs = store();
		const file = path.join(home, "joined");
		const given = spec("count", { file, ms: 1200 }, { join: true });
		const first = jobs.run(given);
		await until(() => fs.existsSync(file));
		const second = new Jobs(jobs.dir).run(given);
		const behind = new Jobs(jobs.dir).run(spec("count", { file, ms: 0 }, { join: true }));
		const answers = await Promise.all([first, second, behind]);
		check("the same job asked for twice is shared, and a different one waits its turn", [answers[0], answers[1], answers[2]], [1, 1, 2]);
	}
	{
		const jobs = store();
		await killedWindow(jobs, spec("plain", { ms: 1500 }));
		const elsewhere = await said(jobs, [other], () => true);
		const both = await Promise.all([said(jobs, [shop], () => !jobs.ids().length), said(new Jobs(jobs.dir), [shop], () => !jobs.ids().length)]);
		check("a window of another repository says nothing of it", elsewhere, []);
		check("the next window of the repository says the failure, once, though the job was still running", both.flat(), ["Reverting 3 commits failed: no such cart"]);
		check("and nothing is left", left(jobs), [[], []]);
		check("nor said again", await said(jobs, [shop], () => true), []);
	}
	{
		const jobs = store();
		await killedWindow(jobs, spec("count", { file: path.join(home, "fine"), ms: 1200 }));
		check("a success nobody waited for is cleared without a word", [await said(jobs, [shop], () => !jobs.ids().length), jobs.ids()], [[], []]);
		await killedWindow(jobs, spec("soft"));
		check("an answer that is a failure is said too", await said(jobs, [shop]), ["Couldn't pull: failed"]);
		await killedWindow(jobs, spec("plain", {}, { report: false }));
		check("unless it wasn't to be reported", [await said(jobs, [shop], () => !jobs.ids().length), jobs.ids()], [[], []]);
	}
	{
		const jobs = store();
		const file = path.join(home, "hang");
		const waiting = failure(jobs.run(spec("hang", { file })));
		await until(() => fs.existsSync(file));
		process.kill(-Number(fs.readFileSync(file, "utf8")), "SIGKILL");
		const err = await waiting;
		check("a job killed midway is cleaned up, and its window told", [err.stopped, err.message, fs.readFileSync(`${file}.recovered`, "utf8")], [true, "it stopped before it finished. Removed a file.", "x"]);
	}
	{
		const jobs = store();
		const file = path.join(home, "after");
		const waiting = failure(jobs.run(spec("after", { file })));
		await until(() => fs.existsSync(file));
		process.kill(-Number(fs.readFileSync(file, "utf8")), "SIGKILL");
		const err = await waiting;
		check("a job killed once its work was done says so, and what changed", [err.stopped, err.message], [true, "it was stopped just after its work was done. The branch is now at abc1234."]);
	}
	{
		const jobs = store();
		const file = path.join(home, "hang2");
		await killedWindow(jobs, spec("hang", { file }));
		await until(() => fs.existsSync(file));
		process.kill(-Number(fs.readFileSync(file, "utf8")), "SIGKILL");
		const err = await failure(jobs.run(spec("add", { a: 1, b: 1 })));
		check("until its cleanup is over, a dead job keeps its lane", err.busy, true);
		check("the next window says a dead job stopped", await said(jobs, [shop]), ["Reverting 3 commits: it stopped before it finished. Removed a file."]);
		check("and the lane is free again", await jobs.run(spec("add", { a: 1, b: 1 })), 2);
	}
	{
		const jobs = store();
		await killedWindow(jobs, spec("plain"));
		await until(() => jobs.ids().every((id) => jobs.has(id, "result.json")));
		const [id] = jobs.ids();
		const job = jobs.read(id, "job.json");
		fs.writeFileSync(jobs.file(id, "job.json"), JSON.stringify({ ...job, at: Date.now() - 15 * 24 * 3600 * 1000 }));
		check("a result two weeks old is cleared by any window, without a word", [await said(jobs, [other], () => true), jobs.ids()], [[], []]);
	}
	{
		const jobs = store();
		await killedWindow(jobs, spec("plain"));
		await until(() => jobs.ids().every((id) => jobs.has(id, "result.json")));
		const fake = fakeVscode({ folders: [shop] });
		const context = fakeContext();
		watchJobs(fake.vscode, context, jobs);
		await until(() => fake.messages.length);
		check("an extension starting shows it as a warning", fake.messages.map((m) => m.text), ["Reverting 3 commits failed: no such cart"]);
		context.subscriptions.forEach((s) => s.dispose());
	}
	{
		const jobs = store();
		const labels = [];
		for (const copy of ["[nit] rename this", "![shot](https://a.test/1.png) looks off", "![shot.png](https://github.com/user-attachments/assets/1)"]) {
			await killedWindow(jobs, spec("plain", {}, { copy }));
			await until(() => jobs.ids().every((id) => jobs.has(id, "result.json")));
			const context = fakeContext();
			const fake = fakeVscode({ folders: [shop] });
			const before = labels.length;
			fake.vscode.window.showWarningMessage = async (text, label) => void labels.push(label);
			watchJobs(fake.vscode, context, jobs);
			await until(() => labels.length > before);
			context.subscriptions.forEach((s) => s.dispose());
		}
		check("text given back is offered as text though it starts with a bracket or an image, and a lone link as a link", labels, ["Copy Text", "Copy Text", "Copy Link"]);
	}
	{
		// A window open since before the Mac's time zone changed
		const jobs = store();
		const zone = process.env.TZ;
		process.env.TZ = "Asia/Singapore";
		const result = path.join(home, "zone-result");
		const code = `const { Jobs } = require(${JSON.stringify(require.resolve("../background-jobs"))}); const fs = require("fs"); new Jobs(${JSON.stringify(jobs.dir)}).run({ ...${JSON.stringify(spec("count", { file: path.join(home, "zone"), ms: 3000 }))}, poll: 1500 }).then((v) => String(v), (err) => err.message).then((said) => fs.writeFileSync(${JSON.stringify(result)}, said));`;
		spawn(process.execPath, ["-e", code], { stdio: "ignore" });
		await until(() => jobs.ids().some((id) => (jobs.read(id, "runner.json") || {}).start));
		process.env.TZ = "Europe/London";
		const watch = jobs.watch([shop], () => {});
		await until(() => fs.existsSync(result));
		watch.dispose();
		if (zone === undefined) delete process.env.TZ;
		else process.env.TZ = zone;
		check("a window open through a change of time zone still gets its answer, with another window there", fs.existsSync(result) && fs.readFileSync(result, "utf8"), "1");
	}
	{
		// A window killed just after it started the process
		const jobs = store();
		const file = path.join(home, "unnoted");
		const code = `const childProcess = require("child_process"); const { spawn } = childProcess; childProcess.spawn = (...args) => (spawn(...args), process.kill(process.pid, "SIGKILL")); const { Jobs } = require(${JSON.stringify(require.resolve("../background-jobs"))}); new Jobs(${JSON.stringify(jobs.dir)}).run(${JSON.stringify(spec("count", { file, ms: 1500 }))});`;
		const child = spawn(process.execPath, ["-e", code], { stdio: "ignore" });
		await until(() => child.signalCode);
		const noted = jobs.ids().some((id) => jobs.has(id, "started.json"));
		const ran = await until(() => fs.existsSync(file));
		const texts = await said(jobs, [shop], () => !jobs.ids().length);
		check("a job whose window was killed as it started runs, and isn't said to have never started", [noted, ran, texts], [false, true, []]);
	}
	{
		const jobs = store();
		const file = path.join(home, "accounts");
		const token = process.env.GH_TOKEN;
		const given = spec("count", { file, ms: 1200 }, { join: true });
		process.env.GH_TOKEN = "account-one";
		const first = jobs.run(given);
		await until(() => fs.existsSync(file));
		process.env.GH_TOKEN = "account-two";
		const second = new Jobs(jobs.dir).run(given);
		await Promise.all([first, second]);
		if (token === undefined) delete process.env.GH_TOKEN;
		else process.env.GH_TOKEN = token;
		check("the same job asked for by two GitHub accounts is run for each", fs.readFileSync(file, "utf8"), "xx");
	}
	{
		// Better Git's rebase, left in progress by a job killed midway
		const { rebase } = require("../../better-git/history-jobs");
		const dir = repo("rebase");
		for (const n of [1, 2]) {
			fs.writeFileSync(path.join(dir, "cart.txt"), `${n}\n`);
			git(dir, "add", "cart.txt");
			git(dir, "commit", "-q", "-m", `c${n}`);
		}
		const head = git(dir, "rev-parse", "HEAD");
		const clash = (editor) => {
			try {
				execFileSync("git", ["-C", dir, "rebase", "-i", "HEAD~2"], { env: { ...process.env, GIT_SEQUENCE_EDITOR: editor, GIT_EDITOR: "true" }, stdio: "pipe" });
			} catch {}
			return fs.existsSync(path.join(dir, ".git", "rebase-merge"));
		};
		const swap = path.join(home, "todo");
		fs.writeFileSync(swap, `pick ${head}\npick ${git(dir, "rev-parse", "HEAD~1")}\n`);
		const yours = clash(`cp ${swap}`);
		await rebase.recover({ root: dir }, {});
		check("a rebase of your own is left alone", [yours, fs.existsSync(path.join(dir, ".git", "rebase-merge"))], [true, true]);
		git(dir, "rebase", "--abort");
		const ours = clash(`put() { cp ${swap} "$1" && touch "$(dirname "$1")/better-git"; }; put`);
		const text = await rebase.recover({ root: dir }, {});
		check("a rebase of Better Git's is undone", [ours, text, git(dir, "rev-parse", "HEAD") === head, fs.existsSync(path.join(dir, ".git", "rebase-merge"))], [true, "It was undone. Nothing was changed.", true, false]);
	}
	{
		// Open Project's worktree, left unfinished by a job killed midway
		const { openBranch } = require("../../open-project/worktree-jobs");
		git(shop, "branch", "topic");
		const tree = path.join(home, "shop.worktrees", "topic");
		git(shop, "worktree", "add", "-q", tree, "topic");
		await openBranch.recover({ main: shop }, { dir: tree });
		check("a finished worktree is kept", fs.existsSync(tree), true);
		fs.writeFileSync(path.join(shop, ".git", "worktrees", "topic", "locked"), "initializing");
		check("an unfinished one is removed", [await openBranch.recover({ main: shop }, { dir: tree }), fs.existsSync(tree)], ["Its unfinished folder, topic, was removed.", false]);
	}
	{
		// Git jobs killed just after their git work: each says what changed
		const { rebase, revert, cherryPick } = require("../../better-git/history-jobs");
		const dir = repo("finished");
		const commit = (name) => {
			fs.writeFileSync(path.join(dir, name), `${name}\n`);
			git(dir, "add", name);
			git(dir, "commit", "-q", "-m", name);
			return git(dir, "rev-parse", "HEAD");
		};
		const short = (sha) => sha.slice(0, 7);
		const first = commit("a.txt");
		commit("b.txt");
		const before = git(dir, "rev-parse", "HEAD");
		git(dir, "commit", "-q", "--amend", "-m", "b reworded");
		const rewritten = git(dir, "rev-parse", "HEAD");
		check(
			"a rebase that had finished says where the branch is now",
			await rebase.recover({ root: dir }, { before }),
			{ done: `The branch was rewritten: it is now at ${short(rewritten)}, and was at ${short(before)}.` },
		);
		check("one that hadn't moved it says nothing more", await rebase.recover({ root: dir }, { before: rewritten }), "");
		git(dir, "revert", "--no-edit", first);
		const reverted = git(dir, "rev-parse", "HEAD");
		check(
			"a revert that had finished says so",
			await revert.recover({ root: dir, shas: [first] }, { before: rewritten }),
			{ done: `The commit was reverted: the branch is now at ${short(reverted)}, and was at ${short(rewritten)}.` },
		);
		git(dir, "branch", "side", first);
		const picked = fs.mkdtempSync(path.join(home, "pick."));
		git(dir, "update-ref", "refs/heads/side", reverted);
		check(
			"a cherry-pick that had moved its branch says so, and cleans up",
			[await cherryPick.recover({ root: dir, branch: "side", shas: [rewritten, reverted] }, { dir: picked, tree: path.join(picked, "tree"), old: first }), fs.existsSync(picked)],
			[{ done: `The 2 commits were put on side: it is now at ${short(reverted)}, and was at ${short(first)}.` }, false],
		);

		// Pull Requests' merge of the base branch
		const { mergeBase } = require("../../pull-requests/merge-job");
		git(dir, "checkout", "-q", "-b", "base", first);
		for (const name of ["c.txt", "d.txt"]) commit(name);
		git(dir, "checkout", "-q", "main");
		const unmerged = git(dir, "rev-parse", "HEAD");
		git(dir, "merge", "--no-commit", "--no-ff", "-q", "base");
		check(
			"a merge stopped before its commit, as in a pre-merge-commit hook, names the files it left staged",
			await mergeBase.recover({ dir, base: "base" }, { before: unmerged }),
			"A merge is left in progress. It left c.txt and d.txt staged. Press Resolve in VS Code to go on, or run git merge --abort to undo it.",
		);
		git(dir, "commit", "-q", "--no-edit");
		const merged = git(dir, "rev-parse", "HEAD");
		check(
			"a merge that had finished says where the branch is now",
			await mergeBase.recover({ dir, base: "base" }, { before: unmerged }),
			{ done: `origin/base was merged: the branch is now at ${short(merged)}, and was at ${short(unmerged)}.` },
		);
		const { catchUpJob } = require("../../pull-requests/catch-up");
		check(
			"a pull that had moved the branch says so",
			await catchUpJob.recover({ dir, branch: "main" }, { before: unmerged }),
			{ done: `main was pulled: it is now at ${short(merged)}, and was at ${short(unmerged)}.` },
		);
		check("one with nothing kept says nothing more", await catchUpJob.recover({ dir, branch: "main" }, {}), "");
	}
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
