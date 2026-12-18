// VS Code itself, hidden, running an extension under development: the "Code
// Tests" clone page-window.js makes, started with the extension and a test
// runner of its own. Its windows are kept off the screen yet still drawn, so
// they can be captured, and nothing in it can open your browser, Finder or
// another app: each attempt is written to `opened.jsonl` in its folder.
//
//   const hidden = await start({ extension, tests, folder, dir });
//   await hidden.capture("list.png");
//   hidden.opened(); // [{ kind: "openExternal", target: "https://..." }]
//   await hidden.stop();
//
// `tests` is a file exporting `run`, as `--extensionTestsPath` takes; VS Code
// quits when it resolves. `dir` is a folder of the run's own, emptied first.
const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const { spawn, execFileSync } = require("child_process");
const { binary, frontApp, inspect, blockOpening } = require("../markdown-diff/tests/page-window");
const terminals = require("../better-terminal/client");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SETTINGS = {
	"update.mode": "none",
	"security.workspace.trust.enabled": false,
	"workbench.startupEditor": "none",
	"workbench.tips.enabled": false,
	"window.dialogStyle": "custom",
	"window.menuStyle": "custom",
};

const SOCKET = "1.999.999-main.sock";
const SOCKET_LIMIT = 103;
function userDataFolder(roots = ["/tmp", os.tmpdir()]) {
	for (const root of roots) {
		try {
			const made = fs.mkdtempSync(path.join(fs.realpathSync(root), "hv-"));
			if (path.join(made, SOCKET).length <= SOCKET_LIMIT) return made;
			fs.rmSync(made, { recursive: true, force: true });
		} catch {}
	}
	throw new Error(`No folder for VS Code's profile keeps its socket path under ${SOCKET_LIMIT + 1} characters; tried ${roots.join(", ")}`);
}

// A folder removed whatever is still in it, trying again while something is
// still writing there, and never throwing: cleanup can't fail a run
function removeFolder(folder) {
	if (!folder) return;
	try {
		fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
	} catch {}
}

const pidsOf = (command, args) => {
	try {
		return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
			.split("\n")
			.filter(Boolean)
			.map(Number);
	} catch {
		return [];
	}
};

// Better Terminal's background process outlives VS Code on purpose, in a
// process group of its own, so the one a profile started is found by the
// socket it listens on and ended with its shells, then its folder removed.
// Your own VS Code's socket is never touched.
function stopTerminals(userData) {
	const socket = terminals.socketFor(path.join(userData, "User", "globalStorage", "justinkek.better-terminal"));
	if (socket === terminals.SOCKET) return;
	for (const pid of pidsOf("lsof", ["-t", socket])) {
		for (const shell of pidsOf("pgrep", ["-P", String(pid)]))
			for (const target of [-shell, shell])
				try {
					process.kill(target, "SIGKILL");
				} catch {}
		try {
			process.kill(pid, "SIGKILL");
		} catch {}
	}
	removeFolder(path.dirname(socket));
}

// Ending a process started `detached`, with every process it started, then
// its folder once it has exited, so nothing writes there while it goes.
// `stop` waits for the exit; `stopNow` is for process exit, which can't wait.
// `cleanup` runs once it has exited, for what it started outside its group.
function stopper(child, folder, waitMs = 5000, cleanup = () => {}) {
	const exited = new Promise((resolve) => {
		if (child.exitCode !== null || child.signalCode !== null) resolve();
		else child.once("exit", resolve);
	});
	const kill = () => {
		for (const pid of [-child.pid, child.pid])
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
	};
	let stopping;
	const stop = () =>
		(stopping =
			stopping ||
			(async () => {
				kill();
				await Promise.race([exited, sleep(waitMs)]);
				cleanup();
				removeFolder(folder);
			})());
	const stopNow = () => {
		kill();
		cleanup();
		removeFolder(folder);
	};
	return { stop, stopNow };
}

// The gh and git a run's extensions reach. VS Code started from its binary
// takes PATH from your login shell, so a stand-in gh a test put on PATH lost
// to your own; the run turns that off and puts guard-bin first on PATH. Its
// gh runs the test's own gh from a folder the test's env.PATH adds, and
// otherwise refuses. Its git runs the test's own git or the real one, and
// refuses a push, fetch, pull, ls-remote or clone to a remote on the network.
// Each refusal goes to stderr and to refused.log in the run's folder.
const GUARD_BIN = path.join(__dirname, "guard-bin");

function guardEnv({ env = {}, dir }) {
	const own = (process.env.PATH || "").split(":").filter(Boolean);
	const wanted = (env.PATH || process.env.PATH || "").split(":").filter((d) => d && d !== GUARD_BIN);
	const stubs = wanted.filter((d) => !own.includes(d));
	const realGit = [...own, "/usr/bin"]
		.filter((d) => d !== GUARD_BIN)
		.map((d) => path.join(d, "git"))
		.find((file) => {
			try {
				return fs.statSync(file).isFile();
			} catch {
				return false;
			}
		});
	return {
		...process.env,
		...env,
		PATH: [GUARD_BIN, ...wanted].join(":"),
		HIDDEN_VSCODE_STUB_DIRS: stubs.join(":"),
		HIDDEN_VSCODE_REAL_GIT: realGit || "/usr/bin/git",
		HIDDEN_VSCODE_REFUSED: path.join(dir, "refused.log"),
	};
}

function launchArgs({ port, userData, dir, extension, tests, folder }) {
	return [
		`--inspect-brk=${port}`,
		`--user-data-dir=${userData}`,
		`--extensions-dir=${dir}/extensions`,
		"--disable-extensions",
		"--password-store=basic",
		"--use-mock-keychain",
		"--disable-workspace-trust",
		// PATH as the run gives it, not your login shell's
		"--force-disable-user-env",
		// One extension, or several, as for one that adds a view to another's side bar
		...[extension].flat().map((e) => `--extensionDevelopmentPath=${e}`),
		// Without tests, a plain Extension Development Host, which reads the
		// profile's saved state as a reloaded window does
		...(tests ? [`--extensionTestsPath=${tests}`] : []),
		"--new-window",
		...(folder ? [folder] : []),
	];
}

// A port no one is listening on, for the inspector: a fixed one is shared by
// every run going at the same time, and the first to start answers the rest
function freePort() {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});
}

// `port` is the inspector's, a free one when left out.
// `profile`, a folder from userDataFolder(), is a VS Code profile kept
// between runs, as a window reloading into another folder keeps its own; the
// caller removes it, and stop() leaves it.
async function start({ extension, tests, folder, dir, settings = {}, env = {}, port, quitAfterMs = 180000, width = 1000, height = 760, profile }) {
	fs.rmSync(dir, { recursive: true, force: true });
	fs.mkdirSync(dir, { recursive: true });
	if (port === undefined) port = await freePort();
	const userData = profile || userDataFolder();
	fs.mkdirSync(path.join(userData, "User"), { recursive: true });
	fs.writeFileSync(path.join(userData, "User", "settings.json"), JSON.stringify({ ...SETTINGS, ...settings }));
	const record = path.join(dir, "opened.jsonl");
	const before = frontApp();
	const errors = path.join(dir, "stderr.log");
	const child = spawn(binary(), launchArgs({ port, userData, dir, extension, tests, folder }), {
		detached: true,
		stdio: ["ignore", "ignore", fs.openSync(errors, "w")],
		env: guardEnv({ env, dir }),
	});
	child.unref();
	const { stop, stopNow } = stopper(child, profile ? undefined : userData, 5000, profile ? undefined : () => stopTerminals(userData));
	process.on("exit", stopNow);
	let session;
	for (let i = 0; !(session = await inspect(port)); i++) {
		if (i > 200) throw new Error("VS Code's inspector didn't answer: " + fs.readFileSync(errors, "utf8").slice(0, 300));
		await sleep(50);
	}
	const { call, run, events } = session;
	await call("Debugger.enable");
	await call("Runtime.runIfWaitingForDebugger");
	let paused;
	for (let i = 0; !(paused = events.find((e) => e.method === "Debugger.paused")); i++) {
		if (i > 200) throw new Error("VS Code didn't stop at its first line");
		await sleep(50);
	}
	// Held at its first line: links blocked before any window exists, windows
	// see-through, off the screen and out of reach of the mouse and keyboard
	await call("Debugger.evaluateOnCallFrame", {
		callFrameId: paused.params.callFrames[0].callFrameId,
		expression: `globalThis.__electron = import("electron").then((e) => {
			${blockOpening(record)}
			e.app.on("browser-window-created", (_, w) => {
				w.setOpacity(0.01);
				w.webContents.setBackgroundThrottling(false);
				w.setIgnoreMouseEvents(true);
				w.setFocusable(false);
				w.setPosition(-3000, -3000);
				w.show = () => w.showInactive();
				w.focus = () => {};
				w.moveTop = () => {};
			});
			try { e.app.dock.hide(); } catch {}
			setTimeout(() => e.app.exit(0), ${quitAfterMs});
			return e;
		})`,
	});
	await call("Debugger.disable");
	await call("Debugger.resume");
	await run("globalThis.__electron.then(async (e) => { await e.app.whenReady(); return true; })");
	await sleep(300);
	if (before)
		try {
			require("child_process").execFileSync("open", ["-a", before]);
		} catch {}
	// A DevTools command to the first window, as for mouse moves and clicks
	const window = (method, params = {}) =>
		run(`globalThis.__electron.then(async (e) => {
			const w = e.BrowserWindow.getAllWindows().find((x) => !x.isDestroyed());
			const d = w.webContents.debugger;
			if (!d.isAttached()) { d.attach("1.3"); w.setContentSize(${width}, ${height}); await d.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }); }
			return d.sendCommand(${JSON.stringify(method)}, ${JSON.stringify(params)});
		})`);
	const capture = async (file) => {
		if (exited()) throw new Error("VS Code has quit: " + fs.readFileSync(errors, "utf8").slice(-500));
		await window("Runtime.evaluate", { expression: "1" });
		await sleep(600);
		const { data } = await window("Page.captureScreenshot", { format: "png", fromSurface: true });
		fs.writeFileSync(file, Buffer.from(data, "base64"));
	};
	const refused = () => {
		try {
			return fs
				.readFileSync(path.join(dir, "refused.log"), "utf8")
				.split("\n")
				.filter(Boolean);
		} catch {
			return [];
		}
	};
	const opened = () => {
		try {
			return fs
				.readFileSync(record, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line));
		} catch {
			return [];
		}
	};
	function exited() {
		try {
			return process.kill(child.pid, 0), false;
		} catch {
			return true;
		}
	}
	return { window, capture, opened, refused, exited, stop, pid: child.pid, session, userData };
}

module.exports = { start, freePort, guardEnv, launchArgs, GUARD_BIN, userDataFolder, removeFolder, stopper, stopTerminals, SOCKET, SOCKET_LIMIT };
