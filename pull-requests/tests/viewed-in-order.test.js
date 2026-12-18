// Checks that a file ticked, unticked and ticked again while the first tick is
// still being sent ends up as ticked last. gh is a stand-in on PATH
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { checker } = require("../../test-support/fake-vscode");
delete globalThis[Symbol.for("dotfiles.shared.jobsInline")];
const { Jobs } = require("../../shared/background-jobs");
const { inBackground } = require("../sends");
const { githubSource } = require("../source-github");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "viewed-in-order.")));
const log = path.join(home, "log");
fs.mkdirSync(path.join(home, "bin"));
fs.writeFileSync(
	path.join(home, "bin", "gh"),
	`#!/usr/bin/env node
const all = process.argv.slice(2).join(" ");
const named = all.match(/\\w+\\.js/)[0];
setTimeout(() => {
	require("fs").appendFileSync(process.env.LOG, (/unmark/i.test(all) ? "untick " : "tick ") + named + "\\n");
	process.stdout.write('{"data":{}}');
}, named === "b.js" ? 0 : 1000);
`,
	{ mode: 0o755 },
);
Object.assign(process.env, { PATH: `${path.join(home, "bin")}:${process.env.PATH}`, LOG: log });
const run = (command, args, cwd) => new Promise((resolve) => execFile(command, args, { cwd }, (err, out, stderr) => resolve({ err: err && stderr, out })));
const source = inBackground(githubSource({ run, dir: home, repo: "acme/shop" }), new Jobs(path.join(home, "storage", "ext", "jobs")));

(async () => {
	const marks = [true, false, true].map((viewed) => source.setViewedMany("PR9", ["a.js"], viewed));
	await source.setViewedMany("PR9", ["b.js"], true);
	const answers = await Promise.all(marks);
	const marked = fs.readFileSync(log, "utf8").trim().split("\n");
	check("the file's marks are made in order, the last one too", marked.filter((m) => m.endsWith("a.js")), ["tick a.js", "untick a.js", "tick a.js"]);
	check("another file's mark doesn't wait for them", marked[0], "tick b.js");
	check("and none is refused", answers.map((a) => a.refused), [[], [], []]);
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
