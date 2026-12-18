// Checks that a Checks job log larger than the 16 MB every other gh answer is
// held to still loads through the extension's own runner, and that a log past
// the job log limit comes back as a message saying so; against a stand-in for
// VS Code, with a stand-in gh that prints a log of a given size.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { runCommand } = require("../extension");
const { trackRun } = require("../../shared/github-limit");
const { githubSource } = require("../source-github");

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "job-log-size-"));
	const gh = path.join(dir, "gh");
	fs.writeFileSync(gh, '#!/bin/sh\nhead -c "$LOG_BYTES" /dev/zero | tr "\\000" a\n');
	fs.chmodSync(gh, 0o755);
	const run = trackRun((command, args, cwd, options) => runCommand(command === "gh" ? gh : command, args, cwd, options));
	const source = githubSource({ run, dir, repo: "owner/repo" });
	try {
		process.env.LOG_BYTES = String(17 * 1024 * 1024);
		const big = await source.jobLog(21);
		check("a 17 MB job log loads in full", [big.error, big.log && big.log.length], [undefined, 17 * 1024 * 1024]);
		process.env.LOG_BYTES = String(129 * 1024 * 1024);
		const huge = await source.jobLog(21);
		check("a job log past the limit says it's too large instead of gh's buffer error", [huge.log, /too large to show here/.test(huge.error || "")], [undefined, true]);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
