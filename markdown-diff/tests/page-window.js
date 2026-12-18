// A hidden window of VS Code's own Electron for the page tests, and the ways
// to drive it. One hidden copy of VS Code serves every run: starting one
// takes the front of the screen for a moment, and the typing with it, so only
// the first run starts it. It lives in COPY, with its process, inspector port
// and VS Code's version in state.json, and quits itself IDLE_MS after the last
// run ends, or RUN_MS after one starts that never ends. It runs from OWN, a
// clone of VS Code under another name, as macOS takes any process of VS
// Code's own app for VS Code, and opening VS Code would only bring the hidden
// copy forward. Runs take turns through the lock folder, each with a window of
// its own.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFileSync } = require("child_process");

const APP = "/Applications/Visual Studio Code.app";
const BINARY = path.join(APP, "Contents/MacOS/Code");
const COPY = path.join(os.homedir(), "Library", "Caches", "dotfiles-page-tests");
const STATE = path.join(COPY, "state.json");
// VS Code cloned under its own name and app id, made again when VS Code
// changes: cloning shares the files on disk, and the clone is signed again for
// this Mac only, as renaming it breaks VS Code's signature. Its short name
// stays "Code", which Electron finds its helper apps by.
const OWN = path.join(COPY, "Code Tests.app");
const OWN_ID = "dev.justinkek.code-tests";
const OWN_STAMP = path.join(COPY, "app-stamp");
const LOCK = path.join(COPY, "lock.pid");
const BREAK = path.join(COPY, "lock.break");
const PORT = 9387;
const IDLE_MS = 15 * 1000;
const RUN_MS = 10 * 60 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const version = () =>
	(fs.readFileSync(path.join(APP, "Contents/Info.plist"), "utf8").match(/CFBundleShortVersionString<\/key>\s*<string>([^<]*)/) ||
		[])[1];
const alive = (pid) => {
	try {
		return process.kill(pid, 0), true;
	} catch {
		return false;
	}
};

// The clone's binary, made when missing or out of date, or VS Code's own when
// it can't be made
function binary() {
	const stamp = `${version()} ${fs.statSync(path.join(APP, "Contents/Info.plist")).mtimeMs}`;
	const own = path.join(OWN, "Contents/MacOS/Code");
	try {
		if (fs.readFileSync(OWN_STAMP, "utf8") === stamp && fs.existsSync(own)) return own;
	} catch {}
	try {
		fs.rmSync(OWN_STAMP, { force: true });
		fs.rmSync(OWN, { recursive: true, force: true });
		execFileSync("cp", ["-c", "-R", APP, OWN]);
		const plist = path.join(OWN, "Contents/Info.plist");
		execFileSync("plutil", ["-replace", "CFBundleIdentifier", "-string", OWN_ID, plist]);
		execFileSync("plutil", ["-replace", "CFBundleDisplayName", "-string", "Code Tests", plist]);
		execFileSync("codesign", ["--force", "--deep", "--sign", "-", OWN], { stdio: "ignore" });
		fs.writeFileSync(OWN_STAMP, stamp);
		return own;
	} catch (err) {
		console.warn(
			`page-window: couldn't make ${OWN} (${err.message.split("\n")[0]}), so the tests use VS Code itself, and opening VS Code while they run only shows their hidden copy`,
		);
		return BINARY;
	}
}

// The app in front of the screen, as its .app folder, or undefined
function frontApp() {
	try {
		const asn = execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim();
		return (execFileSync("lsappinfo", ["info", asn], { encoding: "utf8" }).match(/bundle path="([^"]+\.app)"/) || [])[1];
	} catch {
		return undefined;
	}
}

// Code for the copy's first line, with `e` its Electron: every way Electron's
// shell opens a link, a file or a folder in another app writes a line of JSON
// to `record` instead, so nothing a run does reaches your browser or Finder
function blockOpening(record) {
	return `(() => {
		const write = (kind) => (target) => {
			try { process.getBuiltinModule("fs").appendFileSync(${JSON.stringify(record)}, JSON.stringify({ kind, target: String(target), at: new Date().toISOString() }) + "\\n"); } catch {}
		};
		const stand = {
			openExternal: async (url) => { write("openExternal")(url); },
			openPath: async (target) => { write("openPath")(target); return ""; },
			showItemInFolder: (target) => { write("showItemInFolder")(target); },
		};
		for (const [name, value] of Object.entries(stand)) Object.defineProperty(e.shell, name, { value, configurable: true, writable: true });
	})();`;
}

// The process holding the lock, or 0 when none does
function holder() {
	try {
		return Number(fs.readFileSync(LOCK, "utf8")) || 0;
	} catch {
		return 0;
	}
}

// The lock, held by this process; taken from a holder that has died. The lock
// file is linked into place with this process already written in it, so no
// run ever finds it empty and takes it for one a run left behind
async function lock() {
	fs.mkdirSync(COPY, { recursive: true });
	const mine = path.join(COPY, `lock.${process.pid}`);
	fs.writeFileSync(mine, String(process.pid));
	try {
		for (let i = 0; ; i++) {
			try {
				fs.linkSync(mine, LOCK);
				return;
			} catch (err) {
				if (err.code !== "EEXIST") throw err;
			}
			const last = holder();
			if (last && !alive(last)) breakLock(last);
			// Every run takes its turn, each one under its own time limit, so with the
			// whole suite running at once a turn can come several runs later
			if (i > 12000) throw new Error("other page test runs held the lock for 10 minutes");
			await sleep(50);
		}
	} finally {
		fs.rmSync(mine, { force: true });
	}
}
// A dead holder's lock removed by one waiter at a time, and only while it is
// still that holder's, so a waiter that saw it late can't remove the next one
function breakLock(dead) {
	try {
		fs.mkdirSync(BREAK);
	} catch {
		try {
			if (Date.now() - fs.statSync(BREAK).mtimeMs > 10000) fs.rmdirSync(BREAK);
		} catch {}
		return;
	}
	try {
		if (holder() === dead) fs.rmSync(LOCK, { force: true });
	} finally {
		fs.rmdirSync(BREAK);
	}
}
function unlock() {
	try {
		if (holder() === process.pid) fs.rmSync(LOCK, { force: true });
	} catch {}
}

// A session on the copy's inspector, or undefined when nothing answers
async function inspect(port) {
	let target;
	try {
		[target] = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
	} catch {
		return undefined;
	}
	if (!target) return undefined;
	const ws = new WebSocket(target.webSocketDebuggerUrl);
	const opened = await new Promise((r) => ((ws.onopen = () => r(true)), (ws.onerror = () => r(false))));
	if (!opened) return undefined;
	let id = 0;
	const waiting = new Map();
	const events = [];
	ws.onmessage = (m) => {
		const data = JSON.parse(m.data);
		if (data.id && waiting.has(data.id)) waiting.get(data.id)(data), waiting.delete(data.id);
		else events.push(data);
	};
	const call = (method, params = {}) =>
		new Promise((r) => {
			const n = ++id;
			waiting.set(n, r);
			ws.send(JSON.stringify({ id: n, method, params }));
		});
	const run = async (expression) => {
		const out = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
		if (out.error) throw new Error("DevTools refused the call: " + out.error.message);
		if (out.result.exceptionDetails) throw new Error(JSON.stringify(out.result.exceptionDetails).slice(0, 500));
		return out.result.result && out.result.result.value;
	};
	return { ws, call, run, events };
}

// The running copy when it answers and is of this VS Code; else a new one,
// held at its first line while it's told to keep VS Code's windows and Dock
// icon hidden and to quit when no run needs it
async function copy() {
	let state = {};
	try {
		state = JSON.parse(fs.readFileSync(STATE, "utf8"));
	} catch {}
	const bin = binary();
	if (state.pid && alive(state.pid) && state.version === version() && state.binary === bin) {
		const session = await inspect(state.port);
		if (session && (await session.run("!!globalThis.__windows").catch(() => false))) return session;
		if (session) session.ws.close();
	}
	// Any copy left, including one state.json doesn't name, as a run killed
	// while starting it leaves
	try {
		execFileSync("pkill", ["-KILL", "-f", `user-data-dir=${COPY}/user`]);
	} catch {}
	fs.rmSync(path.join(COPY, "user"), { recursive: true, force: true });
	// Its own settings: it neither checks for nor downloads VS Code updates,
	// whose install asks for a password to add a helper tool
	fs.mkdirSync(path.join(COPY, "user", "User"), { recursive: true });
	fs.writeFileSync(path.join(COPY, "user", "User", "settings.json"), JSON.stringify({ "update.mode": "none" }));
	const before = frontApp();
	const errors = path.join(COPY, "stderr.log");
	const child = spawn(
		bin,
		// It keeps no secrets in the login keychain, which would ask for its
		// password: VS Code's own entry there isn't the clone's to read
		[
			`--inspect-brk=${PORT}`,
			`--user-data-dir=${COPY}/user`,
			`--extensions-dir=${COPY}/extensions`,
			"--disable-extensions",
			"--password-store=basic",
			"--use-mock-keychain",
		],
		{ detached: true, stdio: ["ignore", "ignore", fs.openSync(errors, "w")] },
	);
	child.unref();
	// Until it has started it is held at its first line, with no timer to quit,
	// so a run stopped before then ends it on the way out
	const stop = () => {
		try {
			process.kill(child.pid, "SIGKILL");
		} catch {}
	};
	process.on("exit", stop);
	try {
		return await start(child, errors, before);
	} catch (err) {
		stop();
		throw err;
	} finally {
		process.off("exit", stop);
	}
}

// The copy just spawned, held at its first line: told to keep its windows
// hidden and to quit when idle, then let go
async function start(child, errors, before) {
	for (let i = 0; !/Debugger listening/.test(fs.readFileSync(errors, "utf8")); i++) {
		if (i > 200) throw new Error("VS Code's inspector didn't start: " + fs.readFileSync(errors, "utf8").slice(0, 300));
		await sleep(50);
	}
	const session = await inspect(PORT);
	if (!session) throw new Error("VS Code's inspector didn't answer");
	const { call, events } = session;
	await call("Debugger.enable");
	await call("Runtime.runIfWaitingForDebugger");
	let paused;
	for (let i = 0; !(paused = events.find((e) => e.method === "Debugger.paused")); i++) {
		if (i > 100) throw new Error("VS Code didn't stop at its first line");
		await sleep(50);
	}
	await call("Debugger.evaluateOnCallFrame", {
		callFrameId: paused.params.callFrames[0].callFrameId,
		expression: `globalThis.__electron = import("electron").then((e) => {
			${blockOpening(path.join(COPY, "opened.jsonl"))}
			e.app.on("browser-window-created", (_, w) => {
				if (globalThis.__making) return;
				w.hide();
				w.on("show", () => w.hide());
			});
			try { e.app.dock.hide(); } catch {}
			globalThis.__touch = (ms) => {
				clearTimeout(globalThis.__idle);
				globalThis.__idle = setTimeout(() => e.app.exit(0), ms);
			};
			globalThis.__touch(${RUN_MS});
			globalThis.__windows = {};
			return e;
		})`,
	});
	await call("Debugger.disable");
	await call("Debugger.resume");
	// Started, it has the front of the screen, with no window to type in, until
	// the app you were in is brought back
	await session.run("globalThis.__electron.then(async (e) => { await e.app.whenReady(); return true; })");
	await sleep(300);
	if (before)
		try {
			execFileSync("open", ["-a", before]);
		} catch {}
	fs.writeFileSync(STATE, JSON.stringify({ pid: child.pid, port: PORT, version: version(), binary: child.spawnfile }));
	return session;
}

// This run's window in the copy, showing `file`, and the ways to drive it.
// finish closes the window and gives the lock back; the copy stays. `locked`
// is called once the lock is this run's, so a run's own time limit doesn't
// count the time it waited for other runs' turns.
async function launch(file, { locked = () => {} } = {}) {
	await lock();
	locked();
	const own = "r" + process.pid;
	let session;
	let closed = false;
	// A run killed outright, which can't close its window, ends the copy instead,
	// through a shell that waits for this process to go. A run that ended any
	// other way gave the lock back as it went, and the copy may be the next
	// run's by then, so the shell ends it only while the lock still names this
	// run. The copy's folder goes in by the environment, so the shell's own
	// command doesn't match it.
	const watch = spawn(
		"sh",
		[
			"-c",
			`while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done; [ "$(cat "$LOCK" 2>/dev/null)" = ${process.pid} ] && pkill -KILL -f "user-data-dir=$COPY/user"`,
		],
		{ detached: true, stdio: "ignore", env: { ...process.env, COPY, LOCK } },
	);
	watch.unref();
	const finish = async () => {
		if (closed) return;
		closed = true;
		watch.kill();
		if (session) {
			await session
				.run(`(() => { const w = globalThis.__windows["${own}"]; delete globalThis.__windows["${own}"]; if (w && !w.isDestroyed()) w.destroy(); globalThis.__touch(${IDLE_MS}); return true; })()`)
				.catch(() => {});
			session.ws.close();
		}
		unlock();
	};
	// Stopped mid-way, the run still closes its window and gives the lock back
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => finish().then(() => process.exit(1)));
	process.on("exit", unlock);
	try {
		session = await copy();
		// Windows a run left when it was killed outright, each named after its
		// run's process, so a run still going keeps its window
		await session.run(`globalThis.__electron.then(async (e) => {
			await e.app.whenReady();
			globalThis.__touch(${RUN_MS});
			const gone = (k) => { try { return process.kill(Number(k.slice(1)), 0), false; } catch (err) { return err.code !== "EPERM"; } };
			for (const [k, w] of Object.entries(globalThis.__windows)) if (gone(k)) { if (!w.isDestroyed()) w.destroy(); delete globalThis.__windows[k]; }
			globalThis.__making = true;
			const w = new e.BrowserWindow({ show: false, width: 1000, height: 900, webPreferences: { backgroundThrottling: false, partition: "markdown-diff-page-test-${own}-" + Date.now() }, paintWhenInitiallyHidden: true });
			globalThis.__making = false;
			globalThis.__windows["${own}"] = w;
			// The page's own debugger, for mouse moves that update what's hovered
			w.webContents.debugger.attach("1.3");
			return true;
		})`);
	} catch (err) {
		await finish();
		throw err;
	}
	const { run } = session;
	const W = `globalThis.__windows["${own}"]`;
	let loads = 0;
	// Each load a new address, as loading the same one again is refused. The
	// page keeps its focus when another app takes the front of the screen, as a
	// hidden VS Code of a run going alongside does on starting: losing it would
	// blur the box being typed in
	const open = (other = file) =>
		run(
			`${W}.loadFile(${JSON.stringify(other)}, { query: { n: "${++loads}" } }).then(() => ${W}.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true })).then(() => { ${W}.webContents.focus(); return true; })`,
		);
	// The window's inside made that size, as a narrow editor group would be
	const resize = (width, height) => run(`${W}.setContentSize(${width}, ${height}); true`);
	const page = (js) => run(`${W}.webContents.executeJavaScript(${JSON.stringify(`(async () => { ${js} })()`)})`);
	const input = (event) => run(`${W}.webContents.sendInputEvent(${JSON.stringify(event)})`);
	const pointer = (x, y) =>
		run(`${W}.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: ${x}, y: ${y} })`);
	// The wheel turned at a point, down for a positive deltaY
	const wheel = (x, y, deltaY) =>
		run(`${W}.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x: ${x}, y: ${y}, deltaX: 0, deltaY: ${deltaY} })`);
	// A click at a point, pressed and let go as a real mouse button is
	const press = async (x, y) => {
		for (const kind of ["mousePressed", "mouseReleased"])
			await run(`${W}.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "${kind}", x: ${x}, y: ${y}, button: "left", clickCount: 1 })`);
	};
	const rightClick = async (x, y) => {
		for (const kind of ["mousePressed", "mouseReleased"])
			await run(`${W}.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "${kind}", x: ${x}, y: ${y}, button: "right", clickCount: 1 })`);
	};
	// The left button held at one point, moved to another in steps and let go
	const drag = async (fromX, fromY, toX, toY, steps = 5) => {
		const mouse = (kind, x, y, extra = "") =>
			run(`${W}.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "${kind}", x: ${x}, y: ${y}, button: "left"${extra} })`);
		await mouse("mouseMoved", fromX, fromY, ", buttons: 0");
		await mouse("mousePressed", fromX, fromY, ", buttons: 1, clickCount: 1");
		for (let i = 1; i <= steps; i++)
			await mouse("mouseMoved", Math.round(fromX + ((toX - fromX) * i) / steps), Math.round(fromY + ((toY - fromY) * i) / steps), ", buttons: 1");
		await mouse("mouseReleased", toX, toY, ", buttons: 0, clickCount: 1");
	};
	// Something the page made draggable dragged from one point and dropped at
	// another: the page's own dragstart runs as for a real drag, and Chromium
	// hands the drag here instead of starting the system's, which is then
	// dropped at the other point. Gives back whether the drag started at all,
	// as Chromium drops a drag whose source the page took away in its dragstart.
	const dragItem = async (fromX, fromY, toX, toY) => {
		await run(
			`(() => { const w = ${W}; w.__dragged = null; if (!w.__dragWatched) { w.__dragWatched = true; w.webContents.debugger.on("message", (e, method, params) => { if (method === "Input.dragIntercepted") w.__dragged = params.data; }); } return w.webContents.debugger.sendCommand("Input.setInterceptDrags", { enabled: true }).then(() => true); })()`,
		);
		const mouse = (kind, x, y, extra = "") =>
			run(`${W}.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "${kind}", x: ${x}, y: ${y}, button: "left"${extra} })`);
		await mouse("mouseMoved", fromX, fromY, ", buttons: 0");
		await mouse("mousePressed", fromX, fromY, ", buttons: 1, clickCount: 1");
		for (let i = 1; i <= 5; i++) await mouse("mouseMoved", fromX, fromY + i * 4, ", buttons: 1");
		await page("await new Promise((r) => setTimeout(r, 100));");
		const started = await run(`!!${W}.__dragged`);
		if (started)
			for (const type of ["dragEnter", "dragOver", "drop"])
				await run(`${W}.webContents.debugger.sendCommand("Input.dispatchDragEvent", { type: "${type}", x: ${toX}, y: ${toY}, data: ${W}.__dragged })`);
		await mouse("mouseReleased", toX, toY, ", buttons: 0, clickCount: 1");
		await page("await new Promise((r) => setTimeout(r, 100));");
		return started;
	};
	// Two clicks at a point, as a double-click
	const doubleClick = async (x, y) => {
		for (const clickCount of [1, 2])
			for (const kind of ["mousePressed", "mouseReleased"])
				await run(`${W}.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "${kind}", x: ${x}, y: ${y}, button: "left", clickCount: ${clickCount} })`);
	};
	const type = (text) => run(`${W}.webContents.insertText(${JSON.stringify(text)})`);
	// A key pressed: down, its character when it types one, up
	const key = async (keyCode, modifiers = []) => {
		await input({ type: "keyDown", keyCode, modifiers });
		if (keyCode === "Enter" && !modifiers.length) await input({ type: "char", keyCode: "\r", modifiers });
		await input({ type: "keyUp", keyCode, modifiers });
		await page("await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));");
	};
	// A key pressed through the page's debugger, which sends it to the frame
	// with focus, a frame inside the page among them
	const keyIn = async (key, code, modifiers = []) => {
		const bits = modifiers.reduce((n, m) => n | ({ alt: 1, ctrl: 2, meta: 4, shift: 8 }[m] || 0), 0);
		for (const type of ["rawKeyDown", "keyUp"])
			await run(`${W}.webContents.debugger.sendCommand("Input.dispatchKeyEvent", ${JSON.stringify({ type, key, code, modifiers: bits })})`);
		await page("await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));");
	};
	// What the window shows, as a PNG's bytes
	const capture = async () =>
		Buffer.from(await run(`${W}.webContents.capturePage().then((image) => image.toPNG().toString("base64"))`), "base64");
	return { finish, open, resize, page, pointer, wheel, press, rightClick, drag, dragItem, doubleClick, type, key, keyIn, capture };
}

module.exports = { APP, BINARY, launch, binary, frontApp, inspect, blockOpening };
