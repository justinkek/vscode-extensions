// Every hover and details view writes a date and time the one way, "3 Nov
// 2026, 14:06", through shared/ago.js's at()
const fs = require("fs");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();
const extensions = path.join(__dirname, "..", "..");
const sources = (function walk(dir) {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		if (e.name === "node_modules" || e.name === "tests" || e.name === "test-support") return [];
		const full = path.join(dir, e.name);
		return e.isDirectory() ? walk(full) : e.name.endsWith(".js") ? [full] : [];
	});
})(extensions);
const read = (file) => fs.readFileSync(file, "utf8");

check(
	"no extension writes a date and time of its own",
	sources
		.filter((file) => !file.endsWith(path.join("shared", "ago.js")))
		.filter((file) => /toLocale(String|TimeString)\([^)]*(hour|dateStyle|timeStyle)|\)\.toLocaleString\(\)/.test(read(file)))
		.map((file) => path.relative(extensions, file)),
	[],
);

// Loaded with a stand-in for VS Code, which blame.js asks for but these don't use
const Module = require("module");
const load = Module._load;
Module._load = (request, ...rest) => (request === "vscode" ? {} : load(request, ...rest));
const blame = require("../../better-git/blame");
Module._load = load;

const time = new Date(2026, 10, 3, 14, 6).getTime() / 1000;
check(
	"a blame hover gives who and when as every other hover does",
	blame.hoverText({ sha: "a".repeat(40), author: "Ivo Quill", time, summary: "Fix it" }, "Fix it").split("\n\n")[0],
	"**Ivo Quill**, 3 Nov 2026, 14:06",
);
check.done();
