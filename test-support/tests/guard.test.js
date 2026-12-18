const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { start, guardEnv, launchArgs, GUARD_BIN } = require("../hidden-vscode");

let failed = 0;
function check(name, actual, expected) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	if (!ok) failed++;
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `\n  expected ${JSON.stringify(expected)}\n  got      ${JSON.stringify(actual)}`}`);
}

const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "hv-guard-"));
const run = (command, args, env, cwd = base) => {
	const answer = spawnSync(command, args, { env, cwd, encoding: "utf8" });
	return { status: answer.status, out: answer.stdout.trim(), err: answer.stderr.trim() };
};

check("VS Code starts with PATH as the run gives it, not the login shell's", launchArgs({ port: 1, userData: "/u", dir: "/d", extension: "/e" }).includes("--force-disable-user-env"), true);

const plainDir = path.join(base, "plain");
fs.mkdirSync(plainDir);
const plain = guardEnv({ env: {}, dir: plainDir });
check("the guard folder comes first on PATH", plain.PATH.split(":")[0], GUARD_BIN);
const refused = run("gh", ["api", "user"], plain);
check(
	"gh with no stub refuses, says so, and records it",
	[refused.status, refused.err, fs.readFileSync(path.join(plainDir, "refused.log"), "utf8").trim()],
	[1, "gh call not stubbed: gh api user", "gh api user"],
);

const stubs = path.join(base, "stubs");
fs.mkdirSync(stubs);
fs.writeFileSync(path.join(stubs, "gh"), '#!/bin/bash\necho "stub $*"\n', { mode: 0o755 });
const stubbed = guardEnv({ env: { PATH: `${stubs}:${process.env.PATH}` }, dir: path.join(base, "stubbed") });
check("gh runs the test's own gh from the folder its PATH adds", run("gh", ["api", "user"], stubbed).out, "stub api user");

const repo = path.join(base, "repo");
run("git", ["init", "-q", "--bare", path.join(base, "origin.git")], process.env);
run("git", ["clone", "-q", path.join(base, "origin.git"), repo], process.env);
const gitEnv = { ...plain, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
run("git", ["-C", repo, "commit", "-q", "--allow-empty", "-m", "one"], gitEnv);
const localPush = run("git", ["-C", repo, "-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/work"], gitEnv);
check("git pushes to a remote on this machine", [localPush.status, localPush.err], [0, ""]);
run("git", ["-C", repo, "remote", "add", "hub", "https://github.com/example/example.git"], gitEnv);
run("git", ["-C", repo, "remote", "add", "ssh", "git@github.com:example/example.git"], gitEnv);
const fetch = run("git", ["-C", repo, "fetch", "hub"], gitEnv);
check("git fetch from a remote on the network is refused", [fetch.status, fetch.err], [1, "git fetch to a real remote refused: https://github.com/example/example.git"]);
check("git push to an ssh remote is refused", run("git", ["-C", repo, "push", "-u", "ssh", "HEAD"], gitEnv).status, 1);
check("git fetch --all is refused when any remote is on the network", run("git", ["-C", repo, "fetch", "--all"], gitEnv).status, 1);
check("git ls-remote of a network address is refused", run("git", ["ls-remote", "https://github.com/example/example"], gitEnv).status, 1);
check("git clone of a network address is refused", run("git", ["clone", "https://github.com/example/example", path.join(base, "nope")], gitEnv).status, 1);
check("every other git command runs the real git", run("git", ["-C", repo, "log", "--format=%s"], gitEnv).out, "one");

(async () => {
	// In real VS Code: the extension host's gh is the guard, whatever PATH the
	// login shell would have given it
	const extension = path.join(base, "extension");
	fs.mkdirSync(extension);
	fs.writeFileSync(path.join(extension, "package.json"), JSON.stringify({ name: "guard-probe", publisher: "test", version: "0.0.1", engines: { vscode: "*" }, main: "./main.js", activationEvents: ["*"] }));
	fs.writeFileSync(path.join(extension, "main.js"), "exports.activate = () => {};");
	const answer = path.join(base, "answer.json");
	const tests = path.join(base, "run.js");
	fs.writeFileSync(
		tests,
		`exports.run = async () => {
			const { spawnSync } = require("child_process");
			const gh = spawnSync("gh", ["api", "user"], { encoding: "utf8" });
			require("fs").writeFileSync(${JSON.stringify(answer)}, JSON.stringify({ status: gh.status, err: (gh.stderr || "").trim(), first: process.env.PATH.split(":")[0] }));
		};`,
	);
	const dir = path.join(base, "run");
	const hidden = await start({ extension, tests, dir, quitAfterMs: 60000 });
	for (const started = Date.now(); !fs.existsSync(answer) && Date.now() - started < 60000; ) await new Promise((resolve) => setTimeout(resolve, 200));
	await hidden.stop();
	let seen = {};
	try {
		seen = JSON.parse(fs.readFileSync(answer, "utf8"));
	} catch {}
	check("in hidden VS Code, gh with no stub reaches the guard, not your gh", [seen.status, seen.err, seen.first], [1, "gh call not stubbed: gh api user", GUARD_BIN]);

	fs.rmSync(base, { recursive: true, force: true });
	process.exit(failed ? 1 : 0);
})();
