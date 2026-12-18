// Checks what Since You Viewed Each File shows of a file main and the pull
// request changed the same lines of, once main is merged in, read by real
// git in a repository of its own.
const { execFile, execFileSync, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "viewed-with-main."));
const shop = path.join(root, "shop");
fs.mkdirSync(shop);
const git = (...args) => execFileSync("git", ["-C", shop, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (files) => {
	for (const [name, text] of Object.entries(files)) {
		if (text === undefined) fs.rmSync(path.join(shop, name), { force: true });
		else fs.writeFileSync(path.join(shop, name), text);
	}
};
const commit = () => (git("add", "--all"), git("commit", "--quiet", "--message", "x"), git("rev-parse", "HEAD"));
const latin1 = (text) => Buffer.from(text, "latin1");

// Each file as the branch left main, as the pull request had it when it was
// viewed, as main has it since, and as the merge and what followed left it
const TEXTS = {
	// Only main's changes are new: a new end to the line, and a new line
	"guide.md": ["# Guide\n- Run it alone. Then stop.\n- Last.\n", "# Guide\n- Run it alone. Ask first. Then stop.\n- Last.\n", "# Guide\n- Run it alone. Then stop. To wait, listen.\n- Watch it.\n- Last.\n", "# Guide\n- Run it alone. Ask first. Then stop. To wait, listen.\n- Watch it.\n- Last.\n"],
	// The same, with a new change of the pull request's own
	"notes.md": ["# Notes\n- Run it alone. Then stop.\n- Last.\n", "# Notes\n- Run it alone. Ask first. Then stop.\n- Last.\n", "# Notes\n- Run it alone. Then stop. To wait, listen.\n- Watch it.\n- Last.\n", "# Notes\n- Run it alone. Ask twice. Then stop. To wait, listen.\n- Watch it.\n- Last.\n"],
	// One side put a sentence in right beside the one the other took out
	"before.md": ["- One. Old thing. End.\n", "- One. New idea. Old thing. End.\n", "- One. End. Main's last.\n- Watch it.\n", "- One. New idea. End. Main's last.\n- Watch it.\n"],
	"after.md": ["- One. Old thing. End.\n", "- One. Old thing. New idea. End.\n", "- One. End. Main's last.\n- Watch it.\n", "- One. New idea. End. Main's last.\n- Watch it.\n"],
	"main-before.md": ["- One. Old thing. End.\n", "- One. End.\n", "- One. New idea. Old thing. End. Main's last.\n- Watch it.\n", "- One. New idea. End. Main's last.\n- Watch it.\n"],
	"main-after.md": ["- One. Old thing. End.\n", "- One. End.\n", "- One. Old thing. New idea. End. Main's last.\n- Watch it.\n", "- One. New idea. End. Main's last.\n- Watch it.\n"],
	// The same, then the pull request changed its sentence again
	"edited.md": ["- One. Old thing. End.\n", "- One. New idea. Old thing. End.\n", "- One. End. Main's last.\n- Watch it.\n", "- One. New plan. End. Main's last.\n- Watch it.\n"],
	// The pull request changed words main took out, and kept them
	"reworded.md": ["- One. Old thing. End.\n", "- One. Odd thing. End.\n", "- One. End.\n- Watch it.\n", "- One. Odd thing. End.\n- Watch it.\n"],
	"undone.md": ["- One. Old thing. End.\n", "- One. Odd thing. End.\n", "- One. End.\n- Watch it.\n", "- One. End.\n- Watch it.\n"],
	// Both changed the same word
	"clash.md": ["# Clash\n- Wait one day.\n- Gone.\n- Last.\n", "# Clash\n- Wait two days.\n- Gone.\n- Last.\n", "# Clash\n- Wait three weeks.\n- Watch it.\n- Last.\n", "# Clash\n- Wait four months.\n- Watch it.\n- Last.\n"],
	// Windows line ends, and bytes that aren't UTF-8
	"crlf.md": [latin1("caf\xe9 one. Two.\r\nend\r\n"), latin1("caf\xe9 one. New. Two.\r\nend\r\n"), latin1("caf\xe9 one. Two. Main.\r\nmain\r\nend\r\n"), latin1("caf\xe9 one. Newer. Two. Main.\r\nmain\r\nend\r\n")],
	"added.md": [undefined, "mine\n", "main's\n", "both\n"],
	"gone.md": ["a\nb\n", "a\nmine\n", undefined, "a\nmine too\n"],
	"shared.md": [undefined, "# Both\n- Ask first.\n- Last.\n", "# Both\n- Watch it.\n- Last.\n", "# Both\n- Ask twice.\n- Watch it.\n- Last.\n"],
	"late.md": [undefined, undefined, "late\nb\n", "late\nmine\n"],
	"drop.md": ["a\nb\nc\nd\ne\n", "a\nmine\nc\nd\ne\n", "a\nb\nc\nd\nmain\n", undefined],
	"bytes.bin": ["\0a", "\0b", "\0c", "\0d"],
	"plain.md": ["a\nb\nc\nd\ne\n", "a\nmine\nc\nd\ne\n", "a\nb\nc\nd\nmain\n", "a\nmine too\nc\nd\nmain\n"],
};
const BIG = (line) => "Some line that says something.\n".repeat(40000) + line + Array.from({ length: 20000 }, (_, i) => `Line ${i} of many.\n`).join("");
TEXTS["big.md"] = ["A one. End.\n", "A one. Ask first. End.\n", "A one. End. Main's.\n", "A one. Ask twice. End. Main's.\n"].map(BIG);

// A file moved by the pull request, by main or by both, by its path in each
// of the four copies and its first line there. `from` is the line its diff's
// old side should have, at the path `says`; without one, nothing is new.
const BODY = (line) => line + Array.from({ length: 30 }, (_, i) => `A line of its own, the ${i}th.\n`).join("");
const ONE = ["One. End.\n", "One. Mine. End.\n", "One. End. Main's.\n", "One. Mine too. End. Main's.\n"];
const [KEPT, MERGED] = [[...ONE.slice(0, 3), "One. Mine. End. Main's.\n"], "One. Mine. End. Main's.\n"];
const MOVED = {
	"a file the pull request had moved when you viewed it": { paths: ["a1", "b1", "a1", "b1"], lines: ONE, from: MERGED, says: "b1" },
	"a file the pull request moved since": { paths: ["a2", "a2", "a2", "b2"], lines: ONE, from: MERGED, says: "a2" },
	"a file main moved": { paths: ["a3", "a3", "b3", "b3"], lines: ONE, from: MERGED, says: "b3" },
	"a file both moved to one place": { paths: ["a4", "b4", "b4", "b4"], lines: ONE, from: MERGED, says: "b4" },
	"a file each moved to a place of its own": { paths: ["a5", "b5", "c5", "b5"], lines: ONE, from: MERGED, says: "b5" },
	"a file the pull request had moved": { paths: ["a6", "b6", "a6", "b6"], lines: KEPT },
	"a file main moved and changed": { paths: ["a7", "a7", "b7", "b7"], lines: KEPT },
	"a file main moved, its changes on lines of their own": { paths: ["a8", "a8", "b8", "b8"], lines: ["One.\n", "Mine.\n", "One.\n", "Mine too.\n"], from: "Mine.\n", says: "b8" },
};
// Each has a body no other has, so git can tell them apart
const bodyOf = (paths, line) => BODY(line).replaceAll("its own", `its own ${paths[0]}`);
// The files of one copy, with what the copy before it had and it hasn't
const at = (n, before) => ({
	...Object.fromEntries(Object.values(MOVED).map(({ paths }) => (before === undefined ? [] : [[paths[before], undefined]])).flat()),
	...Object.fromEntries(Object.values(MOVED).map(({ paths, lines }) => [paths[n], bodyOf(paths, lines[n])])),
	...Object.fromEntries(Object.entries(TEXTS).map(([name, texts]) => [name, texts[n]])),
});
const only = (files) => Object.fromEntries(Object.entries(files).filter(([, text]) => text !== undefined));
git("init", "--quiet", "--initial-branch", "main");
write(only(at(0)));
commit();
git("checkout", "--quiet", "-b", "branch");
write(at(1, 0));
const viewed = commit();
git("checkout", "--quiet", "main");
write(at(2, 0));
const fork = commit();
git("checkout", "--quiet", "branch");
git("merge", "--quiet", "--no-commit", "-s", "ours", "main");
write(at(3, 1));
const head = commit();
fs.writeFileSync(path.join(shop, "staged.txt"), "staged\n");
git("add", "staged.txt");

const fake = fakeVscode({ folders: [shop] });
load(path.join(__dirname, ".."), fake.vscode);
fake.vscode.workspace.fs.stat = async (uri) => fs.statSync(uri.fsPath);
const { ThisPullRequest } = require("../this-pull-request");
const run = (command, args) => new Promise((resolve) => execFile(command, args, (err, out, stderr) => resolve({ err: err && (stderr.trim() || err.message), out })));
const names = [...Object.keys(TEXTS), ...Object.values(MOVED).map(({ paths }) => paths[1])];
// GitHub takes a file whose path changed as never viewed
const movedFiles = Object.values(MOVED).map(({ paths }) => ({ path: paths[3], change: "RENAMED", additions: 1, deletions: 1, viewed: paths[3] === paths[1] }));
const globalState = { "pullRequests.sinceLastViewed": true, "pullRequests.viewedAtCommits": { "owner/shop#7": Object.fromEntries(names.map((name) => [name, { oid: viewed, at: "2026-01-01T00:00:00Z" }])) } };
const pr = { number: 7, branch: "branch", title: "One" };
const view = new ThisPullRequest(fakeContext({ globalState, globalStorage: path.join(root, "storage") }), { dir: shop, repo: "owner/shop", shown: pr }, run);
view.key = "owner/shop#7";
// Ticked still, so a file with nothing new isn't shown whole
view.detail = { number: 7, base: "", headOid: head, baseOid: fork, files: [...Object.keys(TEXTS).map((name) => ({ path: name, change: "MODIFIED", additions: 1, deletions: 1, viewed: true })), ...movedFiles] };
view.base = async () => ({ fork, renames: new Map() });
view.askHeavy = async () => true;
const opened = async (name) => {
	const before = fake.executed.length;
	await view.openFile(name);
	const call = fake.executed.slice(before).find((e) => e[0] === "vscode.diff");
	if (!call) return undefined;
	const { ref } = JSON.parse(call[1].query);
	const file = call[1].path.slice(1);
	const bytes = spawnSync("git", ["-C", shop, "show", `${ref}:${file}`], { maxBuffer: 16 * 1024 * 1024 }).stdout;
	return { old: bytes.toString("latin1"), drawn: await view.provideTextDocumentContent(call[1]), ref, file, right: JSON.parse(call[2].query).ref, title: call[3] };
};
const short = viewed.slice(0, 7);
const index = path.join(shop, ".git", "index");

(async () => {
	const before = [fs.readFileSync(index, "latin1"), git("status", "--porcelain"), git("for-each-ref")];
	await view.findSince();
	check("a file whose only new lines are main's isn't among the changed, though both changed one line", [view.changedInRange("guide.md"), await opened("guide.md")], [false, undefined]);
	const notes = await opened("notes.md");
	check(
		"one the pull request changed again opens against what you viewed with main's changes put in",
		[notes.old, notes.drawn, notes.right, notes.title],
		[TEXTS["notes.md"][3].replace("twice", "first"), TEXTS["notes.md"][3].replace("twice", "first"), head, `notes.md (since ${short}, without main's changes)`],
	);
	for (const [name, said] of [
		["before.md", "the pull request put in just before the one main took out"],
		["after.md", "the pull request put in just after the one main took out"],
		["main-before.md", "main put in just before the one the pull request took out"],
		["main-after.md", "main put in just after the one the pull request took out"],
	])
		check(`a sentence ${said} isn't new either`, view.changedInRange(name), false);
	const edited = await opened("edited.md");
	check(
		"but that sentence changed again shows, and nothing else does",
		[edited && edited.old, edited && edited.title],
		[TEXTS["edited.md"][3].replace("plan", "idea"), `edited.md (since ${short}, without main's changes)`],
	);
	check("words the pull request changed that main took out, kept as they were viewed, aren't new", view.changedInRange("reworded.md"), false);
	const undone = await opened("undone.md");
	check("and taken out after all, they show", [undone && undone.old.includes("Odd thing."), undone && undone.right], [true, head]);
	const clash = await opened("clash.md");
	check(
		"where both changed one word, only that line shows, with main's new line and the one it took out left out",
		[clash.old, clash.title],
		["# Clash\n- Wait two days.\n- Watch it.\n- Last.\n", `clash.md (since ${short}, without main's changes, except where both changed the same words)`],
	);
	const crlf = await opened("crlf.md");
	check("Windows line ends and bytes that aren't UTF-8 are kept", crlf.old, "caf\xe9 one. New. Two. Main.\r\nmain\r\nend\r\n");
	const added = (await opened("added.md")) || {};
	check("a file both added, with nothing alike, shows its lines as new", [added.old, added.title], ["mine\n", `added.md (since ${short}, without main's changes, except where both changed the same words)`]);
	const gone = (await opened("gone.md")) || {};
	check("a file main took out and the pull request kept opens from the head it was viewed at, with nothing of main's in it", [gone.ref, gone.title], [viewed, `gone.md (since ${short})`]);
	const shared = (await opened("shared.md")) || {};
	check("a file both added shows only what the pull request changed since", [shared.old, shared.title], [TEXTS["shared.md"][3].replace("twice", "first"), `shared.md (since ${short}, without main's changes, except where both changed the same words)`]);
	const late = (await opened("late.md")) || {};
	check("a file main added since you viewed shows only what the pull request changed in it", [late.old, late.title], ["late\nb\n", `late.md (since ${short}, without main's changes)`]);
	const drop = view.since.files.get("drop.md") || {};
	check("a file the pull request deleted since you viewed it has main's changes on its old side", [drop.change, drop.from && git("show", `${drop.from}:drop.md`)], ["DELETED", "a\nmine\nc\nd\nmain"]);
	check("a binary file both changed is among the changed", view.changedInRange("bytes.bin"), true);
	const big = (await opened("big.md")) || {};
	check("a file over 1 MB is merged too", [big.old === BIG("A one. Ask first. End. Main's.\n"), big.title], [true, `big.md (since ${short}, without main's changes)`]);
	for (const [name, { paths, from, says }] of Object.entries(MOVED)) {
		const file = paths[3];
		if (!from) {
			check(`${name}, with only main's changes new, isn't new`, [view.since.files.get(file)], [file === paths[1] ? undefined : { change: "RENAMED", from: "" }]);
			continue;
		}
		const open = (await opened(file)) || {};
		check(`${name} opens with only the pull request's change new`, [open.old, open.file, open.title], [bodyOf(paths, from), says, `${path.basename(file)} (since ${short}, without main's changes)`]);
	}
	const plain = await opened("plain.md");
	check("one whose changes are on lines of their own opens as before", [plain.old, plain.title], ["a\nmine\nc\nd\nmain\n", `plain.md (since ${short}, without main's changes)`]);
	check("the index, the worktree and the branches are as they were", [fs.readFileSync(index, "latin1"), git("status", "--porcelain"), git("for-each-ref")], before);
	git("checkout", "--quiet", "--detach", viewed);
	const at = (detail) => {
		view.detail = { ...view.detail, ...detail };
		view.base = ThisPullRequest.prototype.base;
		view.since = undefined;
		return view.findSince();
	};
	await at({});
	const behind = () => [view.changedInRange("guide.md"), view.changedInRange("notes.md")];
	check("in a worktree behind the pull request, main's changes are still left out", behind(), [false, true]);
	check("and the file opens without them", (await opened("notes.md")).old, TEXTS["notes.md"][3].replace("twice", "first"));
	git("update-ref", "refs/remotes/origin/main", git("merge-base", viewed, fork));
	await at({ base: "main" });
	check("also when this clone's main is behind too", behind(), [false, true]);
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
