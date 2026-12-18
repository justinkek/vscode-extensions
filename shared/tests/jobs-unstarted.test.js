// Checks that a job whose process can't be started is done in the window
// instead, when it needs nothing only that process is given, and still
// fails when it does
const fs = require("fs");
const os = require("os");
const path = require("path");
const childProcess = require("child_process");
const { EventEmitter } = require("events");
const { checker } = require("../../test-support/fake-vscode");
const { Jobs } = require("../background-jobs");

const check = checker();
// The test stand-ins do work given as `inline` here; these jobs go to a process
delete globalThis[Symbol.for("dotfiles.shared.jobsInline")];
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jobs-unstarted.")));
const module_ = path.join(home, "jobs.js");
fs.writeFileSync(module_, `exports.add = async ({ a, b }) => a + b;`);
const spec = (more = {}) => ({ module: module_, job: "add", params: { a: 2, b: 3 }, lane: "shop", repo: home, label: "Adding", ...more });
const failure = (promise) => promise.then((value) => ({ value }), (err) => ({ error: err.message }));
let stores = 0;
const store = () => new Jobs(path.join(home, `store-${++stores}`));

(async () => {
	const spawn = childProcess.spawn;
	try {
		// The process refused at once, as when too much is given it
		childProcess.spawn = () => {
			throw Object.assign(new Error("spawn E2BIG"), { code: "E2BIG" });
		};
		check("a job whose process can't start is done in the window", await failure(store().run(spec())), { value: 5 });
		check("  and one that would do it here itself does that", await failure(store().run(spec({ inline: async () => "here" }))), { value: "here" });
		check("  but one given a secret only its process gets still fails", await failure(store().run(spec({ secret: "token" }))), { error: "spawn E2BIG" });
		// The process refused a moment later, as when the program is missing
		childProcess.spawn = () => {
			const child = new EventEmitter();
			child.unref = () => {};
			setTimeout(() => child.emit("error", Object.assign(new Error("spawn node ENOENT"), { code: "ENOENT" })), 10);
			return child;
		};
		const jobs = store();
		check("a job whose process fails to start a moment later is done in the window too", await failure(jobs.run(spec())), { value: 5 });
		check("  and leaves nothing behind", [jobs.ids(), fs.readdirSync(jobs.lanes)], [[], []]);
	} finally {
		childProcess.spawn = spawn;
	}
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
