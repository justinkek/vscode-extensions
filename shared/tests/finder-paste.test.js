// Pasting files copied in Finder: the copy runs without blocking, a long one
// shows progress that can be cancelled, and a file pasted again unchanged
// reuses its copy. Runs on throwaway folders with a stand-in home
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
const { stage, pastedPaths, pasteRoot } = require("../finder-paste");

const check = checker();
const home = fs.mkdtempSync(path.join(os.tmpdir(), "finder-paste-home-"));
const source = fs.mkdtempSync(path.join(os.tmpdir(), "finder-paste-source-"));
const root = pasteRoot(home);
const folders = () => fs.readdirSync(root).filter((n) => n !== "kept.json");
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
	const notes = path.join(source, "notes.txt");
	fs.writeFileSync(notes, "notes");
	const drafts = path.join(source, "drafts");
	fs.mkdirSync(drafts);
	fs.writeFileSync(path.join(drafts, "first.md"), "first");

	const realCpSync = fs.cpSync;
	fs.cpSync = () => {
		throw new Error("blocking copy");
	};
	let typed;
	try {
		const pending = pastedPaths([notes], { home });
		check("a paste hands back its paths later, so the copy doesn't hold up the extensions", pending instanceof Promise, true);
		typed = await pending;
	} catch (err) {
		typed = err.message;
	} finally {
		fs.cpSync = realCpSync;
	}
	const [first] = folders();
	check("and copies the file with no blocking copy", typed, `${path.join(root, first, "notes.txt")} `);

	const again = await stage([notes], { home });
	check("the same file pasted again unchanged reuses its copy", [again, folders().length], [[path.join(root, first, "notes.txt")], 1]);

	const folderCopy = await stage([drafts], { home });
	const folderAgain = await stage([drafts], { home });
	check("so does an unchanged folder", folderAgain, folderCopy);
	fs.writeFileSync(path.join(drafts, "second.md"), "second");
	const folderChanged = await stage([drafts], { home });
	check("a folder with a file added since is copied afresh", folderChanged[0] !== folderCopy[0] && fs.existsSync(path.join(folderChanged[0], "second.md")), true);

	fs.writeFileSync(notes, "notes, longer now");
	const changed = await stage([notes], { home });
	check("a file changed since is copied afresh, with what it holds now", [changed[0] !== again[0], fs.readFileSync(changed[0], "utf8")], [true, "notes, longer now"]);

	const old = path.join(root, first);
	const weekAgo = new Date(Date.now() - 8 * 86400000);
	fs.utimesSync(old, weekAgo, weekAgo);
	await stage([path.join(drafts, "first.md")], { home });
	check("the week's clean-up still removes copies over a week old", fs.existsSync(old), false);

	const slowCopy = async (from, to) => {
		await pause(30);
		await fs.promises.copyFile(from, to);
	};
	const many = path.join(source, "many");
	fs.mkdirSync(many);
	for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(many, `part-${i}.txt`), "x".repeat(100));

	const shown = [];
	const reports = [];
	const withProgress = (task) => (shown.push(true), task({ report: (r) => reports.push(r) }, { onCancellationRequested() {} }));
	await stage([many], { home, withProgress, progressAfter: 0, copyFile: slowCopy });
	check("a copy still running shows its progress", [shown.length, reports.at(-1) && reports.at(-1).message], [1, "100%"]);

	fs.writeFileSync(path.join(many, "part-6.txt"), "x");
	const quick = [];
	await stage([many], { home, withProgress: (task) => (quick.push(true), task({ report() {} }, { onCancellationRequested() {} })) });
	check("a quick copy shows none", quick.length, 0);

	fs.writeFileSync(path.join(many, "part-7.txt"), "x");
	const before = folders();
	let cancel;
	const cancelling = (task) => {
		const run = task({ report() {} }, { onCancellationRequested: (fn) => (cancel = fn) });
		cancel();
		return run;
	};
	let refused;
	try {
		await stage([many], { home, withProgress: cancelling, progressAfter: 0, copyFile: slowCopy });
	} catch (err) {
		refused = err;
	}
	check("cancelling stops the copy and says it was cancelled", !!(refused && refused.cancelled), true);
	check("and leaves no half copy behind", folders().sort(), before.sort());

	fs.rmSync(home, { recursive: true, force: true });
	fs.rmSync(source, { recursive: true, force: true });
	check.done();
})();
