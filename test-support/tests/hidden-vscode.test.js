const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { userDataFolder, removeFolder, stopper, stopBackgrounds, SOCKET, SOCKET_LIMIT } = require("../hidden-vscode");

let failed = 0;
function check(name, actual, expected) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (!ok) failed++;
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `\n  expected ${JSON.stringify(expected)}\n  got      ${JSON.stringify(actual)}`}`);
}

const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "hv-test-"));
const long = path.join(base, "a-folder-name-long-enough-to-push-the-socket-path-past-the-limit-".repeat(2));
fs.mkdirSync(long, { recursive: true });

const made = userDataFolder([long, fs.realpathSync(os.tmpdir()), "/tmp"]);
check("a long root is skipped for one that keeps the socket path short", [made.startsWith(long), path.join(made, SOCKET).length <= SOCKET_LIMIT], [false, true]);
check("the long root keeps no folder", fs.readdirSync(long), []);
fs.rmSync(made, { recursive: true, force: true });

let message = "";
try {
	userDataFolder([long]);
} catch (e) {
	message = e.message;
}
check("with only long roots it says why", message.includes("socket path") && message.includes(long), true);

const locked = path.join(base, "locked");
fs.mkdirSync(path.join(locked, "inside"), { recursive: true });
fs.writeFileSync(path.join(locked, "inside", "file"), "x");
fs.chmodSync(locked, 0o500);
let threw = false;
try {
	removeFolder(path.join(locked, "inside"));
} catch {
	threw = true;
}
check("a folder that can't be removed doesn't throw", threw, false);
fs.chmodSync(locked, 0o700);
// A kept profile is no folder of stop()'s to remove
const kept = userDataFolder();
removeFolder(undefined);
check("with no folder named, nothing is removed", fs.existsSync(kept), true);
fs.rmSync(kept, { recursive: true, force: true });

(async () => {
	// A process that keeps writing files into its folder, and a child of its
	// own that does too, as VS Code's helpers do into its profile
	const busy = path.join(base, "busy");
	fs.mkdirSync(busy);
	const writer = `const fs=require("fs");let i=0;setInterval(()=>{try{fs.writeFileSync(process.argv[1]+"/"+process.argv[2]+i++,"x")}catch{}},1)`;
	const child = spawn(process.execPath, ["-e", `${writer};require("child_process").spawn(process.execPath,["-e",${JSON.stringify(writer)},process.argv[1],"helper"],{stdio:"ignore"})`, busy, "main"], {
		detached: true,
		stdio: "ignore",
	});
	// Each node takes a few hundred milliseconds to start, and the helper starts
	// only once the main one has, so wait for the helper's first file
	const helperWriting = () => fs.readdirSync(busy).some((f) => f.startsWith("helper"));
	for (const started = Date.now(); !helperWriting() && Date.now() - started < 10000; ) await new Promise((resolve) => setTimeout(resolve, 50));
	const before = helperWriting();
	const { stop } = stopper(child, busy);
	let stopThrew = false;
	await stop().catch(() => (stopThrew = true));
	const removed = !fs.existsSync(busy);
	fs.mkdirSync(busy);
	await new Promise((resolve) => setTimeout(resolve, 200));
	check(
		"stop ends the process and the ones it started, then removes the folder they were writing to",
		[before, stopThrew, child.exitCode !== null || child.signalCode !== null, removed, fs.readdirSync(busy)],
		[true, false, true, true, []],
	);
	check("stopping twice waits on the same stop", stop() === stop(), true);

	const keeps = path.join(base, "keeps-running");
	const plain = path.join(base, "plain");
	const broken = path.join(base, "broken");
	for (const folder of [keeps, plain, broken]) fs.mkdirSync(folder);
	const stopped = path.join(base, "stopped");
	fs.writeFileSync(path.join(keeps, "stop-background.js"), `module.exports = { stopBackground: (userData) => require("fs").appendFileSync(${JSON.stringify(stopped)}, userData) };`);
	fs.writeFileSync(path.join(broken, "stop-background.js"), `module.exports = { stopBackground: () => { throw new Error("broken"); } };`);
	stopBackgrounds([broken, plain, keeps], "/profile");
	check("each extension that keeps something running is told to end what the profile started, past one that fails", fs.readFileSync(stopped, "utf8"), "/profile");
	stopBackgrounds(plain, "/profile");
	check("one extension with nothing to end is left alone", fs.readFileSync(stopped, "utf8"), "/profile");

	fs.rmSync(base, { recursive: true, force: true });
	process.exit(failed ? 1 : 0);
})();
