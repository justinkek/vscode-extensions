// Checks that an export takes its name in Downloads only once it's written,
// never over a file already there, and that what a stopped one left is removed
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "save-export-test."));
const downloads = path.join(root, "home", "Downloads");
const tmp = path.join(root, "tmp");
fs.mkdirSync(downloads, { recursive: true });
fs.mkdirSync(tmp);
process.env.HOME = path.join(root, "home");
process.env.TMPDIR = tmp;
const fake = fakeVscode({ folders: [root] });
load(path.join(__dirname, "..", "..", "pull-requests"), fake.vscode);
const { saveExport } = require("../save-export");

const names = () => fs.readdirSync(downloads).sort();
const read = (name) => {
	try {
		return fs.readFileSync(path.join(downloads, name), "utf8");
	} catch {
		return undefined;
	}
};
const kind = { filters: { PDF: ["pdf"] }, title: "Export as PDF" };
const save = (write, name = "notes.pdf") => saveExport(fake.vscode, { kind, name, folder: root }, write);
const linkSync = fs.linkSync;
const refuse = (code, when = () => true) => {
	fs.linkSync = (from, to) => {
		if (when(from)) throw Object.assign(new Error(code), { code });
		return linkSync(from, to);
	};
};

(async () => {
	let during;
	let finish;
	const first = save(async (file) => {
		during = names();
		await new Promise((resolve) => (finish = resolve));
		fs.writeFileSync(file, "one");
	});
	await new Promise((resolve) => setImmediate(resolve));
	check("while it's written, nothing is in Downloads, so a reload leaves nothing there", during, []);
	fs.writeFileSync(path.join(downloads, "notes.pdf"), "yours");
	finish();
	await first;
	check("a file that took the name meanwhile is kept, and the export numbered", [read("notes.pdf"), read("notes (1).pdf")], ["yours", "one"]);
	check("the temporary folder is removed", fs.readdirSync(tmp), []);

	await Promise.all(["a", "b"].map((text) => save(async (file) => fs.writeFileSync(file, text), "two.pdf")));
	check("two at once each keep their own file", [read("two.pdf"), read("two (1).pdf")].sort(), ["a", "b"]);

	await save(async (file) => fs.writeFileSync(file, "x"), ".docs.pdf");
	check("a name that starts with a dot, which Finder hides, is saved without it", [names().includes("docs.pdf"), names().filter((n) => n.startsWith(".")), fake.messages.at(-1).text], [true, [], "Saved docs.pdf to Downloads"]);

	const was = names();
	await save(async (file) => {
		fs.writeFileSync(file, "half");
		throw new Error("no luck");
	});
	check("a failed one leaves nothing", [names(), fs.readdirSync(tmp), fake.messages.at(-1).text], [was, [], "Export as PDF failed: no luck"]);

	refuse("EXDEV", (from) => from.startsWith(tmp));
	await save(async (file) => fs.writeFileSync(file, "far"), "far.pdf");
	await save(async (file) => fs.writeFileSync(file, "far too"), "far.pdf");
	check("with Downloads on another disk it's still placed, over nothing", [read("far.pdf"), read("far (1).pdf")], ["far", "far too"]);
	refuse("ENOTSUP");
	await save(async (file) => fs.writeFileSync(file, "plain"), "plain.pdf");
	await save(async (file) => fs.writeFileSync(file, "plain too"), "plain.pdf");
	check("and on a disk without links", [read("plain.pdf"), read("plain (1).pdf")], ["plain", "plain too"]);
	check("leaving no hidden copy", names().filter((n) => n.startsWith(".")), []);
	fs.linkSync = linkSync;

	const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
	for (const name of ["save-export-old", "markdown-export-old", "save-export-new", "other-old"]) {
		fs.mkdirSync(path.join(tmp, name));
		if (name.endsWith("old")) fs.utimesSync(path.join(tmp, name), old, old);
	}
	fs.writeFileSync(path.join(downloads, ".save-export-old"), "x");
	fs.utimesSync(path.join(downloads, ".save-export-old"), old, old);
	await save(async (file) => fs.writeFileSync(file, "x"), "last.pdf");
	check("what stopped exports left over a day ago is removed, and nothing else", [fs.readdirSync(tmp).sort(), names().includes(".save-export-old")], [["other-old", "save-export-new"], false]);

	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
