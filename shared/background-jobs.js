// Work of several steps run in a process of its own, so a window reloading,
// switching folder or closing never stops it between two steps. Each job is a
// folder in the extension's own storage:
//
//   job.json       what to run, for which repository, and the window that asked
//   params.json    { params, copy }: what it's run with, and the text to give
//                  back should it fail; gone once it has ended well
//   file-<name>    a file it's given, gone once it has ended
//   started.json   the process started for it
//   runner.json    that process, once it runs
//   state.json     what the job keeps for cleaning up, should it be killed
//   progress.json  what it last said it was doing
//   result.json    { value }, or { error }; there once the job has ended
//   log            what it printed
//
// A job is a module and one of its functions, (params, { progress, keep }),
// with no need of vscode. The function may have recover(params, state), run
// when the process was killed midway, which cleans up and says what it did,
// or gives { done } when the work had finished, saying what it changed;
// and unseen(value, params), what to tell the next window about an answer
// nobody waited for: a text, or { text, copy } to offer copying `copy`. With
// failed(value), an answer may be a failure too. Jobs in one lane never run at
// once. A `secret` goes to the process through its stdin and into no file.
// Everything here is readable by you alone.
const childProcess = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { git } = require("./git");

const POLL_MS = 100;
const WATCH_MS = 1000;
// How often a window with no job to wait for looks again, its folder's watch
// aside
const IDLE_MS = 60 * 60 * 1000;
// ...or every so often when its folder can't be watched
const UNWATCHED_MS = 10 * 1000;
// How long the folder is quiet before a change to it is looked at
const SETTLE_MS = 200;
// How long a result nobody came back for is kept
const KEEP_MS = 14 * 24 * 3600 * 1000;
// How long a job may take to start, and a guard may be held
const START_MS = 10000;
// How many times a killed job's cleanup is tried
const RECOVERIES = 2;
// How long a send left by a window that has gone holds its text out of its box
const HOLD_MS = 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readJson = (file) => {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
};
// Written whole or not at all, as another process may read it any moment
function writeJson(file, value) {
	const temporary = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}`;
	fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
	fs.renameSync(temporary, file);
}
// How long ago a file changed, Infinity with none
const age = (file) => {
	try {
		return Date.now() - fs.statSync(file).mtimeMs;
	} catch {
		return Infinity;
	}
};

// When a process started, which tells it from a later one given its number.
// In UTC, as the Mac's time zone may change while a window is open
const startOf = (pid) =>
	new Promise((resolve) => childProcess.execFile("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }, (err, out) => resolve(err ? "" : String(out).trim())));
let mine;
const startHere = () => (mine = mine || startOf(process.pid));
// Two windows' jobs are the same only when gh is signed in as the same account
const account = () => ["GH_TOKEN", "GITHUB_TOKEN", "GH_HOST", "GH_CONFIG_DIR"].map((name) => process.env[name] || "");
const keyOf = (module, job, params) => crypto.createHash("sha1").update(JSON.stringify([module, job, params, account()])).digest("hex");
// Whether a process is there, or with its number negative, its process group
const signalled = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return err.code === "EPERM";
	}
};
async function alive({ pid, start } = {}) {
	if (!pid || !signalled(pid)) return false;
	const now = await startOf(pid);
	return !!now && (!start || now === start);
}

// The job in this process
const runHere = (module, job, params, { progress = () => {} } = {}) => require(module)[job](params, { progress, keep: () => {} });
// Set by the tests, whose stand-ins no other process has: work given as
// `inline` too is done that way
const INLINE = Symbol.for("dotfiles.shared.jobsInline");

function answer(result) {
	if (!result.error) return result.value;
	const { message, ...fields } = result.error;
	throw Object.assign(new Error(message), fields);
}

// What a job nobody waited for says in the next window, or nothing
function tell(job, result) {
	const { error, unseen } = result || {};
	if (!error) return unseen;
	if (error.conflicted && error.conflicted.length) return `${job.label} conflicts in ${error.conflicted.join(", ")}, so it was undone. Nothing was changed.`;
	return error.stopped ? `${job.label}: ${error.message}` : `${job.label} failed: ${error.message}`;
}

// The git folder of each folder asked about
const commons = new Map();

class Jobs {
	// No folder to keep them in runs every job here
	constructor(dir) {
		this.dir = dir;
	}
	get lanes() {
		return path.join(this.dir, "lanes");
	}
	file(id, name) {
		return path.join(this.dir, id, name);
	}
	read(id, name) {
		return readJson(this.file(id, name));
	}
	has(id, name) {
		return fs.existsSync(this.file(id, name));
	}
	files(id) {
		try {
			return fs.readdirSync(path.join(this.dir, id));
		} catch {
			return [];
		}
	}
	ids() {
		return this.files("").filter((name) => name !== "lanes");
	}
	writable() {
		try {
			if (!this.dir) return false;
			fs.mkdirSync(this.lanes, { recursive: true, mode: 0o700 });
			fs.chmodSync(this.dir, 0o700);
			fs.accessSync(this.lanes, fs.constants.W_OK);
			return true;
		} catch {
			return false;
		}
	}
	// Whether work given as `inline` is done here
	inlined() {
		return !!globalThis[INLINE] || !this.writable();
	}
	// The git folder every worktree of a repository shares
	async common(dir) {
		if (!commons.has(dir)) {
			const found = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { quiet: true });
			if (!found) return dir;
			commons.set(dir, found);
		}
		return commons.get(dir);
	}

	// Runs module's job and resolves its value, or rejects with its error.
	// While another job has the lane: with `join` this shares the answer of
	// one just like it, and waits its turn behind any other; without, it
	// rejects with an error marked `busy`. `report` false keeps an answer
	// nobody waited for from being told. `meta` is for watch's settle; `brief`
	// drops the value of one nobody waits for; `inline` does the work here.
	async run({ module, job, params, lane, repo, label, join = false, report = true, progress = () => {}, files = {}, secret = "", copy = "", meta, brief = false, inline, poll = POLL_MS }) {
		if (inline ? this.inlined() : !this.writable()) return inline ? inline() : runHere(module, job, params, { progress });
		const key = keyOf(module, job, params);
		const waiter = { pid: process.pid, start: await startHere() };
		const id = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
		const spec = { module, job, key, lane, repo: await this.common(repo), label, report, at: Date.now(), waiter, meta, brief };
		try {
			for (;;) {
				fs.mkdirSync(path.join(this.dir, id), { recursive: true, mode: 0o700 });
				if (!this.has(id, "job.json")) {
					writeJson(this.file(id, "params.json"), { params, copy });
					for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(this.file(id, `file-${name}`), bytes, { mode: 0o600 });
					writeJson(this.file(id, "job.json"), spec);
				}
				if (await this.take(lane, id)) break;
				const held = readJson(this.laneFile(lane));
				const other = held && this.read(held.id, "job.json");
				if (!other) {
					await sleep(POLL_MS);
					continue;
				}
				if (!join) throw Object.assign(new Error(`${other.label} is still running. Wait for it to finish, then try again.`), { busy: true });
				const same = other.key === key;
				if (same && this.has(held.id, "job.json")) fs.mkdirSync(this.file(held.id, `shared-${id}`), { recursive: true });
				const shared = await this.wait(held.id, same ? progress : () => {}, poll);
				if (same && shared) return answer(shared);
			}
			this.start(id, "run", secret);
			const result = await this.wait(id, progress, poll);
			// No process could be started for it: done in this window instead,
			// when it needs nothing only that process is given
			if (result && result.error && result.error.unstarted && (inline || (!secret && !Object.keys(files).length)))
				return inline ? await inline() : await runHere(module, job, params, { progress });
			// A window sharing it reads the answer before its folder goes
			if (this.files(id).some((name) => name.startsWith("shared-"))) await sleep(3 * POLL_MS);
			if (!result) throw Object.assign(new Error("it stopped before it finished."), { stopped: true });
			return answer(result);
		} finally {
			this.discard(id, lane);
		}
	}

	laneFile(lane) {
		return path.join(this.lanes, crypto.createHash("sha1").update(lane).digest("hex"));
	}
	// Takes the lane for the job; false while a job that hasn't ended has it
	async take(lane, id) {
		const file = this.laneFile(lane);
		const claim = () => {
			const ready = `${file}.${id}`;
			fs.writeFileSync(ready, JSON.stringify({ id }));
			try {
				fs.linkSync(ready, file);
				return true;
			} catch (err) {
				if (err.code !== "EEXIST") throw err;
				return false;
			} finally {
				fs.rmSync(ready, { force: true });
			}
		};
		if (claim()) return true;
		const held = readJson(file);
		if (held && !(await this.ended(held.id))) return false;
		this.leave(lane, held && held.id);
		return claim();
	}
	// Gives up the lane, only while that job is the one that has it
	leave(lane, id) {
		const file = this.laneFile(lane);
		exclusively(file, () => {
			const held = readJson(file);
			if (!held || held.id === id) fs.rmSync(file, { force: true });
		});
	}

	// `how` is "run", or "recover" after a run that was killed
	start(id, how = "run", secret = "") {
		const log = fs.openSync(this.file(id, "log"), "a", 0o600);
		// The process couldn't be started, said at once or a moment later
		const unstarted = (err) => this.has(id, "job.json") && writeJson(this.file(id, "result.json"), { error: { message: err.message, unstarted: true } });
		try {
			const child = childProcess.spawn(process.execPath, [path.join(__dirname, "job-runner.js"), path.join(this.dir, id), how, process.env.ELECTRON_RUN_AS_NODE || ""], {
				// Its own process group, so nothing that ends the window reaches it
				detached: true,
				stdio: [secret ? "pipe" : "ignore", log, log],
				env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
			});
			child.on("error", unstarted);
			if (child.stdin) child.stdin.on("error", () => {}).end(secret);
			if (child.pid) writeJson(this.file(id, "started.json"), { pid: child.pid, how });
			child.unref();
		} catch (err) {
			unstarted(err);
		} finally {
			fs.closeSync(log);
		}
	}

	// Whether the job has ended, cleanup included. One whose process was
	// killed has its cleanup started here
	async ended(id) {
		const over = () => this.has(id, "result.json") || !this.has(id, "job.json");
		if (over()) return true;
		let started = this.read(id, "started.json");
		const runner = this.read(id, "runner.json");
		// Its window was killed before it could note the process it started
		if (!started && runner) writeJson(this.file(id, "started.json"), (started = { pid: runner.pid, how: runner.how }));
		if (!started) {
			// Waiting its turn, for as long as its window is there
			const job = this.read(id, "job.json");
			if (job && (await alive(job.waiter))) return false;
			// `log` is made just before the process, which may still be starting
			if (age(this.file(id, "log")) < START_MS) return false;
			if (!over()) writeJson(this.file(id, "result.json"), { error: { message: "it never started.", stopped: true } });
			return true;
		}
		if (!runner || runner.how !== started.how || runner.pid !== started.pid) {
			if (signalled(started.pid) || age(this.file(id, "started.json")) < START_MS) return false;
		} else if ((await alive(runner)) || signalled(-runner.pid)) {
			// git it started may outlive it, in its process group
			return false;
		}
		if (over()) return true;
		exclusively(this.file(id, "recovering"), () => {
			if (over() || (this.read(id, "started.json") || {}).pid !== started.pid) return;
			const tries = (this.read(id, "tries.json") || 0) + 1;
			if (tries > RECOVERIES) return writeJson(this.file(id, "result.json"), { error: { message: "it stopped before it finished.", stopped: true } });
			writeJson(this.file(id, "tries.json"), tries);
			this.start(id, "recover");
		});
		return over();
	}

	// The job's result once it has ended, or nothing when another window took
	// its folder away
	async wait(id, progress, poll = POLL_MS) {
		let checked = Date.now();
		let said;
		for (;;) {
			const result = this.read(id, "result.json");
			if (result) return result;
			if (!this.has(id, "job.json")) return undefined;
			const now = this.read(id, "progress.json");
			if (now && now.message !== said) progress((said = now.message));
			if (Date.now() - checked >= 10 * POLL_MS) {
				await this.ended(id);
				checked = Date.now();
			}
			await sleep(poll);
		}
	}

	discard(id, lane) {
		fs.rmSync(path.join(this.dir, id), { recursive: true, force: true, maxRetries: 3 });
		this.leave(lane, id);
	}

	// The metas of the jobs an earlier or another window asked for, still here
	// and asked for within HOLD_MS: one GitHub hasn't answered by then gives
	// its text back, and is still told when it ends
	metas() {
		return this.ids()
			.map((id) => this.read(id, "job.json"))
			.filter((job) => job && job.meta && job.waiter.pid !== process.pid && Date.now() - job.at < HOLD_MS)
			.map((job) => job.meta);
	}

	// Says what came of each job of these folders' repositories whose window
	// is gone, once, through show(text, copy). One still running is waited for,
	// and a job another window starts later is noticed as its folder appears,
	// so a window already open hears of it when that window closes. Old
	// results are cleared away. settle(meta, failed) comes first, and when it
	// says it gave the text back, none is offered; done() follows each one
	// told. { first, dispose }: `first` is the first look.
	watch(folders, show, settle = () => false, done = () => {}) {
		let stopped = false;
		let timer;
		let looking;
		let again = false;
		let watcher;
		// One look at a time; one asked for meanwhile follows it
		const soon = () => {
			if (stopped) return;
			if (looking) return void (again = true);
			clearTimeout(timer);
			looking = look()
				.catch(() => {})
				.finally(() => {
					looking = undefined;
					if (again) (again = false), soon();
				});
		};
		const listen = () => {
			if (watcher || stopped || !this.writable()) return;
			try {
				let quiet;
				watcher = fs.watch(this.dir, () => (clearTimeout(quiet), (quiet = setTimeout(soon, SETTLE_MS))));
				watcher.on("error", () => {});
				if (watcher.unref) watcher.unref();
			} catch {
				watcher = undefined;
			}
		};
		const look = async () => {
			if (!this.dir) return;
			listen();
			const commons = await Promise.all(folders.map((dir) => this.common(dir)));
			let waiting = false;
			for (const id of this.ids()) {
				const job = this.read(id, "job.json");
				if (!job) {
					if (age(path.join(this.dir, id)) > START_MS) fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
					continue;
				}
				const mine = commons.includes(job.repo);
				if (!mine && Date.now() - job.at < KEEP_MS) continue;
				// This window hears of its own jobs as it waits for them
				if (job.waiter && job.waiter.pid === process.pid) continue;
				if ((await alive(job.waiter)) || !(await this.ended(id))) {
					waiting = waiting || mine;
					continue;
				}
				if (stopped) return;
				// Only one window says it
				const claimed = this.file(id, "told");
				try {
					fs.mkdirSync(claimed);
				} catch {
					if (age(claimed) > START_MS) this.discard(id, job.lane);
					continue;
				}
				const result = this.read(id, "result.json");
				const said = mine && job.report && tell(job, result);
				const failed = !!(result && (result.error || result.failed));
				const { copy } = (failed && this.read(id, "params.json")) || {};
				// Gone before it's settled, so its draft is no longer held back
				this.discard(id, job.lane);
				const back = mine && job.meta && settle(job.meta, failed);
				const { text, copy: offered } = said && typeof said === "object" ? said : { text: said };
				if (text) show(text, back ? undefined : offered || copy || undefined);
				if (mine) done(job);
			}
			if (stopped) return;
			// A job still going is looked at again; with none, the folder's
			// watch says when one starts, and an hourly look covers a watch lost
			timer = setTimeout(soon, waiting ? WATCH_MS : watcher ? IDLE_MS : UNWATCHED_MS);
			if (timer.unref) timer.unref();
		};
		soon();
		const first = looking;
		return { first, dispose: () => ((stopped = true), clearTimeout(timer), watcher && watcher.close()) };
	}
}

// Runs `act` in one process at a time, and not at all while another is at it
function exclusively(file, act) {
	const guard = `${file}.guard`;
	const held = age(guard);
	if (held !== Infinity && held > START_MS) fs.rmSync(guard, { recursive: true, force: true });
	try {
		fs.mkdirSync(guard);
	} catch {
		return;
	}
	try {
		act();
	} finally {
		fs.rmSync(guard, { recursive: true, force: true });
	}
}

// The jobs an extension runs, kept in its own storage folder
const jobsOf = (context) => new Jobs(context && context.globalStorageUri ? path.join(context.globalStorageUri.fsPath, "jobs") : "");

// This window's word on the jobs an earlier one left
// done(job) follows each job of this window's folders that ended without it.
function watchJobs(vscode, context, jobs, settle, done) {
	const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath);
	const show = async (text, copy) => {
		if (!copy) return void vscode.window.showWarningMessage(text);
		const label = /^!?\[[^\n]*\]\(https:[^\s)]+\)$/.test(copy) ? "Copy Link" : "Copy Text";
		if ((await vscode.window.showWarningMessage(text, label)) === label) await vscode.env.clipboard.writeText(copy);
	};
	if (folders.length) context.subscriptions.push(jobs.watch(folders, show, settle, done));
}

module.exports = { Jobs, jobsOf, watchJobs, readJson, writeJson, startOf, signalled, INLINE };
