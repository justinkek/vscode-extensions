// Runs Better Git against a stand-in for VS Code, on real git
// repositories in a temporary folder that also stands in for your home
const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, textDocument, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "better-git.")));
process.env.HOME = home;
Object.assign(process.env, {
	GIT_AUTHOR_NAME: "Test",
	GIT_AUTHOR_EMAIL: "test@example.com",
	GIT_COMMITTER_NAME: "Test",
	GIT_COMMITTER_EMAIL: "test@example.com",
	GIT_CONFIG_NOSYSTEM: "1",
});

const git = (dir, ...args) =>
	childProcess.execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const commit = (dir, file, text, subject) => {
	fs.writeFileSync(path.join(dir, file), text);
	git(dir, "add", file);
	git(dir, "commit", "-q", "-m", subject);
};
const subjects = (dir) => git(dir, "log", "--format=%s", "origin/main..HEAD").split("\n").filter(Boolean);

// A repository cloned from a bare origin, on branch feature with commits
// a, b, c on their own files, plus the subjects given that each add a line
// to shared.txt
let count = 0;
function repo() {
	const origin = path.join(home, `origin-${++count}.git`);
	const dir = path.join(home, `repo-${count}`);
	git(home, "init", "-q", "--bare", "-b", "main", origin);
	git(home, "clone", "-q", origin, dir);
	commit(dir, "readme.txt", "hi\n", "first");
	git(dir, "push", "-q", "origin", "main");
	git(dir, "remote", "set-head", "origin", "main");
	git(dir, "checkout", "-q", "-b", "feature");
	for (const name of ["a", "b", "c"]) commit(dir, `${name}.txt`, `${name}\n`, name);
	return dir;
}

// The extension in a fake VS Code with the repository open, and its page
// A workspace state given stands for the one a window reload keeps
// Several folders open in folders, and before(fake) run ahead of activation
// The list starts on All branches, the graph most checks here are about,
// unless allBranches is false, which keeps the page's own default
function start(dir, workspaceState = {}, { folders = [dir], before, allBranches = true } = {}) {
	const fake = fakeVscode({ folders });
	const { vscode } = fake;
	const visibility = new vscode.EventEmitter();
	const received = new vscode.EventEmitter();
	fake.view = {
		visible: true,
		description: "",
		posted: [],
		onDidChangeVisibility: visibility.event,
		webview: {
			html: "",
			cspSource: "webview:",
			asWebviewUri: (uri) => vscode.Uri.parse(`webview:${uri.path}`),
			postMessage: async (msg) => (fake.view.posted.push(msg), true),
			onDidReceiveMessage: received.event,
		},
	};
	// The page posting a message; settles once the extension has handled it
	fake.receive = (msg) => received.fire(msg);
	fake.rows = () => fake.view.posted.filter((m) => m.type === "rows").at(-1);
	vscode.window.registerWebviewViewProvider = (id, provider, options) => {
		Object.assign(fake, { viewId: id, provider, providerOptions: options });
		return { dispose() {} };
	};
	vscode.window.showInputBox = async (options) => {
		fake.messages.push({ level: "input", options });
		const next = fake.answers.shift();
		return typeof next === "function" ? next(options) : next;
	};
	if (before) before(fake);
	const ext = load(path.join(__dirname, ".."), vscode);
	const context = fakeContext({ globalStorage: path.join(home, "storage"), workspaceState });
	const api = ext.activate(context);
	if (allBranches) api.commits.filter = { branch: "all" };
	// No avatar is asked of GitHub
	api.annotations.avatars.fetch = async () => undefined;
	fake.provider.resolveWebviewView(fake.view);
	return { fake, ext, api, context };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The git and gh commands the extension has running: a slow machine makes
// each one take longer, so time spent waiting on one isn't counted
let running = 0;
const execFile = childProcess.execFile;
childProcess.execFile = (...args) => {
	const callback = typeof args.at(-1) === "function" ? args.pop() : undefined;
	running++;
	let done = false;
	const finish = () => (done ? undefined : ((done = true), running--));
	const child = execFile(...args, (...result) => (finish(), callback && callback(...result)));
	child.on("close", finish);
	return child;
};
// Whether ready() came to hold within `ms` of the extension sitting idle
async function until(ready, ms = 10000) {
	for (let idle = 0; !ready() && idle < ms; ) {
		const t = Date.now();
		const busy = running > 0;
		await sleep(20);
		if (!busy && running === 0) idle += Date.now() - t;
	}
	return !!ready();
}
// The same filter whatever order its keys come in: the view keeps them in
// its own order
const sameFilter = (a, b) => JSON.stringify(Object.entries(a || {}).sort()) === JSON.stringify(Object.entries(b || {}).sort());
// Each filter whose wait for the view to show it ran out
const filterWaitsRanOut = [];
async function untilFiltered(fake, filter) {
	if (!(await until(() => sameFilter(fake.rows().filter, filter)))) filterWaitsRanOut.push(filter);
}
const items = (api) => api.commits.getChildren();
const byName = (api, ...names) => names.map((n) => items(api).find((c) => c.subject === n));
// Drags these commits onto the target, as the page does
async function drag(fake, api, moved, target, below) {
	await fake.receive({ type: "move", moved: moved.map((c) => c.sha), target: target && target.sha, below });
	await settle();
}
const lastMessage = (fake) => fake.messages.at(-1);

(async () => {
	const { reorder, newestBranches, commitTimes } = load(path.join(__dirname, ".."), fakeVscode().vscode);
	{
		// 22 branches, b0 the oldest, more than the 20 the graph draws beside main
		const dir = path.join(home, "newest");
		git(home, "init", "-q", "-b", "main", dir);
		commit(dir, "readme.txt", "hi\n", "first");
		const names = [];
		for (let i = 0; i < 22; i++) {
			git(dir, "checkout", "-q", "-b", `b${i}`, "main");
			fs.writeFileSync(path.join(dir, `b${i}.txt`), `${i}\n`);
			git(dir, "add", ".");
			childProcess.execFileSync("git", ["-C", dir, "commit", "-q", "-m", `b${i}`], { env: { ...process.env, GIT_COMMITTER_DATE: `${1700000000 + i * 60} +0000` } });
			names.push(`b${i}`);
		}
		const tip = (name) => git(dir, "rev-parse", name);
		commitTimes.clear();
		check("the newest 20 branches are kept, in the order given", await newestBranches(dir, names), names.slice(2));
		check("each tip's time is kept by its SHA", names.every((name) => commitTimes.get(tip(name)) === 1700000000 + Number(name.slice(1)) * 60), true);
		// A kept time is read back rather than asked of git again: b21's tip,
		// marked oldest of all, drops out
		commitTimes.set(tip("b21"), 1);
		check("a tip seen before isn't asked for its time again", await newestBranches(dir, names), names.slice(1, 21));
		// A branch that moves is asked about its new tip
		git(dir, "checkout", "-q", "b0");
		fs.writeFileSync(path.join(dir, "b0.txt"), "moved\n");
		childProcess.execFileSync("git", ["-C", dir, "commit", "-q", "-am", "b0 moved"], { env: { ...process.env, GIT_COMMITTER_DATE: `${1800000000} +0000` } });
		check("a branch whose tip moved is read again", (await newestBranches(dir, names)).includes("b0"), true);
	}
	{
		// The files a commit changed, for the list under its row
		const { commitFileList } = load(path.join(__dirname, ".."), fakeVscode().vscode);
		const dir = path.join(home, "changed-files");
		git(home, "init", "-q", "-b", "main", dir);
		fs.mkdirSync(path.join(dir, "docs"));
		fs.writeFileSync(path.join(dir, "docs", "guide.md"), "one\ntwo\n");
		fs.writeFileSync(path.join(dir, "old.js"), "const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\n");
		fs.writeFileSync(path.join(dir, "gone.txt"), "bye\n");
		git(dir, "add", ".");
		git(dir, "commit", "-q", "-m", "first");
		fs.writeFileSync(path.join(dir, "docs", "guide.md"), "one\nTWO\nthree\n");
		git(dir, "mv", "old.js", "new.js");
		git(dir, "rm", "-q", "gone.txt");
		fs.writeFileSync(path.join(dir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0, 3]));
		git(dir, "add", ".");
		git(dir, "commit", "-q", "-m", "second");
		const of = (ref) => ({ sha: git(dir, "rev-parse", ref), parents: git(dir, "log", "-1", "--format=%P", ref).split(" ").filter(Boolean) });
		check(
			"a commit's files: each one's change, name, the name a rename had, and its lines added and deleted, none for a binary file",
			await commitFileList(dir, of("HEAD")),
			[
				{ status: "M", path: "docs/guide.md", added: 2, deleted: 1 },
				{ status: "D", path: "gone.txt", added: 0, deleted: 1 },
				{ status: "A", path: "logo.png" },
				{ status: "R", path: "new.js", from: "old.js", added: 0, deleted: 0 },
			],
		);
		check(
			"and the first commit's, which has no parent",
			(await commitFileList(dir, of("HEAD~1"))).map((f) => [f.status, f.path, f.added]),
			[["A", "docs/guide.md", 2], ["A", "gone.txt", 1], ["A", "old.js", 4]],
		);
		fs.chmodSync(path.join(dir, "new.js"), 0o755);
		git(dir, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},module`);
		git(dir, "add", "new.js");
		git(dir, "commit", "-q", "-m", "third");
		check(
			"a file whose permissions alone change says so",
			(await commitFileList(dir, of("HEAD"))).find((f) => f.path === "new.js"),
			{ status: "M", path: "new.js", mode: "made executable", added: 0, deleted: 0 },
		);
		const { showText, showUri } = require("../blame");
		fs.writeFileSync(path.join(dir, "wide.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("wide\n", "utf16le")]));
		git(dir, "add", "wide.txt");
		git(dir, "commit", "-q", "-m", "fourth");
		check("a UTF-16 file's side of a commit's diff is its text", await showText(showUri(dir, git(dir, "rev-parse", "HEAD"), "wide.txt")), "wide\n");
		check("a submodule's side of a commit's diff is the commit it's at, as git writes it", await showText(showUri(dir, git(dir, "rev-parse", "HEAD"), "module")), `Subproject commit ${"1".repeat(40)}\n`);
	}
	const list = ["c", "b", "a"].map((sha) => ({ sha }));
	check("dropping a commit on another puts it just above that one", reorder(list, ["a"], "b").map((c) => c.sha), ["c", "a", "b"]);
	check(
		"a drop with no commit under it moves nothing, and one below a commit puts it just under that one",
		[reorder(list, ["a"]).map((c) => c.sha), reorder(list, ["c"], "a", true).map((c) => c.sha)],
		[["c", "b", "a"], ["b", "a", "c"]],
	);
	const blame = require("../blame");
	check("an author is padded or cut with … to 10 characters", [blame.fit("Ivo Quill", 10), blame.fit("Bartholomew Quince", 10)], ["Ivo Quill ", "Bartholom…"]);
	check(
		"a GitHub noreply email names its account's avatar, any other email is looked up",
		[blame.avatarUrl("12345+sam@users.noreply.github.com"), blame.avatarUrl("sam@example.com")],
		["https://avatars.githubusercontent.com/u/12345?s=32", "https://avatars.githubusercontent.com/u/e?email=sam%40example.com&s=32"],
	);
	check("initials come from the first and last names", [blame.initials("Ivo Quill"), blame.initials("sam"), blame.initials("")], ["IQ", "S", ""]);
	check(
		"a block takes the newest commit among its lines",
		blame.newestOf({ lines: ["old", "new", undefined], commits: { old: { time: 1 }, new: { time: 2 } } }, 1, 3),
		{ time: 2 },
	);
	{
		const old = { sha: "a", time: 100 };
		const middle = { sha: "b", time: 30 * 86400 };
		const sameDay = { sha: "d", time: 30 * 86400 + 3600 };
		const newest = { sha: "c", time: 400 * 86400 };
		const unsaved = { sha: blame.NOT_COMMITTED, time: 0 };
		const strength = blame.ages([old, middle, sameDay, newest, unsaved]);
		check(
			"the file's oldest day has the faintest shade and its newest the strongest, in even steps by day, every commit from one day alike, and a line not committed yet the strongest",
			[old, middle, sameDay, newest, unsaved].map(strength),
			[0, 0.5, 0.5, 1, 1],
		);
		check("a file with one commit shows it at full strength", blame.ages([old, old])(old), 1);
		check("the oldest day's shade is a faint dark blue and the newest a solid one", [blame.shade(0), blame.shade(1)], ["rgba(45, 79, 138, 0.1)", "rgba(45, 79, 138, 1)"]);
		check("the line beside the code is a lighter blue that shows even on the solid shade", [blame.edge(0), blame.edge(1)], ["rgba(64, 120, 210, 0.4)", "rgba(64, 120, 210, 1)"]);
		check("the date and author fill the line's height, so the shade and the line beside the code have no gaps", /display: inline-block; height: 100%; line-height: 21px;/.test(blame.textCss(21)), true);
		check(
			"the rendered page's blame takes each commit's blue by age, from the same strengths as text files",
			blame.shades([old, newest, newest]),
			{ a: { background: blame.shade(0), line: blame.edge(0) }, c: { background: blame.shade(1), line: blame.edge(1) } },
		);
	}
	const { mapLine } = require("../follow-line");
	check(
		"a line keeps its code across versions: lines added or removed above move it, a changed line keeps its distance from the kept line above, and a line past the end stops at the last",
		[mapLine("a\nb\nc", "x\na\nb\nc", 2), mapLine("a\nb\nc\nd", "a\nd", 3), mapLine("a\nold\nc", "a\nnew\nc", 1), mapLine("a\nb\nc", "a", 2), mapLine("a\nb", "a\nb", 1)],
		[3, 1, 1, 0, 1],
	);
	{
		const before = Array.from({ length: 3000 }, (_, i) => (i % 3 === 2 ? "}" : `l${i}`));
		const after = ["new", ...before.map((line, i) => (line === "}" || i % 10 === 0 ? line : `${line} edited`))];
		check("past 2000 edited lines, a repeated line still moves with the lines added above it", mapLine(before.join("\n"), after.join("\n"), 1502), 1503);
	}
	{
		const folder = path.join(home, "avatar-store");
		let answer;
		const asked = [];
		const avatars = new blame.Avatars(folder, (url) => (asked.push(url), new Promise((resolve) => (answer = resolve))));
		const landed = [];
		const first = avatars.get("Sam", "sam@example.com", () => landed.push("one"));
		const exists = fs.existsSync;
		let looked = 0;
		fs.existsSync = (...args) => (looked++, exists(...args));
		const second = avatars.get("Sam", "sam@example.com", () => landed.push("two"));
		fs.existsSync = exists;
		check("an avatar still on its way answers with the initials from memory, with no look on disk and no second download", [second === first, first.endsWith(".svg"), looked, asked.length], [true, true, 0, 1]);
		answer({ type: "image/png", data: Buffer.from("png") });
		await settle();
		check("when it lands, every file waiting on it is told", landed, ["one", "two"]);
		check("and then it's the downloaded image", avatars.get("Sam", "sam@example.com").endsWith(".png"), true);
		const failing = new blame.Avatars(folder, () => Promise.reject(new Error("offline")));
		failing.get("Mo", "mo@example.com");
		await settle();
		check("a download that fails is asked again the next time", failing.known.has("mo@example.com"), false);
		const blocker = path.join(home, "not-a-folder");
		fs.writeFileSync(blocker, "");
		const noFolder = new blame.Avatars(path.join(blocker, "avatars"), async () => undefined);
		let url, thrown;
		try {
			url = noFolder.dataUrl("Sam", "sam@example.com");
		} catch (err) {
			thrown = err;
		}
		check("when the avatars folder can't be made, the column draws with no avatar instead of failing", [thrown, url], [undefined, ""]);
	}

	{
		const dir = repo();
		const { fake, api } = start(dir);
		await until(() => items(api).length === 3);
		check("the branch's commits not on origin/main, newest first", items(api).map((c) => c.subject), ["c", "b", "a"]);
		check("the view says how far ahead it is", fake.view.description, "3 ahead of origin/main");
		const shown = fake.rows();
		const row = shown.groups[0].commits[0];
		check(
			"the page gets the branch's commits then main's under their day's heading, each with its subject, its author's avatar, who authored it and when, and whether it is pushed",
			[shown.groups.length, /^Commits on [A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(shown.groups[0].heading), shown.groups[0].commits.map((x) => x.subject), row.byline, row.avatars.map((x) => x.name), /^data:image\/svg\+xml;base64,/.test(row.avatars[0].src), row.pushed, shown.github],
			[1, true, ["c", "b", "a", "first"], "Test · just now", ["Test"], true, false, false],
		);
		const drawnFirst = shown.groups.flatMap((g) => g.commits);
		const rowOf = (subject) => drawnFirst.find((x) => x.subject === subject);
		check(
			"off the default branch, its own commits take a lane of their own even on a straight line, with nothing above main's lane, joining it at the commit the branch left main at, which is marked",
			[shown.width, ["c", "b", "a"].map((s) => rowOf(s).graph.lane), rowOf("c").graph.top, rowOf("first").graph.lane, rowOf("first").graph.top, rowOf("first").branchedFrom, rowOf("c").branchedFrom],
			[2, [1, 1, 1], [], 0, [[1, 0, 0, "feature"]], "main", undefined],
		);
		check(
			"off the default branch, main's lane is grey, a colour no other lane takes, and named main",
			[rowOf("first").graph.colour, rowOf("first").graph.branch, ["c", "b", "a"].map((s) => rowOf(s).graph.colour)],
			["main", "main", [0, 0, 0]],
		);
		check("the page is the view's own script and styles, with scripts on", [/media\/commits\.js/.test(fake.view.webview.html), /media\/commits\.css/.test(fake.view.webview.html), fake.view.webview.options.enableScripts], [true, true, true]);

		await fake.receive({ type: "open", sha: byName(api, "b")[0].sha });
		const opened = fake.executed.at(-1);
		check(
			"clicking a row opens its changes, every file in one diff, a file it added with nothing before it",
			[opened[0], opened[1], opened[2].length, opened[2][0][0].fsPath, opened[2][0][1], JSON.parse(opened[2][0][2].query).sha],
			["vscode.changes", `${byName(api, "b")[0].short} b`, 1, path.join(dir, "b.txt"), undefined, byName(api, "b")[0].sha],
		);

		await fake.receive({ type: "copy", sha: byName(api, "a")[0].sha });
		check("the copy button copies the full commit ID", fake.clipboardText, byName(api, "a")[0].sha);

		await fake.receive({ type: "select", shas: [byName(api, "a")[0].sha, byName(api, "b")[0].sha] });
		await fake.run("betterGit.copySubject", { webviewSection: "commit", sha: byName(api, "b")[0].sha });
		check("a right-click on a selected row acts on every selected commit, in list order", fake.clipboardText, "b\na");
		await fake.run("betterGit.copySubject", { webviewSection: "commit", sha: byName(api, "c")[0].sha });
		check("and on an unselected row, on that one only", fake.clipboardText, "c");
		await fake.receive({ type: "select", shas: [] });

		const [a, c] = byName(api, "a", "c");
		await drag(fake, api, [a], c);
		check("dragging a onto c reorders the branch so a is newest", subjects(dir), ["a", "c", "b"]);
		check("and the list follows", items(api).map((c) => c.subject), ["a", "c", "b"]);
		check("the files are all still there", ["a", "b", "c"].every((n) => fs.existsSync(path.join(dir, `${n}.txt`))), true);
		const done = lastMessage(fake);
		check("it says what it did and offers Undo", [done.text, done.items], ["Reordered 3 commits.", ["Undo"]]);

		// Undo, answered on the next notification
		const before = git(dir, "rev-parse", "HEAD");
		const [b] = byName(api, "b");
		fake.answers.push("Undo");
		await drag(fake, api, [b], items(api)[0]);
		await until(() => subjects(dir)[0] === "a" && git(dir, "rev-parse", "HEAD") === before);
		check("Undo puts the branch back as it was", [subjects(dir), git(dir, "rev-parse", "HEAD") === before], [["a", "c", "b"], true]);

		// A drop on anything but the branch's own commits moves nothing; one
		// below the oldest makes a commit the oldest
		await api.commits.load();
		const still = git(dir, "rev-parse", "HEAD");
		await drag(fake, api, byName(api, "b"), undefined);
		check("a drop on a day heading or main's commits, which comes with no commit of the branch's own, moves nothing", git(dir, "rev-parse", "HEAD"), still);
		await drag(fake, api, byName(api, "a"), byName(api, "b")[0], true);
		check("a drop below the oldest of the branch's own commits makes the dragged one the oldest", subjects(dir), ["c", "b", "a"]);
		await drag(fake, api, byName(api, "a"), byName(api, "c")[0]);
		await until(() => subjects(dir)[0] === "a");

		// Squash two of them into the oldest, with the message typed
		await api.commits.load();
		const [b2, a2] = byName(api, "b", "a");
		fake.answers.push((options) => (fake.squashPrefill = options.value) && "a and b");
		await fake.run("betterGit.squash", b2, [b2, a2]);
		await settle();
		check("squash offers the oldest selected subject to edit", fake.squashPrefill, "b");
		check("and squashes them into one commit in the oldest's place", subjects(dir), ["c", "a and b"]);
		check("keeping both commits' messages below it", git(dir, "log", "-1", "--format=%b", "HEAD~1").trim(), "b\n\na");
		check("with both commits' changes", git(dir, "show", "--name-only", "--format=", "HEAD~1").split("\n").sort(), ["a.txt", "b.txt"]);

		await fake.run("betterGit.squash", items(api)[0], [items(api)[0]]);
		check("squashing one commit asks for more", lastMessage(fake).text, "Select two or more commits to squash (Shift- or Cmd-click).");

		// Reword
		fake.answers.push("c, better");
		await fake.run("betterGit.reword", byName(api, "c")[0]);
		await settle();
		check("Edit Commit Message rewrites one commit's message", subjects(dir), ["c, better", "a and b"]);
		fs.writeFileSync(path.join(dir, "d.txt"), "d\n");
		git(dir, "add", "d.txt");
		git(dir, "commit", "-q", "-m", "d", "-m", "Why d is needed.");
		await api.commits.load();
		fake.answers.push("d, better");
		await fake.run("betterGit.reword", byName(api, "d")[0]);
		await settle();
		check("and keeps its body", git(dir, "log", "-1", "--format=%B", "HEAD").trim(), "d, better\n\nWhy d is needed.");
	}

	{
		const dir = repo();
		const { fake, api } = start(dir);
		await until(() => items(api).length === 3);
		fs.writeFileSync(path.join(dir, "a.txt"), "changed\n");
		const head = git(dir, "rev-parse", "HEAD");
		const [a, c] = byName(api, "a", "c");
		await drag(fake, api, [a], c);
		check("uncommitted changes stop a rewrite", [lastMessage(fake).text, git(dir, "rev-parse", "HEAD") === head], ["You have uncommitted changes. Commit or stash them first.", true]);
		git(dir, "checkout", "--", "a.txt");

		// Pushed commits need a yes before they're rewritten
		git(dir, "push", "-q", "-u", "origin", "feature");
		await api.commits.load();
		check("a pushed commit is drawn as pushed", fake.rows().groups[0].commits.map((x) => x.pushed), [true, true, true, true]);
		fake.answers.push(undefined);
		await drag(fake, api, byName(api, "a"), byName(api, "c")[0]);
		const ask = lastMessage(fake);
		check("rewriting pushed commits asks once, in a modal", [ask.level, ask.text, ask.options, ask.items, git(dir, "rev-parse", "HEAD") === head], ["warning", "Rewrite 3 pushed commits?", { modal: true, detail: "The branch then needs a force push, which you do yourself." }, ["Rewrite"], true]);
		fake.answers.push("Rewrite");
		await drag(fake, api, byName(api, "a"), byName(api, "c")[0]);
		check("and goes ahead on Rewrite, never pushing", [subjects(dir), git(dir, "rev-parse", "origin/feature") === head], [["a", "c", "b"], true]);
	}

	{
		// Commits that change the same lines conflict when swapped
		const dir = repo();
		commit(dir, "shared.txt", "one\n", "one");
		commit(dir, "shared.txt", "one\ntwo\n", "two");
		const { fake, api } = start(dir);
		await until(() => items(api).length === 5);
		const head = git(dir, "rev-parse", "HEAD");
		const [two, one] = byName(api, "two", "one");
		await drag(fake, api, [one], two);
		check(
			"a reorder that conflicts is aborted, naming the file, and nothing changes",
			[lastMessage(fake).text, git(dir, "rev-parse", "HEAD") === head, fs.existsSync(path.join(dir, ".git", "rebase-merge"))],
			["That order conflicts in shared.txt, so it was undone. Nothing was changed.", true, false],
		);

		// A rebase left in progress stops another one
		try {
			git(dir, "-c", "core.editor=true", "rebase", "-q", "--exec", "false", "HEAD~1");
		} catch {}
		await drag(fake, api, byName(api, "a"), byName(api, "c")[0]);
		check("a rebase already in progress stops a rewrite", lastMessage(fake).text, "A rebase, merge or cherry-pick is in progress. Finish or abort it first.");
		git(dir, "rebase", "--abort");
		// Your own cherry-pick of three commits, the second one's conflict
		// committed: the third is still to come
		const branch = git(dir, "branch", "--show-current").trim();
		git(dir, "checkout", "-q", "-b", "side", "HEAD~1");
		commit(dir, "side.txt", "1\n", "side one");
		commit(dir, "shared.txt", "side\n", "side two");
		commit(dir, "side.txt", "2\n", "side three");
		git(dir, "checkout", "-q", branch);
		try {
			git(dir, "cherry-pick", "side~2", "side~1", "side");
		} catch {}
		fs.writeFileSync(path.join(dir, "shared.txt"), "both\n");
		git(dir, "add", "shared.txt");
		git(dir, "commit", "-q", "-m", "side two, merged");
		const picking = () => fs.existsSync(path.join(dir, ".git", "sequencer"));
		const was = picking();
		await api.commits.load();
		const newest = items(api).slice(0, 2);
		await fake.run("betterGit.revert", newest[0], newest);
		check("your own cherry-pick with commits still to come stops a revert, and is kept", [was, lastMessage(fake).text, picking()], [true, "A rebase, merge or cherry-pick is in progress. Finish or abort it first.", true]);
	}

	{
		// Reset to Commit, then Undo
		const dir = repo();
		const { fake, api } = start(dir);
		await until(() => items(api).length === 3);
		await fake.run("betterGit.reset", byName(api, "a")[0]);
		check(
			"Reset to Commit moves the branch there and keeps the later commits as uncommitted changes",
			[subjects(dir), git(dir, "status", "--porcelain").split("\n").sort()],
			[["a"], ["?? b.txt", "?? c.txt"]],
		);
		check("and says so, offering Undo", [lastMessage(fake).text, lastMessage(fake).items], ["Reset to " + git(dir, "rev-parse", "--short", "HEAD") + ". The 2 commits after it are now uncommitted changes.", ["Undo"]]);
		await api.commits.load();
		await fake.run("betterGit.reset", byName(api, "a")[0]);
		check("the latest commit has nothing to reset", lastMessage(fake).text.endsWith("is already the latest commit."), true);
	}
	{
		const dir = repo();
		const { fake, api } = start(dir);
		await until(() => items(api).length === 3);
		const head = git(dir, "rev-parse", "HEAD");
		fake.answers.push("Undo");
		await fake.run("betterGit.reset", byName(api, "a")[0]);
		await until(() => git(dir, "rev-parse", "HEAD") === head);
		check("Undo after a reset puts the commits back, with nothing left uncommitted", [subjects(dir), git(dir, "status", "--porcelain")], [["c", "b", "a"], ""]);

		// Revert Changes in Commit, then Undo
		await api.commits.load();
		await fake.run("betterGit.revert", byName(api, "b")[0]);
		check("Revert adds a commit undoing it, leaving history as it was", [subjects(dir), fs.existsSync(path.join(dir, "b.txt"))], [['Revert "b"', "c", "b", "a"], false]);
		check("and offers Undo", [lastMessage(fake).text, lastMessage(fake).items], ["Reverted 1 commit with a new commit.", ["Undo"]]);
		fake.answers.push("Undo");
		await api.commits.load();
		await fake.run("betterGit.revert", byName(api, "c")[0]);
		await until(() => subjects(dir)[0] === 'Revert "b"');
		check("Undo drops the revert commit", subjects(dir), ['Revert "b"', "c", "b", "a"]);

		// Create Branch from Commit
		await api.commits.load();
		const [a] = byName(api, "a");
		fake.answers.push(async (options) => {
			fake.branchChecks = [await options.validateInput(""), await options.validateInput("bad..name"), await options.validateInput("feature"), await options.validateInput("from-a")];
			return "from-a";
		});
		await fake.run("betterGit.createBranch", a);
		check("Create Branch from Commit checks the name", fake.branchChecks, ["The name can't be empty", "That isn't a valid branch name", "That branch already exists", undefined]);
		check("and makes the branch at that commit without switching", [git(dir, "rev-parse", "from-a") === a.sha, git(dir, "branch", "--show-current")], [true, "feature"]);

		// Copy Commit SHA and Open Commit on GitHub
		await fake.run("betterGit.copySha", items(api)[0], items(api).slice(0, 2));
		check("Copy Commit SHA copies the selected commits' full SHAs", fake.clipboardText, items(api).slice(0, 2).map((c) => c.sha).join("\n"));
		await fake.run("betterGit.copySubject", items(api)[1]);
		check("Copy Subject copies its subject", fake.clipboardText, "c");
		await fake.run("betterGit.viewOnGitHub", items(api)[0]);
		check("Open Commit on GitHub says when origin isn't GitHub", lastMessage(fake).text, "This repository's origin isn't on GitHub.");
		git(dir, "remote", "set-url", "origin", "git@github.com:acme/shop.git");
		await fake.run("betterGit.viewOnGitHub", items(api)[0]);
		check("and opens the commit's page when it is", fake.opened.at(-1), `https://github.com/acme/shop/commit/${items(api)[0].sha}`);

		// Annotate on the line numbers' right-click menu: our own blame column
		const file = fake.vscode.Uri.file(path.join(dir, "a.txt"));
		api.annotations.avatars.fetch = async () => undefined;
		const shown = [];
		const annotated = {
			document: textDocument(file, fs.readFileSync(file.fsPath, "utf8") + "unsaved\n"),
			selection: { active: { line: 0 } },
			setDecorations: (type, ranges) => shown.push({ type, ranges }),
		};
		fake.vscode.workspace.textDocuments = [annotated.document];
		fake.vscode.window.visibleTextEditors = [annotated];
		const lastOf = (type) => (shown.filter((s) => s.type === type).at(-1) || { ranges: [] }).ranges;
		// The column's decorations, in line order, each with the avatar its type
		// draws ("" for none)
		const column = () =>
			[...api.annotations.types]
				.flatMap(([avatar, type]) => lastOf(type).map((d) => ({ ...d, avatar })))
				.sort((a, b) => a.range.start.line - b.range.start.line);
		const lookUps = [];
		const lookUp = api.annotations.lookUp.bind(api.annotations);
		api.annotations.lookUp = (f, shas) => (lookUps.push(shas), lookUp(f, shas));
		await fake.run("betterGit.annotate", { lineNumber: 1, uri: file });
		await until(() => lookUps.length && api.annotations.messages.size);
		const texts = column().map((d) => d.renderOptions.before.contentText.replace(/\u00a0/g, " "));
		const today = require("../blame").dateOf(Date.now() / 1000);
		check(
			"Annotate draws the date and author before every line, the same width on each, and an unsaved line as not committed",
			texts,
			[`${today} Test      `, "not committed        "],
		);
		// The avatar's image, from its data: address
		const avatarOf = (d) => {
			const url = (d.avatar.match(/^data:image\/svg\+xml;base64,(.+)$/) || [])[1];
			return url && Buffer.from(url, "base64").toString("utf8");
		};
		check(
			"each committed line has an avatar, the author's initials when GitHub has none, and an uncommitted line none",
			column().map((d) => (avatarOf(d) ? />T<\/text>/.test(avatarOf(d)) : null)),
			[true, null],
		);
		check("the file's commit messages are asked of git once, all together", lookUps.length, 1);
		{
			const refresh = api.annotations.refresh;
			let blamed = 0;
			api.annotations.refresh = (doc) => (blamed++, refresh.call(api.annotations, doc));
			fake.fireWindowState({ focused: true });
			fake.fireWindowState({ focused: true });
			api.annotations.refresh = refresh;
			check("two window focuses within 5 seconds blame an annotated file at most once", blamed <= 1, true);
		}
		const hover = column()[0].hoverMessage;
		check(
			"hovering the column shows the commit: author, its message and its short sha, then Open Changes, Copy Commit SHA and Open Commit on GitHub",
			[
				/^\*\*Test\*\*, .+\n\na\n\n`[0-9a-f]{7}`\n\n\[Open Changes\]\(command:betterGit\.openBlameChanges\?.+\) \| \[Copy Commit SHA\]\(command:betterGit\.copyBlameSha\?.+\) \| \[Open Commit on GitHub\]\(command:betterGit\.openBlameCommitOnGitHub\?.+\)$/.test(
					hover.value,
				),
				hover.isTrusted,
			],
			[true, { enabledCommands: ["betterGit.openBlameChanges", "betterGit.copyBlameSha", "betterGit.openBlameCommitOnGitHub"] }],
		);
		const linkArgs = (title) => JSON.parse(decodeURIComponent(hover.value.match(new RegExp(`\\[${title}\\]\\(command:[^?]+\\?([^)]+)\\)`))[1]));
		const blamed = api.annotations.blames.get(file.toString())[0];
		await fake.run("betterGit.copyBlameSha", ...linkArgs("Copy Commit SHA"));
		check("Copy Commit SHA copies the line's full sha", fake.clipboardText, blamed.sha);
		await fake.run("betterGit.openBlameCommitOnGitHub", ...linkArgs("Open Commit on GitHub"));
		check("Open Commit on GitHub opens the commit's page", fake.opened.at(-1), `https://github.com/acme/shop/commit/${blamed.sha}`);
		const diffs = () => fake.executed.filter((e) => Array.isArray(e) && e[0] === "vscode.diff");
		await fake.run("betterGit.openBlameChanges", ...linkArgs("Open Changes"));
		const [, leftSide, rightSide, title] = diffs().at(-1);
		check(
			"Open Changes shows the file before and after the line's commit, titled with its short sha, and empty before the commit that added it",
			[await fake.vscode.workspace.openTextDocument(leftSide).then((d) => d.getText()), await fake.vscode.workspace.openTextDocument(rightSide).then((d) => d.getText()), title],
			["", git(dir, "show", `${blamed.sha}:a.txt`) + "\n", `a.txt (${blamed.sha.slice(0, 7)})`],
		);
		const { Selection, Position, TextEditorSelectionChangeKind: Kind } = fake.vscode;
		const click = (line, character, kind = Kind.Mouse) =>
			fake.fireSelection({ textEditor: annotated, selections: [new Selection(new Position(line, character), new Position(line, character))], kind });
		const where = new Selection(new Position(0, 1), new Position(0, 1));
		fake.fireSelection({ textEditor: annotated, selections: [where], kind: Kind.Keyboard });
		const opened = diffs().length;
		click(0, 1);
		click(0, 0, Kind.Keyboard);
		check("a click into the code, or the cursor moved to a line's start by key, opens nothing", diffs().length, opened);
		click(0, 1);
		click(0, 0);
		check(
			"a click on the column opens its line's commit and puts the cursor back where it was",
			[diffs().length, diffs().at(-1)[3], annotated.selections[0].active],
			[opened + 1, `a.txt (${blamed.sha.slice(0, 7)})`, new Position(0, 1)],
		);
		click(1, 0);
		check("a click on a line not committed yet opens the file's own changes", fake.executed.at(-1), ["git.openChange", file]);
		check("the cursor's commit's lines are highlighted", lastOf(api.annotations.highlightType).map((r) => r.start.line), [0]);
		const highlights = () => shown.filter((s) => s.type === api.annotations.highlightType).length;
		annotated.selection = { active: { line: 0 } };
		const lit = highlights();
		fake.fireSelection({ textEditor: annotated, selections: [where], kind: Kind.Keyboard });
		check("moving the cursor within the same commit leaves the highlight as it is", highlights(), lit);
		annotated.selection = { active: { line: 1 } };
		fake.fireSelection({ textEditor: annotated, selections: [where], kind: Kind.Keyboard });
		check("and moving onto a line not committed takes it away", [highlights(), lastOf(api.annotations.highlightType)], [lit + 1, []]);
		annotated.selection = { active: { line: 0 } };
		check(
			"the menus know the file is annotated",
			fake.executed.filter((e) => Array.isArray(e) && e[1] === "betterGit.annotated").at(-1),
			["setContext", "betterGit.annotated", [file.toString()]],
		);
		{
			const columnSets = () => shown.filter((s) => [...api.annotations.types.values()].includes(s.type)).length;
			const before = columnSets();
			fake.fireVisibleEditors();
			fake.fireVisibleEditors();
			check("the editors in view changing leaves an editor already drawn alone", columnSets(), before);
			const beside = { ...annotated, setDecorations: (type, ranges) => shown.push({ type, ranges, beside: true }) };
			const from = shown.length;
			fake.vscode.window.visibleTextEditors = [annotated, beside];
			fake.fireVisibleEditors();
			check(
				"an editor newly in view is drawn, and only it",
				[shown.slice(from).filter((s) => [...api.annotations.types.values()].includes(s.type)).every((s) => s.beside), columnSets() > before],
				[true, true],
			);
			fake.vscode.window.visibleTextEditors = [annotated];
		}
		{
			const key = file.toString();
			fake.fireClosed(annotated.document);
			check("closing an annotated file drops its blame but keeps it annotated", [api.annotations.blames.has(key), api.annotations.annotated.has(key)], [false, true]);
			fake.fireOpened(annotated.document);
			await until(() => api.annotations.blames.has(key));
			check("opening it again blames it afresh", api.annotations.blames.get(key).length > 0, true);
		}
		{
			const missing = fake.vscode.Uri.file(path.join(dir, "gone.txt"));
			let thrown;
			await fake.run("betterGit.annotate", { lineNumber: 1, uri: missing }).catch((err) => (thrown = err));
			check(
				"annotating a file that can't be read says so and leaves it not annotated",
				[thrown, /^Can't annotate gone\.txt: /.test(lastMessage(fake).text), api.annotations.annotated.has(missing.toString())],
				[undefined, true, false],
			);
		}
		await fake.run("betterGit.closeAnnotations", { lineNumber: 1, uri: file });
		check("Close Annotations takes the column away", column(), []);

		// A commit whose message git doesn't give is asked again next time
		const sha = blamed.sha;
		api.annotations.messages.clear();
		api.annotations.lookUp = async () => new Map();
		await fake.run("betterGit.annotate", { lineNumber: 1, uri: file });
		check("a message git didn't give isn't kept as missing", api.annotations.messages.has(sha), false);
		await fake.run("betterGit.closeAnnotations", { lineNumber: 1, uri: file });
		fake.vscode.window.visibleTextEditors = [];
		fake.vscode.workspace.textDocuments = [];
		const pair = [
			["betterGit.annotate", "resourceScheme == file && resource not in betterGit.annotated", "zz_history@0"],
			["betterGit.closeAnnotations", "resource in betterGit.annotated", "zz_history@0"],
			["betterGit.showHistory", "resourceScheme =~ /^(file|git|pullRequests-git)$/", "zz_history@1"],
		];
		const menus = require("../package.json").contributes.menus;
		check(
			"the line numbers' and the editor's menus both show Annotate, or Close Annotations while the file is annotated, with Show File Git History under it, in one group, at the bottom",
			[menus["editor/lineNumber/context"], menus["editor/context"]].map((menu) => menu.map((m) => [m.command, m.when, m.group])),
			[pair, pair],
		);

		// Show File Git History on a file's right-click menus: the Commits view
		// narrowed to the file
		await fake.run("betterGit.showHistory", file);
		await settle();
		check("Show File Git History shows the Commits view with the file as its path filter", [fake.executed.at(-1), api.commits.filter.path], ["betterGit.view.focus", "a.txt"]);
		await api.commits.setFilter({});
		await fake.run("betterGit.showHistory", { lineNumber: 3, uri: file });
		await settle();
		check("from the line numbers' menu it takes the line's file", api.commits.filter.path, "a.txt");
		await api.commits.setFilter({ author: "someone@example.com", since: "2026-01-01", query: "words" });
		await fake.run("betterGit.showHistory", file);
		await settle();
		check("it shows the file's whole history, taking every other filter off", api.commits.filter, { path: "a.txt" });
		await api.commits.setFilter({});
		// A file deleted on the branch opens from a commit's copy of it
		const folder = path.dirname(file.fsPath);
		const copies = [
			fake.vscode.Uri.from({ scheme: "pullRequests-git", path: "/gone.txt", query: JSON.stringify({ dir: folder, ref: "", file: "gone.txt" }) }),
			fake.vscode.Uri.from({ scheme: "git", path: path.join(folder, "gone.txt"), query: JSON.stringify({ path: path.join(folder, "gone.txt"), ref: "HEAD~1" }) }),
		];
		const deletedPaths = [];
		for (const copy of copies) {
			await fake.run("betterGit.showHistory", copy);
			await settle();
			deletedPaths.push(api.commits.filter.path);
			await api.commits.setFilter({});
		}
		check("a deleted file opened from a commit, by the Pull Requests view or VS Code's Git, gets its history too", deletedPaths, ["gone.txt", "gone.txt"]);
		// A file outside the folder VS Code has open has no commits there, so it
		// goes to VS Code's Timeline
		const outside = fake.vscode.Uri.file(path.join(home, "elsewhere.txt"));
		await fake.run("betterGit.showHistory", outside);
		check("a file outside the open folder is opened and its Timeline shown", fake.executed.slice(-2), [["vscode.open", outside], "timeline.focus"]);
		fake.vscode.window.activeTextEditor = { document: { uri: outside } };
		const before = fake.executed.length;
		await fake.run("betterGit.showHistory", outside);
		check("and only its Timeline when it's already in front", fake.executed.slice(before), ["timeline.focus"]);
		fake.vscode.window.activeTextEditor = undefined;
		check(
			"Show File Git History is on the line numbers', the editor's, its tab's and the Explorer's files' right-click menus, and in the palette while a file is in front",
			["editor/lineNumber/context", "editor/context", "editor/title/context", "explorer/context", "commandPalette"].map((name) => menus[name].find((m) => m.command === "betterGit.showHistory").when),
			["resourceScheme =~ /^(file|git|pullRequests-git)$/", "resourceScheme =~ /^(file|git|pullRequests-git)$/", "resourceScheme =~ /^(file|git|pullRequests-git)$/", "!explorerResourceIsFolder", "resourceScheme =~ /^(file|git|pullRequests-git)$/"],
		);

		// A Timeline diff opens at the line the cursor was on in that file
		const { vscode } = fake;
		const lines = (...names) => names.join("\n");
		const editor = (uri, text) => {
			const shown = { document: textDocument(uri, text), selection: new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0)), revealed: [] };
			shown.revealRange = (range, type) => shown.revealed.push([range.start.line, type]);
			return shown;
		};
		const version = (ref) => vscode.Uri.from({ scheme: "git", path: file.path, query: JSON.stringify({ path: file.path, ref }) });
		const inFront = (input) => (vscode.window.tabGroups.activeTabGroup.activeTab = { input });
		const at = (shown, line) => ((shown.selection = new vscode.Selection(new vscode.Position(line, 0), new vscode.Position(line, 0))), shown);
		// VS Code moving a diff's cursor to its first change, or you clicking
		const moves = (shown, line, kind = vscode.TextEditorSelectionChangeKind.Command) =>
			fake.fireSelection({ textEditor: at(shown, line), selections: [shown.selection], kind });
		const working = editor(file, lines("top", "new", "keep", "aim", "end"));
		inFront({ uri: file });
		await moves(working, 3, vscode.TextEditorSelectionChangeKind.Mouse);
		const older = editor(version("one"), lines("top", "keep", "aim", "end"));
		const oldest = editor(version("two"), lines("keep", "aim", "end"));
		inFront(new vscode.TabInputTextDiff(oldest.document.uri, older.document.uri));
		vscode.window.visibleTextEditors = [oldest, older];
		await fake.fireActiveEditor(older);
		check(
			"a Timeline diff puts the cursor on the same code on both sides, across the lines added above it, scrolling the newer side to put it in the middle",
			[older.selection.active.line, older.revealed, oldest.selection.active.line, oldest.revealed],
			[2, [[2, vscode.TextEditorRevealType.InCenter]], 1, []],
		);
		await moves(older, 0);
		await sleep(10);
		check("and puts it back when the diff moves its cursor to its first change", older.selection.active.line, 2);
		await fake.fireVisibleRanges({ textEditor: older, visibleRanges: [new vscode.Range(0, 0, 1, 0)] });
		await sleep(10);
		check("or scrolls away from it", older.revealed.length, 3);
		const next = editor(version("three"), lines("aim", "end"));
		inFront(new vscode.TabInputTextDiff(next.document.uri, oldest.document.uri));
		const after = editor(oldest.document.uri, oldest.document.getText());
		vscode.window.visibleTextEditors = [next, after];
		await fake.fireActiveEditor(after);
		check("and the next Timeline entry keeps it there", [after.selection.active.line, next.selection.active.line], [1, 0]);
		await moves(after, 2, vscode.TextEditorSelectionChangeKind.Keyboard);
		await moves(after, 0);
		await sleep(10);
		check("a cursor you move yourself stays where you put it", after.selection.active.line, 0);

		// The working file on foo, then two Timeline entries opening in the
		// same preview tab, with foo moving between the versions and the diff
		// jumping to its first change each time
		const method = (name) => [`function ${name}() {`, `  return '${name}';`, "}"];
		const shop = (...names) => names.flatMap(method).join("\n");
		const page = editor(file, shop("a", "b", "c", "foo", "d"));
		inFront({ uri: file });
		vscode.window.visibleTextEditors = [page];
		await fake.fireActiveEditor(page);
		await moves(page, 9, vscode.TextEditorSelectionChangeKind.Mouse);
		const newest = editor(version("newest"), shop("a", "b", "c", "foo", "d"));
		const middle = editor(version("middle"), shop("a", "foo", "b", "c", "d"));
		const first = editor(version("first"), shop("foo", "a", "b", "c", "d"));
		inFront(new vscode.TabInputTextDiff(middle.document.uri, newest.document.uri));
		vscode.window.visibleTextEditors = [middle, newest];
		await fake.fireActiveEditor(newest);
		await moves(newest, 3);
		await moves(middle, 3);
		await sleep(10);
		const middleAgain = editor(middle.document.uri, middle.document.getText());
		// The tab changes first, while the last diff's editors, its older side
		// at the address of this one's newer side, are still in view
		inFront(new vscode.TabInputTextDiff(first.document.uri, middle.document.uri));
		await fake.fireTabsChanged({ changed: [vscode.window.tabGroups.activeTabGroup.activeTab] });
		vscode.window.visibleTextEditors = [first, middleAgain];
		await fake.fireVisibleEditors();
		await moves(middleAgain, 0);
		await moves(first, 0);
		await sleep(10);
		check(
			"stepping to the next Timeline entry in the same preview tab stays on foo, wherever it moved",
			[newest, middle, middleAgain, first].map((e) => e.document.lineAt(e.selection.active.line).text),
			Array(4).fill("function foo() {"),
		);
		vscode.window.visibleTextEditors = [];
		vscode.window.tabGroups.activeTabGroup.activeTab = undefined;
	}
	{
		// Cherry-pick onto another branch, without checking it out
		const dir = repo();
		git(dir, "branch", "other", "main");
		git(dir, "branch", "busy", "main");
		git(dir, "worktree", "add", "-q", path.join(home, `busy-${count}`), "busy");
		commit(dir, "shared.txt", "one\n", "one");
		const { fake, api } = start(dir);
		await until(() => items(api).length === 4);
		const head = git(dir, "rev-parse", "HEAD");
		fake.answers.push((list) => ((fake.offered = list), "other"));
		await fake.run("betterGit.cherryPick", byName(api, "b")[0], byName(api, "c", "b"));
		check("cherry-pick offers local branches not checked out anywhere", fake.offered, ["main", "other"]);
		check(
			"and puts the selected commits on that branch, oldest first, leaving this one and its files alone",
			[git(dir, "log", "--format=%s", "other").split("\n"), git(dir, "rev-parse", "HEAD") === head, git(dir, "status", "--porcelain")],
			[["c", "b", "first"], true, ""],
		);
		check("using no worktree that stays", git(dir, "worktree", "list").split("\n").length, 2);
		check("and offers Undo", [lastMessage(fake).text, lastMessage(fake).items], ["Cherry-picked 2 commits onto other.", ["Undo"]]);
		const main = git(dir, "rev-parse", "main");
		fake.answers.push("main", "Undo");
		await fake.run("betterGit.cherryPick", byName(api, "a")[0]);
		await until(() => git(dir, "rev-parse", "main") === main);
		check("Undo moves that branch back", git(dir, "rev-parse", "main") === main, true);

		// A conflict on the other branch is aborted, naming the file
		git(dir, "branch", "conflicting", "main");
		const side = path.join(home, `side-${count}`);
		git(dir, "worktree", "add", "-q", side, "conflicting");
		commit(side, "shared.txt", "other\n", "other shared");
		git(dir, "worktree", "remove", side);
		const before = git(dir, "rev-parse", "conflicting");
		fake.answers.push("conflicting");
		await fake.run("betterGit.cherryPick", byName(api, "one")[0]);
		check(
			"a cherry-pick that conflicts is aborted, naming the file, and the branch is left as it was",
			[lastMessage(fake).text, git(dir, "rev-parse", "conflicting") === before, git(dir, "worktree", "list").split("\n").length],
			["Cherry-picking onto conflicting conflicts in shared.txt, so it was undone. Nothing was changed.", true, 2],
		);

		// Uncommitted changes stop it
		fs.writeFileSync(path.join(dir, "a.txt"), "changed\n");
		fake.answers.push("other");
		await fake.run("betterGit.cherryPick", byName(api, "a")[0]);
		check("uncommitted changes stop a cherry-pick", lastMessage(fake).text, "You have uncommitted changes. Commit or stash them first.");
		git(dir, "checkout", "--", "a.txt");

		// A revert that conflicts
		commit(dir, "shared.txt", "one\ntwo\n", "two");
		await api.commits.load();
		const now = git(dir, "rev-parse", "HEAD");
		await fake.run("betterGit.revert", byName(api, "one")[0]);
		check(
			"a revert that conflicts is aborted, naming the file",
			[lastMessage(fake).text, git(dir, "rev-parse", "HEAD") === now, git(dir, "status", "--porcelain")],
			["Reverting conflicts in shared.txt, so it was undone. Nothing was changed.", true, ""],
		);

		// Resetting past pushed commits asks first
		git(dir, "push", "-q", "-u", "origin", "feature");
		await api.commits.load();
		fake.answers.push(undefined);
		await fake.run("betterGit.reset", byName(api, "a")[0]);
		check("resetting past pushed commits asks once, in a modal, and stops on no", [lastMessage(fake).options.modal, git(dir, "rev-parse", "HEAD") === now], [true, true]);
	}
	{
		// Undo clicked after more commits leaves them alone
		const dir = repo();
		const { fake, api } = start(dir);
		await until(() => items(api).length === 3);
		let click;
		fake.answers.push(() => new Promise((resolve) => (click = resolve)));
		await fake.run("betterGit.revert", byName(api, "c")[0]);
		commit(dir, "later.txt", "later\n", "later");
		const head = git(dir, "rev-parse", "HEAD");
		click("Undo");
		await until(() => lastMessage(fake).level === "error");
		check(
			"Undo after newer commits refuses, keeping them",
			[lastMessage(fake).text, git(dir, "rev-parse", "HEAD") === head],
			["The branch has moved since, so Undo would lose newer commits. Nothing was changed.", true],
		);

		await api.commits.load();
		fake.answers.push(() => new Promise((resolve) => (click = resolve)));
		await fake.run("betterGit.reset", byName(api, "a")[0]);
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "recommitted");
		const recommitted = git(dir, "rev-parse", "HEAD");
		click("Undo");
		await until(() => lastMessage(fake).text.startsWith("The branch has moved"));
		check("and so does Undo after a reset", git(dir, "rev-parse", "HEAD") === recommitted, true);
	}
	{
		// Pushed under another name than the upstream
		const dir = repo();
		git(dir, "switch", "-q", "-c", "side", "origin/main");
		commit(dir, "x.txt", "x\n", "x");
		git(dir, "push", "-q", "origin", "side");
		commit(dir, "y.txt", "y\n", "y");
		const { api } = start(dir);
		await until(() => items(api).length === 2);
		check(
			"a commit on any remote branch counts as pushed, whatever the upstream",
			items(api).map((c) => [c.subject, c.pushed]),
			[["y", false], ["x", true]],
		);
	}
	{
		// A commit made after the list was drawn
		const dir = repo();
		const { fake, api } = start(dir);
		await until(() => items(api).length === 3);
		const [a, c] = byName(api, "a", "c");
		commit(dir, "late.txt", "late\n", "late");
		const head = git(dir, "rev-parse", "HEAD");
		await drag(fake, api, [a], c);
		check(
			"a rewrite from a list the branch has moved past is refused, dropping nothing",
			[lastMessage(fake).text, git(dir, "rev-parse", "HEAD") === head, items(api).map((x) => x.subject)],
			["The branch changed since the list was drawn. It's refreshed now; try again.", true, ["late", "c", "b", "a"]],
		);
	}
	{
		const { githubUrl } = load(path.join(__dirname, ".."), fakeVscode().vscode);
		check(
			"GitHub addresses in https and ssh form",
			[githubUrl("https://github.com/a/b.git", "1"), githubUrl("git@github.com:a/b", "1"), githubUrl("https://gitlab.com/a/b", "1")],
			["https://github.com/a/b/commit/1", "https://github.com/a/b/commit/1", undefined],
		);
	}
	{
		// On main, main and the open branches beside it: feature is pushed and
		// not merged, and an old branch is merged already
		const dir = repo();
		git(dir, "push", "-q", "origin", "feature");
		git(dir, "push", "-q", "origin", "main:merged-already");
		git(dir, "checkout", "-q", "main");
		const { fake, api } = start(dir);
		await until(() => fake.rows() && fake.rows().groups.length);
		const subjectsOf = (rows) => rows.groups.flatMap((g) => g.commits.map((c) => c.subject));
		check(
			"on the default branch the graph shows it and the open branches, with no picker and none of them the branch's own",
			[items(api).length, subjectsOf(fake.rows()), fake.rows().scopes, fake.rows().groups.flatMap((g) => g.commits).some((c) => c.own), fake.view.description, fake.rows().width],
			[0, ["c", "b", "a", "first"], undefined, false, "main and 1 open branch", 2],
		);
		const onMain = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject);
		check(
			"on the default branch too, main takes the first lane in grey from HEAD down, and a branch ahead of it on the same line takes a lane of its own, faint as main is focused",
			[onMain("first").graph.lane, onMain("first").graph.colour, onMain("first").graph.branch, onMain("first").graph.top, ["c", "b", "a"].map((s) => onMain(s).graph.lane)],
			[0, "main", "main", [[1, 0, 0, "feature", false, true]], [1, 1, 1]],
		);
		check("the open branches are only those not merged into it", api.commits.branches, ["origin/feature"]);
		const openRow = fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === "c");
		check("on the default branch, the open branches beside it keep their labels and their lanes' names", [openRow.refs, openRow.graph.branch], [[{ name: "feature", kind: "local", remotes: ["origin"] }], "feature"]);
		const asked = [];
		api.commits.repo = { owner: "example", repo: "project" };
		api.commits.openBranches = { at: 0 };
		api.commits.gh = async (command, args) => (asked.push(args), { err: null, out: JSON.stringify([{ number: 4, title: "Feature", head: { ref: "feature" } }, { number: 9, head: { ref: "from-a-fork" } }]) });
		const named = await api.commits.branchesBeside(dir, "origin/main");
		check(
			"with GitHub, the open pull requests name the branches, each one git can read, asked over REST rather than GraphQL",
			[asked, named],
			[[["api", "repos/example/project/pulls?state=open&per_page=20"]], ["origin/feature"]],
		);
		check("and they're asked once a minute at most", [await api.commits.branchesBeside(dir, "origin/main"), asked.length], [["origin/feature"], 1]);
	}
	{
		// On feature, with pull request #5, beside side, with pull request #7,
		// a local branch nobody pushed, and main, whose own commit came in by #3
		const dir = repo();
		git(dir, "push", "-q", "origin", "feature");
		git(dir, "checkout", "-q", "-b", "side", "main");
		commit(dir, "s.txt", "s\n", "side work");
		git(dir, "push", "-q", "origin", "side");
		git(dir, "checkout", "-q", "-b", "local-only", "main");
		commit(dir, "l.txt", "l\n", "local work");
		git(dir, "checkout", "-q", "main");
		commit(dir, "m.txt", "m\n", "landed (#3)");
		git(dir, "push", "-q", "origin", "main");
		git(dir, "checkout", "-q", "feature");
		git(dir, "config", "remote.origin.pushurl", git(dir, "remote", "get-url", "origin"));
		git(dir, "config", "remote.origin.url", "https://github.com/example/project.git");
		const { fake, api } = start(dir);
		api.commits.gh = async (command, args) => {
			if (args[0] === "api" && /\/pulls\?state=open/.test(args[1])) return { err: null, out: JSON.stringify([{ head: { ref: "feature" }, number: 5, title: "Feature work" }, { head: { ref: "side" }, number: 7 }]) };
			const query = args[3] || "";
			const repository = {};
			if (query.includes("pullRequests(headRefName"))
				[...query.matchAll(/headRefName: "([^"]+)"/g)].forEach(([, name], i) => (repository[`b${i}`] = { nodes: [{ number: name === "side" ? 7 : 0, state: "OPEN", mergeCommit: null }] }));
			return { err: null, out: JSON.stringify({ data: { repository } }) };
		};
		api.commits.openBranches = { at: 0 };
		await api.commits.load();
		await api.commits.ending;
		await settle();
		const rowOf = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject);
		check(
			"off the default branch, the graph draws the same branches as on it: the open pull requests' and the local ones",
			[api.commits.branches, ["side work", "local work", "landed", "c", "first"].map((s) => !!rowOf(s))],
			[["origin/side", "local-only"], [true, true, true, true, true]],
		);
		const faint = () => ["c", "a", "side work", "local work", "landed", "first"].map((s) => !!rowOf(s).dim);
		check("the branch checked out is focused: it and main are drawn in full, the others faint", faint(), [false, false, true, true, false, false]);
		check("main stays grey off it", [rowOf("landed").graph.colour, rowOf("first").graph.colour], ["main", "main"]);
		check(
			"a commit on a pull request's branch carries its number, labelled on the branch's newest commit only, and main's own commit the one its subject names",
			[rowOf("c").branchPull, rowOf("a").pull, rowOf("a").branchPull, rowOf("side work").branchPull, rowOf("local work").pull, rowOf("landed").pull, rowOf("landed").branchPull],
			[5, 5, undefined, 7, undefined, 3, undefined],
		);
		{
			const answered = () => fake.view.posted.filter((m) => m.type === "details");
			await fake.receive({ type: "details", sha: rowOf("c").sha, pull: 5 });
			await until(() => answered().length);
			const d = answered().at(-1);
			check(
				"a hovered commit's card gets its whole message, author and committer with their emails and times, the drawn branches holding it, and its pull request's title and state",
				[d.sha, d.message, [d.author.name, d.author.email], [d.committer.name, d.committer.email], d.author.time > 0 && d.committer.time > 0, d.branches, d.pull],
				[rowOf("c").sha, "c", ["Test", "test@example.com"], ["Test", "test@example.com"], true, ["feature"], { number: 5, title: "Feature work", state: "OPEN" }],
			);
			check(
				"and when each was, written as every hover writes a date and time",
				[d.author.when, d.committer.when],
				[require("../../shared/ago").at(d.author.time * 1000), require("../../shared/ago").at(d.committer.time * 1000)].map((w) => (/^\d{1,2} [A-Z][a-z]{2} \d{4}, \d\d:\d\d$/.test(w) ? w : "bad format")),
			);
			await fake.receive({ type: "details", sha: rowOf("first").sha });
			await until(() => answered().length === 2);
			check("a commit main and every branch hold names them all, main first, and with no pull request asks for none", [answered().at(-1).branches, answered().at(-1).pull], [["main", "feature", "side", "local-only"], undefined]);
			await fake.receive({ type: "details", sha: "0".repeat(40) });
			await settle();
			check("a commit the page doesn't show gets no answer", answered().length, 2);
		}
		await fake.receive({ type: "focus", branch: "side" });
		await settle();
		check("focusing another branch draws it in full and the one checked out faint, main still in full and grey", [faint(), fake.rows().focus, rowOf("first").graph.colour], [[true, true, false, true, false, false], "side", "main"]);
		await fake.receive({ type: "focus", branch: "side" });
		await settle();
		check("focusing it again gives the focus back to the branch checked out", [faint(), fake.rows().focus], [[false, false, true, true, false, false], undefined]);
		await fake.receive({ type: "focus", branch: "main" });
		await settle();
		check("focusing main leaves every other branch faint", [faint(), rowOf("landed").graph.colour], [[true, true, true, true, false, false], "main"]);
		await fake.receive({ type: "focus" });
		await settle();
		check("and no branch, as Escape sends, gives it back", [faint(), fake.rows().focus], [[false, false, true, true, false, false], undefined]);
		await fake.receive({ type: "focusPull", number: 7 });
		await settle();
		check("a pull request's label whose lane has no name focuses that pull request's branch", [faint(), fake.rows().focus], [[true, true, false, true, false, false], "origin/side"]);
		await fake.receive({ type: "focus" });
		await settle();
		await fake.receive({ type: "focus", branch: "local-only" });
		await settle();
		await api.commits.load();
		check("the focus stays on a reload", [faint(), fake.rows().focus], [[true, true, true, false, false, false], "local-only"]);
		git(dir, "branch", "-q", "-D", "local-only");
		await api.commits.load();
		check("and goes back to the branch checked out once its branch is gone", [fake.rows().focus, !!rowOf("c").dim], [undefined, false]);

		{
			// A branch whose newest commit sits below the first page of commits:
			// 150 newer ones on main
			const deep = repo();
			git(deep, "checkout", "-q", "main");
			const at = (i) => ({ env: { ...process.env, GIT_COMMITTER_DATE: `${1700000000 + i * 60} +0000`, GIT_AUTHOR_DATE: `${1700000000 + i * 60} +0000` } });
			for (let i = 0; i < 150; i++) childProcess.execFileSync("git", ["-C", deep, "commit", "-q", "--allow-empty", "-m", `main ${i}`], at(i + 10));
			git(deep, "push", "-q", "origin", "main");
			git(deep, "checkout", "-q", "-b", "old", "main~145");
			fs.writeFileSync(path.join(deep, "old.txt"), "old\n");
			git(deep, "add", "old.txt");
			childProcess.execFileSync("git", ["-C", deep, "commit", "-q", "-m", "old work"], at(16));
			git(deep, "checkout", "-q", "main");
			const d = start(deep);
			await until(() => d.fake.rows() && d.fake.rows().groups.length);
			const subjectsNow = () => d.fake.rows().groups.flatMap((g) => g.commits.map((c) => c.subject));
			check("a branch older than the first page of commits isn't loaded at first", subjectsNow().includes("old work"), false);
			const before = d.fake.view.posted.length;
			await d.fake.receive({ type: "focus", branch: "old" });
			await settle();
			const oldSha = git(deep, "rev-parse", "old");
			const sent = d.fake.view.posted.slice(before).filter((m) => m.type === "rows");
			check(
				"focusing it loads the list down to its newest commit and has the page scroll to it",
				[subjectsNow().includes("old work"), sent.some((m) => m.reveal === oldSha), d.fake.rows().focus],
				[true, true, "old"],
			);
			const later = d.fake.view.posted.length;
			await d.api.commits.load();
			check("the page is told to scroll there once", d.fake.view.posted.slice(later).some((m) => m.reveal), false);
		}

		await fake.run("betterGit.openPullRequestOnGitHub", { webviewSection: "commit", sha: rowOf("side work").sha, betterGitPull: 7 });
		check("Open Pull Request on GitHub opens the commit's pull request", fake.opened.at(-1), "https://github.com/example/project/pull/7");
		const menu = require("../package.json").contributes.menus["webview/context"].find((m) => m.command === "betterGit.openPullRequestOnGitHub");
		check("it's on a commit's right-click menu only when the commit has a pull request", /webviewSection == 'commit' && !betterGitMulti && betterGitPull$/.test(menu.when), true);

		check("a commit knows whether its pull request is still open", [rowOf("side work").pullOpen, rowOf("c").pullOpen, rowOf("landed").pullOpen], [true, true, undefined]);
		fake.vscode.commands.getCommands = async () => ["openProject.openPullRequest"];
		await fake.run("betterGit.openPullRequestInWorktree", { webviewSection: "commit", sha: rowOf("side work").sha, betterGitPull: 7, betterGitPullOpen: true });
		check(
			"Open Pull Request in Worktree opens an open pull request's branch in a worktree, by Open Project",
			fake.executed.at(-1),
			["openProject.openPullRequest", { html_url: "https://github.com/example/project/pull/7", merged: false }],
		);
		await fake.run("betterGit.openPullRequestInWorktreeAtLastCommit", { webviewSection: "commit", sha: rowOf("landed").sha, betterGitPull: 3, betterGitPullOpen: false });
		check(
			"and a merged or closed one's at its last commit",
			fake.executed.at(-1),
			["openProject.openPullRequest", { html_url: "https://github.com/example/project/pull/3", merged: true }],
		);
		const ran = fake.executed.length;
		fake.vscode.commands.getCommands = async () => [];
		await fake.run("betterGit.openPullRequestInWorktree", { webviewSection: "commit", sha: rowOf("side work").sha, betterGitPull: 7, betterGitPullOpen: true });
		await fake.run("betterGit.openPullRequestInWorktree", { webviewSection: "commit", sha: rowOf("first").sha, betterGitPull: 0 });
		check("without Open Project, or for a commit with no pull request, nothing runs", fake.executed.length, ran);
		const menus = require("../package.json").contributes.menus;
		const entry = (command) => menus["webview/context"].find((m) => m.command === command);
		check(
			"the right-click menu offers the worktree for an open pull request, and its last commit for a merged or closed one, only with a pull request and with Open Project there to open it",
			[
				/!betterGitMulti && betterGitPull && !betterGitPullEnded && betterGit\.openProject$/.test(entry("betterGit.openPullRequestInWorktree").when),
				/!betterGitMulti && betterGitPull && betterGitPullEnded && betterGit\.openProject$/.test(entry("betterGit.openPullRequestInWorktreeAtLastCommit").when),
				entry("betterGit.openPullRequestInWorktree").group === entry("betterGit.openPullRequestOnGitHub").group.replace(/@\d+$/, "@5"),
			],
			[true, true, true],
		);
		check(
			"their names say which",
			["betterGit.openPullRequestInWorktree", "betterGit.openPullRequestInWorktreeAtLastCommit"].map((c) => require("../package.json").contributes.commands.find((d) => d.command === c).title),
			["Open Pull Request in Worktree", "Open Pull Request in Worktree at Its Last Commit"],
		);
		check(
			"and neither is in the Command Palette",
			["betterGit.openPullRequestInWorktree", "betterGit.openPullRequestInWorktreeAtLastCommit"].map((c) => menus.commandPalette.find((m) => m.command === c).when),
			["false", "false"],
		);
	}
	{
		// gh's list of open pull requests fails, as it does past its newest 20
		// too: a commit's pull request is open or merged by its own answer
		const dir = repo();
		git(dir, "checkout", "-q", "-b", "side", "main");
		commit(dir, "s.txt", "s\n", "side work (#7)");
		git(dir, "push", "-q", "origin", "side");
		git(dir, "checkout", "-q", "feature");
		git(dir, "config", "remote.origin.pushurl", git(dir, "remote", "get-url", "origin"));
		git(dir, "config", "remote.origin.url", "https://github.com/example/project.git");
		const { fake, api } = start(dir);
		const viewed = [];
		api.commits.gh = async (command, args) => {
			if (args[0] === "api" && /\/pulls\?state=open/.test(args[1])) return { err: new Error("rate limited"), out: "" };
			if (args[0] === "pr" && args[1] === "view") return viewed.push(args[2]), { err: null, out: JSON.stringify({ state: args[2] === "9" ? "MERGED" : "OPEN" }) };
			const query = args[3] || "";
			const repository = {};
			if (query.includes("pullRequest(number:")) for (const [, i, n] of query.matchAll(/p(\d+): pullRequest\(number: (\d+)\)/g)) repository[`p${i}`] = n === "7" ? { number: 7, state: "OPEN", headRefName: "side" } : null;
			return { err: null, out: JSON.stringify({ data: { repository } }) };
		};
		api.commits.openBranches = { at: 0 };
		await api.commits.load();
		await settle();
		const rowOf = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject);
		check("with gh's open list failing, a commit naming an open pull request isn't taken for a merged one", [rowOf("side work") && rowOf("side work").pullEnded, rowOf("side work") && rowOf("side work").pull], [undefined, 7]);
		fake.vscode.commands.getCommands = async () => ["openProject.openPullRequest"];
		await fake.run("betterGit.openPullRequestInWorktree", { webviewSection: "commit", betterGitPull: 7 });
		await fake.run("betterGit.openPullRequestInWorktree", { webviewSection: "commit", betterGitPull: 9 });
		check(
			"a pull request whose state the menu didn't know is asked of GitHub: an open one opens on its branch, a merged one at its last commit",
			[fake.executed.at(-2)[1].merged, fake.executed.at(-1)[1].merged, viewed.includes("9")],
			[false, true, true],
		);
		await fake.run("betterGit.openPullRequestInWorktree", { webviewSection: "commit", betterGitPull: 9 });
		check("and asked once", viewed.filter((n) => n === "9").length, 1);
		const menu = require("../package.json").contributes.menus["webview/context"];
		check(
			"so the worktree entry shows for a pull request not known to be merged or closed",
			/betterGitPull && !betterGitPullEnded && betterGit\.openProject$/.test(menu.find((m) => m.command === "betterGit.openPullRequestInWorktree").when),
			true,
		);
	}
	{
		// A pull request's branch checked out, as gh pr checkout leaves it:
		// a local branch tracking origin/<name>, its commits older than 150
		// landed on main since
		const dir = repo();
		const dated = (when, subject) =>
			childProcess.execFileSync("git", ["-C", dir, "commit", "-q", "--allow-empty", "-m", subject], {
				stdio: "pipe",
				env: { ...process.env, GIT_AUTHOR_DATE: `${when} +0000`, GIT_COMMITTER_DATE: `${when} +0000` },
			});
		git(dir, "checkout", "-q", "-b", "inv/speed", "main");
		const day = 1767225600;
		for (let i = 0; i < 2; i++) dated(`@${day + i * 60}`, `speed ${i}`);
		git(dir, "push", "-q", "-u", "origin", "inv/speed");
		git(dir, "checkout", "-q", "main");
		for (let i = 0; i < 150; i++) dated(`@${day + 86400 + i * 60}`, `landed ${i}`);
		git(dir, "push", "-q", "origin", "main");
		git(dir, "branch", "-q", "-D", "inv/speed");
		git(dir, "checkout", "-q", "-b", "inv/speed", "--track", "origin/inv/speed");
		const { fake, api } = start(dir);
		await api.commits.load();
		await settle();
		const rowOf = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject);
		check(
			"with 150 newer commits on main, the list still reads down to HEAD, which carries its label, drawn in full",
			[!!rowOf("speed 1"), rowOf("speed 1") && (rowOf("speed 1").refs || []).some((r) => r.kind === "head"), rowOf("speed 1") && !!rowOf("speed 1").dim, typeof fake.rows().centre],
			[true, true, false, "number"],
		);
		const windowRows = () => fake.rows().groups.flatMap((g) => g.commits);
		const firstRow = windowRows()[0];
		await api.commits.counting;
		await settle();
		check(
			"once git has counted every commit, the page is told how many older ones are left below the list, none here",
			[fake.rows().older, api.commits.total, api.commits.total === fake.rows().newer + windowRows().length],
			[0, Number(git(dir, "rev-list", "--count", ...api.commits.refs, "--")), true],
		);
		// Go to main and Go to HEAD
		const mainTip = git(dir, "rev-parse", "origin/main");
		const headTip = git(dir, "rev-parse", "HEAD");
		const revealedSince = (from) => fake.view.posted.slice(from).filter((m) => m.type === "rows" && m.reveal).map((m) => m.reveal);
		let from = fake.view.posted.length;
		await fake.receive({ type: "goTo", to: "main" });
		await settle();
		check(
			"Go to main focuses main, loads its newest commit, which the window around HEAD left above, and scrolls to it",
			[fake.rows().focus, !!rowOf("landed 149"), revealedSince(from)],
			["main", true, [mainTip]],
		);
		from = fake.view.posted.length;
		await fake.receive({ type: "goTo", to: "head" });
		await settle();
		check(
			"Go to HEAD gives the focus back to the branch checked out, loads the window around HEAD again and scrolls to it",
			[fake.rows().focus, !!rowOf("speed 1"), revealedSince(from), windowRows().findIndex((c) => c.subject === "speed 1")],
			[undefined, true, [headTip], 50],
		);
		const newerAtFirst = fake.rows().newer;
		check(
			"it loads a window around HEAD, 50 commits above it, rather than every newer one, and says how many newer ones it left above",
			[windowRows().findIndex((c) => c.subject === "speed 1"), !!rowOf("landed 149"), newerAtFirst >= 100],
			[50, false, true],
		);
		check(
			"the lines coming down into the window's first row from the commits above it are dotted",
			[firstRow.graph.top.length > 0, firstRow.graph.top.every((line) => line[4] === true)],
			[true, true],
		);
		await fake.receive({ type: "newer" });
		await settle();
		check("Load newer commits loads the 100 just above the list", [fake.rows().newer, !!rowOf("speed 1")], [newerAtFirst - 100, true]);
		while (fake.rows().newer) {
			await fake.receive({ type: "newer" });
			await settle();
		}
		check("and again, down to the newest", [!!rowOf("landed 149"), !!rowOf("speed 1")], [true, true]);
		const first = fake.rows().centre;
		await api.commits.load();
		check("and a reload of the same checkout doesn't ask the page to scroll to HEAD again", fake.rows().centre, first);
		git(dir, "branch", "-q", "other", "main");
		await fake.receive({ type: "focus", branch: "other" });
		await settle();
		check("focusing another branch leaves the one checked out faint", [fake.rows().focus, !!(rowOf("speed 1") || {}).dim], ["other", true]);
		git(dir, "checkout", "-q", "main");
		git(dir, "checkout", "-q", "inv/speed");
		await api.commits.load();
		check("a reload on the same branch keeps that focus", fake.rows().focus, "other");
		git(dir, "checkout", "-q", "main");
		await api.commits.load();
		git(dir, "checkout", "-q", "inv/speed");
		await api.commits.load();
		check("checking out another branch gives the focus back to the branch checked out, and asks the page to scroll to HEAD again", [fake.rows().focus, !!(rowOf("speed 1") || {}).dim, fake.rows().centre > first], [undefined, false, true]);

		// A window reload keeps the focus, for the same checkout only
		const window1 = start(dir);
		await window1.api.commits.load();
		await window1.fake.receive({ type: "focus", branch: "other" });
		await settle();
		const window2 = start(dir, window1.context.workspaceState.values);
		await window2.api.commits.load();
		await settle();
		check("a window reload keeps the focused branch", window2.fake.rows().focus, "other");
		git(dir, "branch", "-q", "-D", "other");
		await window2.api.commits.load();
		const window3 = start(dir, window2.context.workspaceState.values);
		await window3.api.commits.load();
		check("and once that branch is gone it goes back to the one checked out, after a reload too", [window2.fake.rows().focus, window3.fake.rows().focus], [undefined, undefined]);
		git(dir, "branch", "-q", "other", "main");
		await window3.fake.receive({ type: "focus", branch: "other" });
		await settle();
		git(dir, "checkout", "-q", "main");
		const window4 = start(dir, window3.context.workspaceState.values);
		await window4.api.commits.load();
		check("a reload onto another checkout starts on the branch checked out", window4.fake.rows().focus, undefined);
		git(dir, "checkout", "-q", "inv/speed");

		// The same branch in a linked worktree, opened on its own
		const tree = path.join(home, `speed-tree-${count}`);
		git(dir, "checkout", "-q", "main");
		git(dir, "worktree", "add", "-q", tree, "inv/speed");
		const other = start(tree);
		await other.api.commits.load();
		await settle();
		const treeRow = other.fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === "speed 1");
		check("from a linked worktree too, HEAD is listed, labelled and drawn in full", [!!treeRow, treeRow && (treeRow.refs || []).some((r) => r.kind === "head"), treeRow && !!treeRow.dim], [true, true, false]);
		git(dir, "worktree", "remove", "--force", tree);

		// A filter changed and cleared again keeps the old HEAD listed, as does
		// "This branch only" switched back to all branches
		git(dir, "checkout", "-q", "inv/speed");
		const filters = start(dir);
		await filters.api.commits.load();
		await settle();
		const listed = () => filters.fake.rows().groups.flatMap((g) => g.commits).some((c) => c.subject === "speed 1");
		await filters.api.commits.setFilter({ query: "speed" });
		await filters.api.commits.setFilter({});
		const cleared = listed();
		await filters.api.commits.setFilter({});
		await filters.api.commits.setFilter({ branch: "all" });
		check("a search cleared, or the branch filter set back to all branches, keeps the old HEAD listed", [cleared, listed()], [true, true]);

		// Off that old branch, the list goes back to one page
		git(dir, "checkout", "-q", "inv/speed");
		const pages = start(dir);
		await pages.api.commits.load();
		await settle();
		const reached = pages.fake.rows().newer;
		git(dir, "checkout", "-q", "main");
		await pages.api.commits.load();
		const onMain = pages.fake.rows().groups.flatMap((g) => g.commits).length;
		check("checking out main afterwards lists the first page again, not the window it loaded around the old HEAD", [reached > 0, onMain, pages.fake.rows().newer], [true, 100, 0]);
		git(dir, "checkout", "-q", "inv/speed");

		// On a detached HEAD, each new commit, as a rebase or cherry-pick makes,
		// is the same checkout; checking out another commit is a new one
		git(dir, "branch", "-q", "aside", "main");
		git(dir, "checkout", "-q", "--detach", "inv/speed");
		const detached = start(dir);
		await detached.api.commits.load();
		await detached.fake.receive({ type: "focus", branch: "aside" });
		await settle();
		const centred = detached.fake.rows().centre;
		dated(`@${day + 500}`, "step 1");
		await detached.api.commits.load();
		dated(`@${day + 560}`, "step 2");
		await detached.api.commits.load();
		check("a detached HEAD moving forward keeps the focus, and doesn't scroll to HEAD again", [detached.fake.rows().focus, detached.fake.rows().centre], ["aside", centred]);
		git(dir, "checkout", "-q", "--detach", "main");
		await detached.api.commits.load();
		check("checking out another commit detached gives the focus back, and scrolls to HEAD again", [detached.fake.rows().focus, detached.fake.rows().centre > centred], [undefined, true]);
		git(dir, "checkout", "-q", "inv/speed");
	}
	{
		// On main, a local branch nobody pushed is drawn beside it, faint, with
		// main in full and grey
		const dir = repo();
		git(dir, "checkout", "-q", "main");
		const { fake, api } = start(dir);
		await until(() => fake.rows() && fake.rows().groups.length);
		await settle();
		const rowOf = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject);
		check("on main, a local branch is drawn beside it, faint, and main is in full and grey", [api.commits.branches, !!rowOf("c").dim, !!rowOf("first").dim, rowOf("first").graph.colour], [["feature"], true, false, "main"]);
	}
	{
		// On main with a commit of main's not pushed yet, and on a branch while
		// it's there: main's own commits are never faint, nor any piece of its line
		const dir = repo();
		git(dir, "checkout", "-q", "main");
		commit(dir, "m.txt", "m\n", "main, not pushed");
		const { fake, api } = start(dir);
		await until(() => fake.rows() && fake.rows().groups.length);
		await settle();
		const rows = () => fake.rows().groups.flatMap((g) => g.commits);
		const rowOf = (subject) => rows().find((c) => c.subject === subject);
		const faintMain = () =>
			rows().flatMap((c) => [...(c.graph ? [...c.graph.top, ...c.graph.bottom] : []), ...(c.through || []).map((t) => [t[0], t[0], ...t.slice(1)])]).some((piece) => piece[2] === "main" && piece[5] === true);
		check("on main, its commit not pushed yet is in full, grey, and none of main's line is faint", [!!rowOf("main, not pushed").dim, rowOf("main, not pushed").graph.colour, faintMain()], [false, "main", false]);
		await fake.receive({ type: "focus", branch: "feature" });
		await settle();
		check("with another branch focused, main's commit not pushed yet stays in full and none of main's line is faint", [!!rowOf("main, not pushed").dim, faintMain()], [false, false]);
		await fake.receive({ type: "focus" });
		await settle();
		git(dir, "checkout", "-q", "feature");
		await api.commits.load();
		await settle();
		check("and on another branch none of main's line is faint", [!!(rowOf("main, not pushed") || {}).dim, faintMain()], [false, false]);
	}
	{
		// A branch merged into main with a merge commit is on main's history but
		// not on main's own line: on another branch, its commits are faint like
		// any other branch's, and main's own line and merge commit stay in full
		const dir = repo();
		git(dir, "checkout", "-q", "-b", "joined", "main");
		commit(dir, "j1.txt", "j\n", "joined 1");
		commit(dir, "j2.txt", "j\n", "joined 2");
		git(dir, "checkout", "-q", "main");
		commit(dir, "m.txt", "m\n", "main own");
		git(dir, "merge", "-q", "--no-ff", "-m", "merge joined", "joined");
		git(dir, "push", "-q", "origin", "main");
		git(dir, "branch", "-q", "-D", "joined");
		git(dir, "checkout", "-q", "feature");
		const { fake } = start(dir);
		await until(() => fake.rows() && fake.rows().groups.length);
		await settle();
		const rowOf = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject);
		check(
			"on another branch, a merged branch's commits are faint, while main's own commits, its merge commit and the branch checked out are in full",
			["joined 1", "joined 2", "merge joined", "main own", "first", "c"].map((s) => !!(rowOf(s) || {}).dim),
			[true, true, false, false, false, false],
		);
	}
	{
		// On main, feature's pull request was squashed into one commit on main,
		// and another branch's pull request was closed without merging
		const dir = repo();
		git(dir, "push", "-q", "origin", "feature");
		git(dir, "checkout", "-q", "-b", "other", "main");
		commit(dir, "x.txt", "x\n", "x");
		git(dir, "push", "-q", "origin", "other");
		git(dir, "checkout", "-q", "main");
		git(dir, "merge", "-q", "--squash", "feature");
		git(dir, "commit", "-q", "-m", "feature work (#9)");
		git(dir, "push", "-q", "origin", "main");
		git(dir, "config", "remote.origin.pushurl", git(dir, "remote", "get-url", "origin"));
		git(dir, "config", "remote.origin.url", "https://github.com/example/project.git");
		const squash = git(dir, "rev-parse", "HEAD");
		const asked = [];
		let pulls = true;
		const { fake, api } = start(dir);
		api.commits.gh = async (command, args) => {
			if (args[0] === "api" && /\/pulls\?state=open/.test(args[1])) return { err: null, out: "[]" };
			const query = args[3];
			if (!query.includes("pullRequests(headRefName")) return { err: null, out: JSON.stringify({ data: { repository: {} } }) };
			asked.push([...query.matchAll(/headRefName: "([^"]+)"/g)].map((m) => m[1]));
			if (!pulls) return { err: new Error("gh: not signed in"), out: "" };
			const names = asked.at(-1);
			const repository = {};
			names.forEach((name, i) => {
				repository[`b${i}`] = { nodes: [name === "feature" ? { number: 9, state: "MERGED", mergeCommit: { oid: squash } } : { number: 10, state: "CLOSED", mergeCommit: null }] };
			});
			return { err: null, out: JSON.stringify({ data: { repository } }) };
		};
		api.commits.openBranches = { at: 0 };
		await api.commits.load();
		await api.commits.ending;
		const rowOf = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject);
		check("the branches beside main have their pull requests asked of GitHub in one query", asked.map((names) => [...names].sort()), [["feature", "other"]]);
		check(
			"a squashed branch is greyed out and labelled squashed into its pull request at its tip",
			[rowOf("c").ended, rowOf("c").faded, rowOf("c").graph.colour, ["b", "a"].map((s) => rowOf(s).faded)],
			[{ state: "MERGED", number: 9 }, true, "ended", [true, true]],
		);
		const dashedEnds = (row) => (row.graph.dashed || []).flatMap(([x1, y1, x2, y2]) => [y1, y2]).filter((y) => y === "dot");
		check(
			"a dashed line runs from the squashed branch's tip to the commit it became on main",
			[dashedEnds(rowOf("c")).length, dashedEnds(rowOf("feature work")).length, (rowOf("feature work").graph.dashed || []).every((d) => d[4] === "feature, squashed into #9")],
			[1, 1, true],
		);
		check(
			"a closed one is greyed out and labelled closed, with no line of its own",
			[rowOf("x").ended, rowOf("x").faded, (rowOf("x").graph.dashed || []).some((d) => d.includes("dot") || !d[4].startsWith("feature,"))],
			[{ state: "CLOSED", number: 10 }, true, false],
		);
		check("main and its commits stay as they are", [rowOf("feature work").faded, rowOf("feature work").graph.colour, rowOf("first").faded], [undefined, "main", undefined]);
		check("the pull requests are asked once a minute at most", [await api.commits.fetchEnded(dir, "origin/main", api.commits.branches), asked.length], [false, 1]);

		pulls = false;
		api.commits.ended = undefined;
		await api.commits.load();
		await api.commits.ending;
		check("with GitHub not answering, nothing is greyed out", [rowOf("c").ended, rowOf("c").faded, rowOf("x").faded], [undefined, undefined, undefined]);
	}
	{
		// On main, with one open pull request, and merged pull requests whose
		// merge commits are on main: feature squashed with its branch still on
		// origin, gone squashed with its branch deleted everywhere but its
		// commit still here, old squashed before ten more commits on main with
		// only its local branch left, joined merged with a merge commit, and
		// lost whose commit git here never had
		const dir = repo();
		git(dir, "push", "-q", "origin", "feature");
		const branchOff = (name, subject) => {
			git(dir, "checkout", "-q", "-b", name, "main");
			commit(dir, `${name}.txt`, `${name}\n`, subject);
		};
		const squash = (name, subject) => {
			git(dir, "checkout", "-q", "main");
			git(dir, "merge", "-q", "--squash", name);
			git(dir, "commit", "-q", "-m", subject);
			return git(dir, "rev-parse", "HEAD");
		};
		process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = "2026-01-01T12:00:00";
		branchOff("old", "old tip");
		const oldTip = git(dir, "rev-parse", "HEAD");
		const oldSquash = squash("old", "old work (#8)");
		process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = "2026-03-01T12:00:00";
		for (let i = 1; i <= 10; i++) commit(dir, "notes.txt", `${i}\n`, `notes ${i}`);
		delete process.env.GIT_AUTHOR_DATE;
		delete process.env.GIT_COMMITTER_DATE;
		branchOff("active", "active work");
		git(dir, "push", "-q", "origin", "active");
		branchOff("gone", "gone tip");
		const goneTip = git(dir, "rev-parse", "HEAD");
		branchOff("joined", "joined work");
		const joinedTip = git(dir, "rev-parse", "HEAD");
		git(dir, "checkout", "-q", "main");
		git(dir, "merge", "-q", "--no-ff", "-m", "Merge pull request #12 from example/joined", "joined");
		const joinedMerge = git(dir, "rev-parse", "HEAD");
		const featureSquash = squash("feature", "feature work (#9)");
		const goneSquash = squash("gone", "gone work (#11)");
		commit(dir, "lost.txt", "lost\n", "lost work (#14)");
		const lostSquash = git(dir, "rev-parse", "HEAD");
		git(dir, "push", "-q", "origin", "main");
		git(dir, "branch", "-q", "-D", "gone");
		git(dir, "config", "remote.origin.pushurl", git(dir, "remote", "get-url", "origin"));
		git(dir, "config", "remote.origin.url", "https://github.com/example/project.git");
		const pulls = {
			8: { number: 8, state: "MERGED", headRefName: "old", headRefOid: oldTip, mergeCommit: { oid: oldSquash } },
			9: { number: 9, state: "MERGED", headRefName: "feature", headRefOid: git(dir, "rev-parse", "feature"), mergeCommit: { oid: featureSquash } },
			11: { number: 11, state: "MERGED", headRefName: "gone", headRefOid: goneTip, mergeCommit: { oid: goneSquash } },
			12: { number: 12, state: "MERGED", headRefName: "joined", headRefOid: joinedTip, mergeCommit: { oid: joinedMerge } },
			14: { number: 14, state: "MERGED", headRefName: "lost", headRefOid: "f".repeat(40), mergeCommit: { oid: lostSquash } },
		};
		const byBranch = Object.fromEntries(Object.values(pulls).map((p) => [p.headRefName, p]));
		const askedNumbers = [];
		const { fake, api } = start(dir);
		api.commits.gh = async (command, args) => {
			if (args[0] === "api" && /\/pulls\?state=open/.test(args[1])) return { err: null, out: JSON.stringify([{ head: { ref: "active" } }]) };
			const query = args[3];
			const repository = {};
			if (query.includes("pullRequest(number:"))
				for (const [, i, n] of query.matchAll(/p(\d+): pullRequest\(number: (\d+)\)/g)) {
					askedNumbers.push(Number(n));
					repository[`p${i}`] = pulls[n] || null;
				}
			else if (query.includes("pullRequests(headRefName"))
				[...query.matchAll(/headRefName: "([^"]+)"/g)].forEach(([, name], i) => (repository[`b${i}`] = { nodes: byBranch[name] ? [{ ...byBranch[name], mergeCommit: byBranch[name].mergeCommit }] : [] }));
			return { err: null, out: JSON.stringify({ data: { repository } }) };
		};
		api.commits.openBranches = { at: 0 };
		const settled = async () => {
			await api.commits.load();
			let merging;
			do {
				merging = api.commits.merging;
				await merging;
			} while (merging !== api.commits.merging);
			await api.commits.ending;
		};
		api.commits.limit = 14;
		await settled();
		const rowOf = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject);
		check(
			"beside main: the open branch, then the merged ones whose merge commit is loaded, newest first, by their remote copy or, with that gone, their last commit, then the local branches not merged into main; none already on main or that git here lacks",
			api.commits.branches,
			["origin/active", "origin/gone", "origin/feature", "old"],
		);
		check(
			"a squashed branch is greyed out and labelled squashed into its pull request, with its branch deleted too",
			[rowOf("c") && rowOf("c").ended, rowOf("gone tip") && rowOf("gone tip").ended, rowOf("gone tip") && rowOf("gone tip").faded],
			[{ state: "MERGED", number: 9 }, { state: "MERGED", number: 11 }, true],
		);
		check("the deleted branch's tip is labelled with its name", rowOf("gone tip") && rowOf("gone tip").refs, [{ name: "origin/gone", kind: "remote" }]);
		check("the open branch stays as it is", [rowOf("active work") && rowOf("active work").ended, rowOf("active work") && rowOf("active work").faded], [undefined, undefined]);
		check("a merged branch whose merge commit isn't loaded yet is drawn only as the local branch it still is", [api.commits.branches.includes("old"), !!rowOf("old work")], [true, false]);
		api.commits.limit = 200;
		await settled();
		check("loading older commits brings its merge commit, and it's labelled squashed into its pull request", [api.commits.branches, rowOf("old tip") && rowOf("old tip").ended], [["origin/active", "origin/gone", "origin/feature", "old"], { state: "MERGED", number: 8 }]);
		check("each pull request number is asked of GitHub once", [askedNumbers.length, new Set(askedNumbers).size], [5, 5]);
	}
	{
		// On main, rewritten after its pull requests merged, as re-signing every
		// commit does: GitHub still names the merge commits from before, which
		// main no longer has. kept squashed with only its local branch left,
		// and lone squashed with only its last commit left
		const dir = repo();
		const branchOff = (name, subject) => {
			git(dir, "checkout", "-q", "-b", name, "main");
			commit(dir, `${name}.txt`, `${name}\n`, subject);
			return git(dir, "rev-parse", "HEAD");
		};
		const squash = (name, subject) => {
			git(dir, "checkout", "-q", "main");
			git(dir, "merge", "-q", "--squash", name);
			git(dir, "commit", "-q", "-m", subject);
			return git(dir, "rev-parse", "HEAD");
		};
		const keptTip = branchOff("kept", "kept tip");
		const keptBefore = squash("kept", "kept work (#21)");
		const loneTip = branchOff("lone", "lone tip");
		const loneBefore = squash("lone", "lone work (#22)");
		git(dir, "branch", "-q", "-D", "lone");
		process.env.FILTER_BRANCH_SQUELCH_WARNING = "1";
		git(dir, "filter-branch", "-f", "--env-filter", 'export GIT_COMMITTER_DATE="2026-02-02T12:00:00"', "--", "main");
		delete process.env.FILTER_BRANCH_SQUELCH_WARNING;
		const keptAfter = git(dir, "log", "--format=%H", "-1", "--grep=#21", "main");
		git(dir, "push", "-q", "-f", "origin", "main");
		git(dir, "config", "remote.origin.pushurl", git(dir, "remote", "get-url", "origin"));
		git(dir, "config", "remote.origin.url", "https://github.com/example/project.git");
		const pulls = {
			21: { number: 21, state: "MERGED", headRefName: "kept", headRefOid: keptTip, mergeCommit: { oid: keptBefore } },
			22: { number: 22, state: "MERGED", headRefName: "lone", headRefOid: loneTip, mergeCommit: { oid: loneBefore } },
		};
		const byBranch = Object.fromEntries(Object.values(pulls).map((p) => [p.headRefName, p]));
		const { fake, api } = start(dir);
		api.commits.gh = async (command, args) => {
			if (args[0] === "api" && /\/pulls\?state=open/.test(args[1])) return { err: null, out: "[]" };
			const query = args[3];
			const repository = {};
			if (query.includes("pullRequest(number:")) for (const [, i, n] of query.matchAll(/p(\d+): pullRequest\(number: (\d+)\)/g)) repository[`p${i}`] = pulls[n] || null;
			else if (query.includes("pullRequests(headRefName")) [...query.matchAll(/headRefName: "([^"]+)"/g)].forEach(([, name], i) => (repository[`b${i}`] = { nodes: byBranch[name] ? [byBranch[name]] : [] }));
			return { err: null, out: JSON.stringify({ data: { repository } }) };
		};
		api.commits.openBranches = { at: 0 };
		let merging;
		await api.commits.load();
		do {
			merging = api.commits.merging;
			await merging;
		} while (merging !== api.commits.merging);
		await api.commits.ending;
		const rowOf = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject);
		const dashedEnds = (row) => (row && row.graph && row.graph.dashed ? row.graph.dashed : []).flatMap(([x1, y1, x2, y2]) => [y1, y2]).filter((y) => y === "dot");
		check(
			"with main rewritten after the merges, the merged branches are still drawn beside it, by their local branch or their last commit, from the commits on main that name their pull requests",
			[keptBefore !== keptAfter, api.commits.branches, rowOf("kept tip") && rowOf("kept tip").ended, rowOf("lone tip") && rowOf("lone tip").ended],
			[true, ["origin/lone", "kept", "feature"], { state: "MERGED", number: 21 }, { state: "MERGED", number: 22 }],
		);
		const onMain = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject && c.sha === git(dir, "log", "--format=%H", "-1", `--grep=${subject}`, "main"));
		check(
			"their commits GitHub has through the merged pull request are merged, not unpushed",
			[rowOf("kept tip") && [rowOf("kept tip").pushed, rowOf("kept tip").merged], rowOf("lone tip") && [rowOf("lone tip").pushed, rowOf("lone tip").merged]],
			[[false, true], [false, true]],
		);
		check("each one's dashed line runs to the commit on main that names its pull request", [dashedEnds(rowOf("kept tip")).length, dashedEnds(onMain("kept work")).length, dashedEnds(onMain("lone work")).length], [1, 1, 1]);
		check("the commit each pull request squashed into main says the branch it was merged from", [onMain("kept work").mergedFrom, onMain("lone work").mergedFrom, rowOf("kept tip").mergedFrom], ["kept", "lone", undefined]);

		// Off main, on a branch made from the merged one, its deleted remote
		// copy leaves its commits on no remote
		git(dir, "checkout", "-q", "-b", "next", "kept");
		commit(dir, "next.txt", "next\n", "next work");
		await api.commits.load();
		do {
			merging = api.commits.merging;
			await merging;
		} while (merging !== api.commits.merging);
		await api.commits.load();
		check(
			"off main too, a merged pull request's commits are merged, and the branch's own are not pushed",
			[rowOf("kept tip") && [rowOf("kept tip").pushed, rowOf("kept tip").merged], rowOf("next work") && [rowOf("next work").pushed, !!rowOf("next work").merged]],
			[[false, true], [false, false]],
		);
		check("and main's squashed commits still say the branch they were merged from", [rowOf("kept work") && rowOf("kept work").mergedFrom, rowOf("lone work") && rowOf("lone work").mergedFrom], ["kept", "lone"]);
	}

	{
		// Search and filters, on a branch with commits by two people over days
		const dir = repo();
		const day = (date) => ({ GIT_AUTHOR_DATE: `${date}T12:00:00`, GIT_COMMITTER_DATE: `${date}T12:00:00` });
		const commitAs = (file, subject, env, ...more) => {
			fs.writeFileSync(path.join(dir, file), `${file}\n`);
			git(dir, "add", file);
			childProcess.execFileSync("git", ["-C", dir, "commit", "-q", "-m", subject, ...more], { env: { ...process.env, ...env }, stdio: "pipe" });
		};
		commitAs("p.txt", "parser speed (#41)", { ...day("2026-03-02"), GIT_AUTHOR_NAME: "Ana", GIT_AUTHOR_EMAIL: "ana@example.com" });
		commitAs("q.txt", "queue fix", day("2026-03-05"), "-m", "Co-authored-by: Ana <ana@example.com>");
		commitAs("r.txt", "readme words", day("2026-03-09"));
		const { fake, api } = start(dir);
		await until(() => items(api).length === 6);
		await settle();
		const subjectsOf = () => fake.rows().groups.flatMap((g) => g.commits.map((c) => c.subject));
		check(
			"the author filter offers everyone the list shows, co-authors too, by name",
			fake.rows().authors.map((p) => [p.name, p.email]),
			[["Ana", "ana@example.com"], ["Test", "test@example.com"]],
		);
		const filterBy = async (filter, kept = filter) => {
			await fake.receive({ type: "filter", filter });
			await settle();
			await untilFiltered(fake, kept);
		};
		await filterBy({ query: "PARSER" });
		check("the search matches a commit's message whatever its case, and its line runs dotted over the commits it leaves out", [subjectsOf(), fake.rows().width, fake.rows().groups[0].commits[0].graph.bottom[0][4]], [["parser speed"], 1, true]);
		const below = Number(git(dir, "rev-list", "--count", `${git(dir, "log", "--format=%H", "--grep=^parser speed", "-1")}^`));
		const hiddenRows = () => fake.rows().groups.flatMap((g) => g.hidden || []);
		check("a row under it stands for the commits left out there, with how many", hiddenRows().map((h) => [h.count, !!h.revealed, h.through.map((t) => t[3])]), [[below, false, [true]]]);
		await fake.receive({ type: "reveal", key: hiddenRows()[0].key });
		await settle();
		const fadedOf = () => fake.rows().groups.flatMap((g) => g.commits.map((c) => [c.subject, !!c.faded]));
		check(
			"showing them draws them in its place, faded, joined by solid lines, and the row hides them again",
			[fadedOf().length, fadedOf()[0], fadedOf().slice(1).every(([, faded]) => faded), fake.rows().groups[0].commits[0].graph.bottom[0][4], hiddenRows().map((h) => [h.count, !!h.revealed])],
			[below + 1, ["parser speed", false], true, undefined, [[below, true]]],
		);
		await fake.receive({ type: "conceal", key: hiddenRows()[0].key });
		await settle();
		check("hiding them puts the row back", [subjectsOf(), hiddenRows().map((h) => [h.count, !!h.revealed])], [["parser speed"], [[below, false]]]);
		await filterBy({ query: "#41" });
		check("a pull request number finds its commit", subjectsOf(), ["parser speed"]);
		const first = git(dir, "rev-parse", "main");
		await filterBy({ query: first.slice(0, 7) });
		check("the start of a SHA finds that commit, even one past the loaded page", subjectsOf(), ["first"]);
		await filterBy({ author: "ana@example.com" });
		check("an author finds the commits they wrote or co-wrote", subjectsOf(), ["queue fix", "parser speed"]);
		await filterBy({ query: "queue", author: "ana@example.com" });
		check("the search and the author filter both apply", subjectsOf(), ["queue fix"]);
		await filterBy({ since: "2026-03-03", until: "2026-03-05" });
		check("the dates keep the commits from those days, both ends kept", subjectsOf(), ["queue fix"]);
		await filterBy({ author: "ana@example.com", since: "2026-03-01" });
		api.commits.limit = 1;
		await api.commits.load();
		check("a filtered list still comes a page at a time", [subjectsOf(), fake.rows().more], [["queue fix"], true]);
		await fake.receive({ type: "more" });
		await settle();
		check("and Show more adds the next page of it", [subjectsOf(), fake.rows().more], [["queue fix", "parser speed"], false]);
		await filterBy({ query: "nothing like this" });
		check("a search with no match says so", [subjectsOf(), fake.rows().message], [[], "No commits match the search and filters."]);
		await filterBy({});
		check("clearing them brings back the whole list and its graph", [subjectsOf().length > 1, fake.rows().width > 0, fake.rows().message], [true, true, undefined]);

		await fake.run("betterGit.search");
		check("Cmd+F puts the keys in the search box", fake.view.posted.at(-1), { type: "focusSearch" });
		const pkg = require("../package.json").contributes;
		check(
			"an overlay's header names no internal webview address on hover: VS Code's label for a webview panel's address is blank",
			pkg.resourceLabelFormatters,
			[{ scheme: "webview-panel", formatting: { label: "", separator: "/" } }],
		);
		check(
			"the view has its own Commits icon in the activity bar, and Cmd+F is the search's key there and in the overlay",
			[pkg.viewsContainers.activitybar[0], pkg.views.betterGit[0].name, fs.existsSync(path.join(__dirname, "..", "media", "commits.svg")), pkg.keybindings[0].mac || pkg.keybindings[0].key, pkg.keybindings[0].when],
			[{ id: "betterGit", title: "Commits", icon: "media/commits.svg" }, "Commits", true, "cmd+f", "focusedView == 'betterGit.view' || activeWebviewPanelId == 'betterGit.overlay' && !focusedView && !terminalFocus"],
		);
		const html = fake.view.webview.html;
		check(
			"the page has the search box and the author and date filters, every button with a tooltip",
			[/id="query"/.test(html), /id="author"/.test(html), /id="since"/.test(html), /id="until"/.test(html), [...html.matchAll(/<button[^>]*>/g)].every((m) => /title="[^"]+"/.test(m[0]))],
			[true, true, true, true, true],
		);
	}

	{
		// Loads asked for while one runs share one more load after it
		const dir = repo();
		const { fake, api } = start(dir);
		await until(() => items(api).length === 3);
		await settle();
		let fetches = 0;
		const fetch = api.commits.fetch.bind(api.commits);
		api.commits.fetch = () => (fetches++, fetch());
		const first = api.commits.load();
		commit(dir, "d.txt", "d\n", "d");
		const [second, third] = [api.commits.load(), api.commits.load()];
		await Promise.all([first, second, third]);
		check(
			"three loads asked for at once run twice, and the later ones see the new commit",
			[fetches, second === third, (await third).commits.map((c) => c.subject)],
			[2, true, ["d", "c", "b", "a"]],
		);

		// The view opening while a load runs takes that load's list
		fetches = 0;
		const running = api.commits.load();
		const joined = api.commits.load({ join: true });
		await joined;
		check("the view opening during a load adds no load", [fetches, joined === running], [1, true]);

		// Git changes and window focuses load once, 500 ms after the last
		fetches = 0;
		for (let i = 0; i < 5; i++) {
			fake.fireWindowState({ focused: true });
			await sleep(50);
		}
		await sleep(300);
		const early = fetches;
		await sleep(400);
		await settle();
		check("five window focuses in a row load once, after a wait", [early, fetches], [0, 1]);

		fetches = 0;
		fake.view.visible = false;
		fake.fireWindowState({ focused: true });
		await sleep(700);
		check("a focus while the view is hidden loads nothing", fetches, 0);
	}

	{
		const page = require("../commits-page");
		const day = 86400;
		check(
			"times read as GitHub's do",
			[page.relative(0, 30), page.relative(0, 300), page.relative(0, 1.5 * day), page.relative(0, 8 * day), page.relative(0, 400 * day)],
			["just now", "5 minutes ago", "yesterday", "last week", `on ${new Date(0).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`],
		);
		check("a subject ending (#287) gives its pull request", [page.splitSubject("fix: a thing (#287)"), page.splitSubject("fix: a thing")], [{ text: "fix: a thing", pr: 287 }, { text: "fix: a thing", pr: undefined }]);
		check(
			"co-authors come from the trailers, each name and email",
			page.coAuthors("Ivo Quill <ivo@example.com>\x1dAri <ari@example.com>"),
			[{ name: "Ivo Quill", email: "ivo@example.com" }, { name: "Ari", email: "ari@example.com" }],
		);
		const commitOf = (sha, time, extra = {}) => ({ sha, short: sha.slice(0, 7), subject: `change ${sha} (#12)`, author: "Sam", email: "sam@example.com", coAuthors: [], time, pushed: true, ...extra });
		const drawn = page.groups(
			[commitOf("c3", 2 * day + 60, { coAuthors: [{ name: "Mo", email: "mo@example.com" }, { name: "Sam", email: "SAM@example.com" }] }), commitOf("c2", 2 * day), commitOf("c1", 3600)],
			(name) => `avatar of ${name}`,
			10 * day,
		);
		check(
			"rows group by day, newest first, with the author and each co-author once, their avatars, and the pull request apart from the subject",
			[drawn.map((g) => g.commits.map((c) => c.sha)), drawn[0].commits[0].byline, drawn[0].commits[0].avatars, drawn[0].commits[0].subject, drawn[0].commits[0].pr],
			[[["c3", "c2"], ["c1"]], "Sam and Mo · last week", [{ name: "Sam", title: "Sam: author", src: "avatar of Sam" }, { name: "Mo", title: "Mo: co-author", src: "avatar of Mo" }], "change c3", 12],
		);
		check("three or more authors are listed with commas", page.names(["Sam", "Mo", "Ari"]), "Sam, Mo and Ari");
		const at = (sha, ...parents) => ({ sha, parents });
		check(
			"a straight run of commits is one lane, the newest with no line above it and the oldest with one going on below",
			page.lanes([at("c", "b"), at("b", "a"), at("a", "z")]),
			{
				rows: [
					{ lane: 0, colour: 0, top: [], bottom: [[0, 0, 0]] },
					{ lane: 0, colour: 0, top: [[0, 0, 0]], bottom: [[0, 0, 0]] },
					{ lane: 0, colour: 0, top: [[0, 0, 0]], bottom: [[0, 0, 0]] },
				],
				width: 1,
			},
		);
		check(
			"a merge opens a second lane for its other parent, and the lanes join again at the commit both come from",
			page.lanes([at("m", "b", "f"), at("f", "a"), at("b", "a"), at("a")]),
			{
				rows: [
					{ lane: 0, colour: 0, top: [], bottom: [[0, 0, 0], [0, 1, 1]] },
					{ lane: 1, colour: 1, top: [[0, 0, 0], [1, 1, 1]], bottom: [[0, 0, 0], [1, 1, 1]] },
					{ lane: 0, colour: 0, top: [[0, 0, 0], [1, 1, 1]], bottom: [[1, 1, 1], [0, 0, 0]] },
					{ lane: 0, colour: 0, top: [[0, 0, 0], [1, 0, 1]], bottom: [] },
				],
				width: 2,
			},
		);
		const tip = (sha, parent, name) => ({ sha, parents: [parent], refs: [{ name, kind: "local" }] });
		const kept = page.lanes([tip("x", "m", "topic"), tip("m", "o", "main"), tip("o", "n", "old-topic"), at("n")], 5, { trunk: { sha: "m", name: "main" } });
		check(
			"the default branch's lane keeps its grey and its name past another branch's tip on it, and that colour is never another lane's",
			[kept.rows.map((r) => [r.lane, r.colour, r.branch])],
			[[[1, 0, "topic"], [0, "main", "main"], [0, "main", "main"], [0, "main", "main"]]],
		);
		const merged = page.lanes([at("h", "g"), at("g", "b", "m"), at("e1", "e2"), at("e2", "z"), at("m", "z"), at("b", "z"), at("z")], page.LANES, { trunk: { sha: "m", name: "main" } });
		check(
			"a merge of the default branch draws its line all the way down to the default branch's commit, past another branch's commits in between",
			[merged.rows.slice(2, 5).map((r) => r.top.some(([from, to]) => from === 0 && to === 0)), merged.rows.slice(2, 4).map((r) => r.bottom.some(([from, to]) => from === 0 && to === 0))],
			[[true, true, true], [true, true]],
		);
		const tips = Array.from({ length: 8 }, (_, i) => tip(`t${i}`, "base", `topic-${i}`));
		const eight = page.lanes([...tips, at("base")]);
		check(
			"eight branches side by side each get a column of their own, so no branch's line runs through another's dot",
			[eight.rows.slice(0, 8).map((r) => r.lane), eight.width],
			[[0, 1, 2, 3, 4, 5, 6, 7], 8],
		);
		const wide = page.lanes([at("o", "p1", "p2", "p3", "p4")], 2);
		check(
			"lanes past the cap share one last column, so a narrow view stays narrow",
			[wide.rows[0].bottom, wide.width],
			[[[0, 0, 0], [0, 1, 1], [0, 2, 2], [0, 2, 3]], 3],
		);
		const placed = page.groups([commitOf("c3", 2 * day + 60, { parents: ["c2"] }), commitOf("c2", 2 * day, { parents: ["c1"] }), commitOf("c1", 3600, { parents: [] })], undefined, 10 * day, new Set(["c3"]));
		check(
			"each row carries its piece of the graph and whether it's the branch's own, and a day's heading carries the lanes passing it",
			[placed[0].commits.map((c) => [c.own, c.graph.lane]), placed[0].through, placed[1].through],
			[[[true, 0], [false, 0]], [], [[0, 0]]],
		);
		const node = (state, nodes, isValid) => ({ signature: { isValid, state: isValid ? "VALID" : "UNKNOWN_KEY" }, statusCheckRollup: { state, contexts: { totalCount: nodes.length, nodes } } });
		check(
			"checks count the passed ones of all of them, a failure or one still running shows as such, a valid signature is Verified, and one GitHub couldn't verify says why",
			[
				page.statusOf(node("SUCCESS", [{ __typename: "CheckRun", conclusion: "SUCCESS" }, { __typename: "CheckRun", conclusion: "SKIPPED" }, { __typename: "StatusContext", state: "SUCCESS" }], true)),
				page.statusOf(node("FAILURE", [{ __typename: "CheckRun", conclusion: "FAILURE" }, { __typename: "CheckRun", conclusion: "SUCCESS" }], false)),
				page.statusOf(node("PENDING", [{ __typename: "CheckRun", conclusion: null }], false)),
				page.statusOf({ signature: null, statusCheckRollup: null }),
			],
			[
				{ state: "success", passed: 3, total: 3, verified: true, signed: true },
				{ state: "failure", passed: 1, total: 2, verified: false, signed: true, reason: "unknown key" },
				{ state: "pending", passed: 0, total: 1, verified: false, signed: true, reason: "unknown key" },
				{ state: undefined, passed: 0, total: 0, verified: false, signed: false },
			],
		);
	}
	{
		// A commit with co-authors, on a branch pushed to a GitHub origin
		const dir = repo();
		fs.writeFileSync(path.join(dir, "d.txt"), "d\n");
		git(dir, "add", "d.txt");
		git(dir, "commit", "-q", "-m", "d (#7)", "-m", "Co-authored-by: Ivo Quill <ivo@example.com>");
		git(dir, "push", "-q", "-u", "origin", "feature");
		git(dir, "config", "remote.origin.pushurl", git(dir, "remote", "get-url", "origin"));
		git(dir, "config", "remote.origin.url", "https://github.com/example/project.git");
		const { fake, api } = start(dir);
		const asked = [];
		const answers = [];
		api.commits.gh = async (command, args) => {
			asked.push([command, ...args.slice(0, 3)]);
			const query = args[3];
			const shas = [...query.matchAll(/oid: "([0-9a-f]+)"/g)].map((m) => m[1]);
			const repository = {};
			shas.forEach((sha, i) => {
				const state = answers.length ? answers.shift() : "SUCCESS";
				repository[`c${i}`] = { signature: { isValid: true }, statusCheckRollup: { state, contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", conclusion: state === "SUCCESS" ? "SUCCESS" : null }] } } };
			});
			return { err: null, out: JSON.stringify({ data: { repository } }) };
		};
		await until(() => items(api).length === 4);
		await api.commits.load();
		await api.commits.checking;
		const [d] = byName(api, "d (#7)");
		check("a commit's co-authors are read from its trailers", d.coAuthors, [{ name: "Ivo Quill", email: "ivo@example.com" }]);
		const drawnRow = fake.rows().groups[0].commits.find((x) => x.sha === d.sha);
		check("and join its byline, its pull request taken out of the subject", [drawnRow.subject, drawnRow.pr, drawnRow.byline], ["d", 7, "Test and Ivo Quill · just now"]);
		const statuses = fake.view.posted.filter((m) => m.type === "statuses").at(-1);
		check(
			"once the rows are drawn, every pushed commit's checks are asked of GitHub in one gh call and sent to the page",
			[asked.at(-1), Object.keys(statuses.statuses).length, statuses.statuses[d.sha].state, statuses.statuses[d.sha].verified, fake.rows().github],
			[["gh", "api", "graphql", "-f"], 5, "success", true, true],
		);
		const calls = asked.length;
		await api.commits.load();
		await api.commits.checking;
		check("a commit whose checks have finished isn't asked again", asked.length, calls);

		fake.vscode.commands.getCommands = async () => ["pullRequests.openOverview"];
		await fake.receive({ type: "pullRequest", number: 7 });
		check("a pull request link opens its overview when the pull-requests extension is there", fake.executed.at(-1), ["pullRequests.openOverview", { number: 7 }]);
		fake.vscode.commands.getCommands = async () => [];
		await fake.receive({ type: "pullRequest", number: 7 });
		check("and GitHub when it isn't", fake.opened.at(-1), "https://github.com/example/project/pull/7");
		await fake.receive({ type: "browse", sha: d.sha });
		check("the browse button opens the repository at that commit on GitHub", fake.opened.at(-1), `https://github.com/example/project/tree/${d.sha}`);

		api.commits.gh = async () => ({ err: new Error("gh: not found"), out: "" });
		api.commits.statuses = {};
		const before = fake.view.posted.filter((m) => m.type === "statuses").length;
		await api.commits.load();
		await api.commits.checking;
		check("with no gh the rows still draw, with no checks", [items(api).length, fake.view.posted.filter((m) => m.type === "statuses").length], [4, before]);

		// The same page in VS Code's floating overlay, from Cmd+6
		const opening = fake.run("betterGit.openOverlay");
		check("the overlay is asked for while its page opens", fake.vscode.workspace.getConfiguration("workbench.editor").get("useModal"), "all");
		await opening;
		await settle();
		const panel = fake.panels.at(-1);
		await panel.receive({ type: "ready" });
		await settle();
		const overlayRows = panel.posted.filter((m) => m.type === "rows").at(-1);
		check(
			"Cmd+6 opens the same page in the overlay, with the same rows, then puts the overlay setting back",
			[panel.viewType, panel.webview.html.includes('<body class="overlay">'), /media\/commits\.js/.test(panel.webview.html), overlayRows.groups[0].commits.map((x) => x.sha), fake.vscode.workspace.getConfiguration("workbench.editor").get("useModal")],
			["betterGit.overlay", true, true, fake.rows().groups[0].commits.map((x) => x.sha), undefined],
		);
		await fake.run("betterGit.openOverlay");
		check("Cmd+6 again shows the same overlay", [fake.panels.filter((p) => p.viewType === "betterGit.overlay").length, panel.revealed], [1, 1]);
		await panel.receive({ type: "copy", sha: d.sha });
		await panel.receive({ type: "select", shas: [d.sha] });
		check("copying or selecting keeps the overlay open", [panel.disposed, fake.clipboardText], [false, d.sha]);
		await panel.receive({ type: "open", sha: d.sha });
		await settle();
		check("opening a commit closes the overlay first, then opens its changes", [panel.disposed, fake.executed.at(-1)[0]], [true, "vscode.changes"]);
		await fake.run("betterGit.openOverlay");
		const second = fake.panels.filter((p) => p.viewType === "betterGit.overlay").at(-1);
		await second.receive({ type: "close" });
		check("Escape closes it", second.disposed, true);
		const { menus } = require("../package.json").contributes;
		check(
			"the view's title bar has the full screen button, and the right-click menu shows in the overlay too",
			[menus["view/title"].map((m) => m.command), menus["webview/context"].every((m) => m.when.startsWith("webviewId =~ /^betterGit\\.(view|overlay)$/ "))],
			[["betterGit.pickRepository", "betterGit.openOverlay", "betterGit.refresh"], true],
		);	}
	{
		// This Pull Request's Show Commits: the overlay with only the pull
		// request's commits, from a branch not checked out, and a commit's files
		// listed under its row and opened one at a time
		const dir = repo();
		const featureTip = git(dir, "rev-parse", "feature");
		const mainTip = git(dir, "rev-parse", "main");
		git(dir, "checkout", "-q", "-b", "other", "main");
		commit(dir, "o.txt", "o\n", "other one");
		const { fake } = start(dir);
		await settle();
		await fake.run("betterGit.showPullRequestCommits", { number: 12, head: featureTip, base: mainTip });
		await settle();
		const panel = fake.panels.filter((p) => p.viewType === "betterGit.overlay").at(-1);
		await panel.receive({ type: "ready" });
		await settle();
		const shown = panel.posted.filter((m) => m.type === "rows").at(-1);
		const shownCommits = shown.groups.flatMap((g) => g.commits);
		check(
			"Show Commits opens the overlay on the pull request's own commits alone, its head's not on its base, with the branch filter saying so",
			[shownCommits.map((c) => c.subject), shown.filter, shown.pull],
			[["c", "b", "a"], { branch: "pull" }, 12],
		);
		const b = shownCommits.find((c) => c.subject === "b");
		await panel.receive({ type: "changes", sha: b.sha });
		await settle();
		check("a commit's files are sent to the page for the list under its row", panel.posted.filter((m) => m.type === "changes").at(-1), { type: "changes", sha: b.sha, files: [{ status: "A", path: "b.txt", added: 1, deleted: 0 }] });
		await panel.receive({ type: "openChange", sha: b.sha, path: "b.txt" });
		await settle();
		check("a file in it closes the overlay and opens that file as the commit left it", [panel.disposed, fake.executed.at(-1)[0]], [true, "vscode.open"]);
		await fake.run("betterGit.showPullRequestCommits", { number: 12, head: featureTip, base: mainTip });
		await settle();
		const again = fake.panels.filter((p) => p.viewType === "betterGit.overlay").at(-1);
		await again.receive({ type: "filter", filter: {} });
		await settle();
		check("the filter can be cleared like any other, the pull request staying a choice", [again.posted.filter((m) => m.type === "rows").at(-1).filter, again.posted.filter((m) => m.type === "rows").at(-1).pull], [{}, 12]);
	}
	{
		// A branch of its own three commits, while main has moved on with two
		const dir = repo();
		git(dir, "checkout", "-q", "main");
		commit(dir, "m1.txt", "m1\n", "main one");
		commit(dir, "m2.txt", "m2\n", "main two");
		git(dir, "push", "-q", "origin", "main");
		git(dir, "checkout", "-q", "feature");
		const { fake, api } = start(dir);
		await until(() => items(api).length === 3);
		await settle();
		const subjectsOf = (rows) => rows.groups.flatMap((g) => g.commits.map((c) => c.subject));
		const both = fake.rows();
		const drawnBoth = both.groups.flatMap((g) => g.commits);
		check(
			"off the default branch the graph shows this branch and main together, in two lanes that join at the commit they share, the branch's own marked, with no picker",
			[drawnBoth.map((c) => c.subject).sort(), drawnBoth.filter((c) => c.own).map((c) => c.subject).sort(), both.width, drawnBoth.find((c) => c.subject === "first").graph.top.some(([from, to]) => from !== to), both.scopes, fake.view.description],
			[["a", "b", "c", "first", "main one", "main two"], ["a", "b", "c"], 2, true, undefined, "3 ahead of origin/main"],
		);
		// The page opens on This branch only, so main's newer commits wait for
		// All branches
		const fresh = start(dir, {}, { allBranches: false });
		await fresh.api.commits.load();
		await settle();
		check("the list opens on This branch only, leaving out main's newer commits", [fresh.api.commits.filter, subjectsOf(fresh.fake.rows()).sort()], [{}, ["a", "b", "c", "first"]]);
		const mainOne = drawnBoth.find((c) => c.subject === "main one");
		await fake.run("betterGit.reword", { sha: mainOne.sha });
		check("a commit that isn't the branch's own can't be reworded", lastMessage(fake).text, "Only this branch's own commits can be reworded. Pick them in the branch's own list.");
		const before = git(dir, "rev-parse", "HEAD");
		await drag(fake, api, [{ sha: mainOne.sha }], byName(api, "a")[0]);
		check("nor dragged into the branch", git(dir, "rev-parse", "HEAD"), before);
		await fake.receive({ type: "copy", sha: mainOne.sha });
		check("but it can still be copied", fake.clipboardText, mainOne.sha);
		const { menus } = require("../package.json").contributes;
		check(
			"the right-click menu offers rewording, squashing and resetting only on the branch's own commits",
			menus["webview/context"].filter((m) => ["betterGit.reword", "betterGit.squash", "betterGit.reset"].includes(m.command)).every((m) => m.when.endsWith("&& betterGitOwn")),
			true,
		);
		api.commits.limit = 2;
		await api.commits.load();
		check("a long history shows a page of commits and offers more", [fake.rows().groups.flatMap((g) => g.commits).length, fake.rows().more], [2, true]);
		await fake.receive({ type: "more" });
		await settle();
		check("Show more adds the next page", [fake.rows().groups.flatMap((g) => g.commits).length, fake.rows().more], [6, false]);

		// The branch filter picks which refs the graph starts from
		api.commits.limit = 100;
		const filterBy = async (filter, kept = filter) => {
			await fake.receive({ type: "filter", filter });
			await settle();
			await untilFiltered(fake, kept);
		};
		await filterBy({});
		check("This branch only, the menu's default, leaves out main's newer commits and keeps the graph", [subjectsOf(fake.rows()).sort(), fake.rows().width > 0, fake.rows().base], [["a", "b", "c", "first"], true, "origin/main"]);
		await filterBy({ branch: "ahead" });
		check("Not on main yet shows only the branch's own commits", subjectsOf(fake.rows()), ["c", "b", "a"]);
		await filterBy({ branch: "all" });
		check("All branches shows main's newer commits too", subjectsOf(fake.rows()).length, 6);
		await filterBy({ branch: "somewhere" }, {});
		check("a branch choice the menu doesn't have is the default, this branch only", [fake.rows().filter, subjectsOf(fake.rows()).length], [{}, 4]);
		await filterBy({ branch: "all" });

		// Each commit carries its branches, tags and HEAD, and the lane names
		// the branch it leads to
		git(dir, "tag", "v1", "HEAD~1");
		git(dir, "branch", "other", "HEAD~1");
		await api.commits.load();
		const drawnNow = fake.rows().groups.flatMap((g) => g.commits);
		const row = (subject) => drawnNow.find((c) => c.subject === subject);
		check(
			"the rows carry their refs, HEAD first, then local and remote branches and tags, labelling every branch drawn, off the default branch too",
			[row("c").refs, row("b").refs, row("main two").refs],
			[[{ name: "HEAD", kind: "head" }, { name: "feature", kind: "local" }], [{ name: "other", kind: "local" }, { name: "v1", kind: "tag" }], [{ name: "main", kind: "local", remotes: ["origin"] }]],
		);
		check(
			"each lane's lines and dot name the branch at the nearest tip above, all the way down",
			[row("c").graph.branch, row("a").graph.branch, row("main one").graph.branch, row("a").graph.bottom.find(([from, to]) => from === to && from === row("a").graph.lane)[3]],
			["feature", "other", "main", "other"],
		);
	}
	{
		// A file followed through a rename, and a folder, as path filters
		const dir = repo();
		git(dir, "mv", "a.txt", "renamed.txt");
		git(dir, "commit", "-q", "-m", "move a");
		fs.appendFileSync(path.join(dir, "renamed.txt"), "more\n");
		git(dir, "commit", "-q", "-am", "edit renamed");
		fs.mkdirSync(path.join(dir, "lib"));
		commit(dir, "lib/x.txt", "x\n", "lib one");
		commit(dir, "lib/y.md", "y\n", "lib two");
		const { fake, api } = start(dir);
		await until(() => items(api).length === 7);
		await settle();
		const subjectsOf = () => fake.rows().groups.flatMap((g) => g.commits.map((c) => c.subject));
		const filterBy = async (filter, kept = filter) => {
			await fake.receive({ type: "filter", filter });
			await settle();
			await untilFiltered(fake, kept);
		};
		await filterBy({ path: "renamed.txt" });
		check("a file's path keeps the commits that changed it, back through its rename, joined by its graph", [subjectsOf(), fake.rows().width > 0], [["edit renamed", "move a", "a"], true]);
		await filterBy({ path: "renamed.txt", query: "move" });
		check("and works with the search", subjectsOf(), ["move a"]);
		await filterBy({ path: "lib" });
		check("a folder's path keeps the commits to anything in it", subjectsOf(), ["lib two", "lib one"]);
		await filterBy({ path: "lib/*.txt" });
		check("a pattern keeps the commits to the files it matches", subjectsOf(), ["lib one"]);
		await filterBy({ path: "*.txt" });
		check("a pattern's * stays in one folder, as git's glob does", subjectsOf().includes("lib one"), false);
		await fake.receive({ type: "open", sha: fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === "edit renamed").sha });
		await settle();
		check("a pattern's one changed file still opens with the files it matches, not its own diff", [fake.executed.at(-1)[0], fake.executed.at(-1)[2].map(([file]) => path.basename(file.fsPath))], ["vscode.changes", ["renamed.txt"]]);
		await filterBy({ path: "**/*.md" });
		check("and ** crosses folders", subjectsOf(), ["lib two"]);
		await fake.receive({ type: "open", sha: fake.rows().groups[0].commits[0].sha });
		await settle();
		check("opening a commit with a pattern set opens the files it matches together, even just one", [fake.executed.at(-1)[0], fake.executed.at(-1)[2].map(([file]) => path.basename(file.fsPath))], ["vscode.changes", ["y.md"]]);

		fake.vscode.window.activeTextEditor = { document: { uri: fake.vscode.Uri.file(path.join(dir, "lib", "x.txt")) } };
		await fake.receive({ type: "files" });
		await settle();
		const listed = fake.view.posted.filter((m) => m.type === "files").at(-1);
		check(
			"the path search gets the tracked files and their folders, and the file open in the editor",
			[listed && listed.files.includes("lib/"), listed && listed.files.includes("lib/x.txt"), listed && listed.files.includes("renamed.txt"), listed && listed.files.includes("a.txt"), listed && listed.current],
			[true, true, true, false, "lib/x.txt"],
		);
		await filterBy({ path: "renamed.txt" });
		const shaOf = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject).sha;
		await fake.receive({ type: "open", sha: shaOf("edit renamed") });
		await settle();
		const opened = fake.executed.at(-1);
		check("opening a commit with a file's path set opens that file's own diff", [opened[0], opened[3]], ["vscode.diff", `renamed.txt (${git(dir, "rev-parse", "--short", shaOf("edit renamed"))})`]);
		await fake.receive({ type: "open", sha: shaOf("a") });
		await settle();
		const changes = fake.executed.at(-1);
		check("and a commit from before the rename opens the file under its name then", [changes[0], changes[2].length, changes[2][0][0].fsPath.endsWith("a.txt")], ["vscode.changes", 1, true]);
		await filterBy({ path: "lib" });
		await fake.receive({ type: "open", sha: shaOf("lib one") });
		await settle();
		check("a folder's path opens only the files in it", fake.executed.at(-1)[2].map(([file]) => path.basename(file.fsPath)), ["x.txt"]);
		check("a path's start-of-SHA search keeps only a commit that changed it", await (async () => {
			await filterBy({ path: "lib", query: shaOf("lib one").slice(0, 7) });
			const hit = subjectsOf();
			await filterBy({ path: "lib", query: git(dir, "rev-parse", "--short", "main") });
			return [hit, subjectsOf()];
		})(), [["lib one"], []]);
	}
	{
		// The signature and checks filters, on commits GitHub answers for, one
		// of them not pushed
		const dir = repo();
		git(dir, "push", "-q", "-u", "origin", "feature");
		git(dir, "config", "remote.origin.pushurl", git(dir, "remote", "get-url", "origin"));
		git(dir, "config", "remote.origin.url", "https://github.com/example/project.git");
		commit(dir, "d.txt", "d\n", "d");
		const { fake, api } = start(dir);
		const shaOf = (subject) => git(dir, "log", "--format=%H", `--grep=^${subject}$`, "-1");
		const verified = new Set([shaOf("b")]);
		const failing = new Set([shaOf("c")]);
		let release;
		const waiting = new Promise((resolve) => (release = resolve));
		api.commits.gh = async (command, args) => {
			if (!/oid: "/.test(String(args[3]))) return { err: new Error("not this test's"), out: "" };
			await waiting;
			const shas = [...args[3].matchAll(/oid: "([0-9a-f]+)"/g)].map((m) => m[1]);
			const repository = {};
			shas.forEach((sha, i) => {
				const state = failing.has(sha) ? "FAILURE" : "SUCCESS";
				repository[`c${i}`] = { signature: { isValid: verified.has(sha) }, statusCheckRollup: { state, contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", conclusion: state }] } } };
			});
			return { err: null, out: JSON.stringify({ data: { repository } }) };
		};
		await until(() => items(api).length === 4);
		await settle();
		const subjectsOf = () => fake.rows().groups.flatMap((g) => g.commits.map((c) => c.subject));
		await fake.receive({ type: "filter", filter: { signature: "verified" } });
		await settle();
		await until(() => fake.rows().filter.signature === "verified");
		check(
			"Verified draws no commit GitHub hasn't answered for yet, and says it's loading rather than that nothing matches",
			[subjectsOf(), fake.rows().width, fake.rows().loading, fake.rows().message],
			[[], 0, true, undefined],
		);
		release();
		await api.commits.checking;
		await settle();
		check("and draws only the ones GitHub says are verified once it answers", [subjectsOf(), fake.rows().loading], [["b"], false]);
		await fake.receive({ type: "filter", filter: { signature: "unverified" } });
		await settle();
		await until(() => fake.rows().filter.signature === "unverified");
		check("Unverified keeps the rest, the commit not pushed among them", subjectsOf(), ["d", "c", "a", "first"]);
		await fake.receive({ type: "filter", filter: { checks: "failure" } });
		await settle();
		await until(() => fake.rows().filter.checks === "failure");
		check("Checks failed keeps only the commit whose checks failed", subjectsOf(), ["c"]);
		await fake.receive({ type: "filter", filter: { checks: "pending" } });
		await settle();
		await until(() => fake.rows().filter.checks === "pending");
		check("and with none still running, says no commit matches", [subjectsOf(), fake.rows().message], [[], "No commits match the search and filters."]);
	}
	{
		// GitHub with no answer for a commit, then failing altogether; checks
		// still running asked again; and a page of commits with no match
		const dir = repo();
		git(dir, "push", "-q", "-u", "origin", "feature");
		git(dir, "config", "remote.origin.pushurl", git(dir, "remote", "get-url", "origin"));
		git(dir, "config", "remote.origin.url", "https://github.com/example/project.git");
		const { fake, api } = start(dir);
		const shaOf = (subject) => git(dir, "log", "--format=%H", `--grep=^${subject}$`, "-1");
		const unanswered = new Set([shaOf("b")]);
		const running = new Set([shaOf("c")]);
		let failing = false;
		api.commits.recheckMs = 50;
		api.commits.gh = async (command, args) => {
			if (failing) return { err: new Error("gh: not signed in"), out: "" };
			const shas = [...args[3].matchAll(/oid: "([0-9a-f]+)"/g)].map((m) => m[1]);
			const repository = {};
			shas.forEach((sha, i) => {
				if (unanswered.has(sha)) return void (repository[`c${i}`] = null);
				const state = running.has(sha) ? "PENDING" : "SUCCESS";
				repository[`c${i}`] = { signature: { isValid: true }, statusCheckRollup: { state, contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", conclusion: state === "PENDING" ? null : state }] } } };
			});
			return { err: null, out: JSON.stringify({ data: { repository } }) };
		};
		await until(() => items(api).length === 3);
		await api.commits.checking;
		await settle();
		const subjectsOf = () => fake.rows().groups.flatMap((g) => g.commits.map((c) => c.subject));
		const filterBy = async (filter, kept = filter) => {
			await fake.receive({ type: "filter", filter });
			await settle();
			await untilFiltered(fake, kept);
		};
		await filterBy({ signature: "unverified" });
		check("a commit GitHub has no answer for matches neither Verified nor Unverified", [subjectsOf(), (await filterBy({ signature: "verified" }), subjectsOf())], [[], ["c", "a", "first"]]);
		await filterBy({ checks: "success" });
		check("a commit whose checks are still running is left out of Checks passed", subjectsOf(), ["a", "first"]);
		running.clear();
		await until(() => subjectsOf().includes("c"), 3000);
		check("and comes back once it's asked again while the page shows and its checks have passed", subjectsOf(), ["c", "a", "first"]);

		await filterBy({ checks: "failure" });
		api.commits.limit = 2;
		await api.commits.load();
		check(
			"with no match among the commits loaded, it says how many it looked at and offers more",
			[subjectsOf(), fake.rows().message, fake.rows().more],
			[[], "No matches in the latest 2 commits. Load older commits to look further back.", true],
		);
		api.commits.limit = 100;

		failing = true;
		api.commits.statuses = {};
		api.commits.saved.entries = {};
		await filterBy({ signature: "verified" });
		await api.commits.checking;
		await settle();
		check(
			"when GitHub can't be asked, no commit counts as matching, and the page says why",
			[subjectsOf(), /GitHub couldn't be asked for checks and signatures/.test(fake.rows().message)],
			[[], true],
		);
	}
	{
		// A repository with no default branch: Not on main yet means nothing
		const dir = path.join(home, "no-default");
		git(home, "init", "-q", "-b", "work", dir);
		commit(dir, "w.txt", "w\n", "work one");
		const { fake, api } = start(dir);
		await until(() => fake.rows() && fake.rows().groups.length);
		await fake.receive({ type: "filter", filter: { branch: "ahead" } });
		await settle();
		await api.commits.load();
		check("with no default branch, Not on main yet is dropped rather than shown as on", [fake.rows().filter, fake.rows().base, api.commits.filter], [{}, undefined, {}]);
	}
	{
		// A followed file changed by a merge, after it was renamed
		const dir = repo();
		commit(dir, "old.txt", "one\ntwo\n", "add old");
		git(dir, "checkout", "-q", "-b", "side");
		commit(dir, "old.txt", "one\ntwo\nthree\n", "side edit");
		git(dir, "checkout", "-q", "feature");
		git(dir, "mv", "old.txt", "new.txt");
		git(dir, "commit", "-q", "-m", "rename old");
		git(dir, "merge", "-q", "--no-ff", "-m", "merge side", "side");
		const { fake, api } = start(dir);
		await until(() => items(api).length > 0);
		await settle();
		await fake.receive({ type: "filter", filter: { path: "new.txt" } });
		await settle();
		await until(() => fake.rows().filter.path === "new.txt");
		const drawn = fake.rows().groups.flatMap((g) => g.commits);
		check("a file's history lists the merge commit that changed it", drawn.map((c) => c.subject).includes("merge side"), true);
		const merge = drawn.find((c) => c.subject === "merge side");
		if (merge) {
			await fake.receive({ type: "open", sha: merge.sha });
			await settle();
			check("and opening it opens that file's own diff, under its name then", [fake.executed.at(-1)[0], fake.executed.at(-1)[3]], ["vscode.diff", `new.txt (${merge.short})`]);
		}
	}
	{
		const page = require("../commits-page");
		check(
			"a decoration's refs are read as HEAD, local and remote branches and tags, a remote's HEAD left out",
			page.parseRefs("HEAD -> refs/heads/feature, tag: refs/tags/v1, refs/remotes/origin/feature, refs/remotes/origin/HEAD, refs/stash"),
			[{ name: "HEAD", kind: "head" }, { name: "feature", kind: "local" }, { name: "origin/feature", kind: "remote" }, { name: "v1", kind: "tag" }],
		);
		check("a commit checked out on no branch has HEAD alone", page.parseRefs("HEAD"), [{ name: "HEAD", kind: "head" }]);
		check(
			"only the named branches keep their labels, local or remote, beside HEAD and tags",
			page.labelledRefs([{ name: "HEAD", kind: "head" }, { name: "main", kind: "local" }, { name: "origin/main", kind: "remote" }, { name: "worktree-agent-x", kind: "local" }, { name: "origin/other", kind: "remote" }, { name: "v1", kind: "tag" }], new Set(["main"])),
			[{ name: "HEAD", kind: "head" }, { name: "main", kind: "local" }, { name: "origin/main", kind: "remote" }, { name: "v1", kind: "tag" }],
		);
		check(
			"a remote's copy of a local branch at the same commit folds into one label naming the remote, and one elsewhere keeps its own",
			[
				page.foldRemoteCopies([{ name: "HEAD", kind: "head" }, { name: "docs/one", kind: "local" }, { name: "origin/docs/one", kind: "remote" }, { name: "fork/docs/one", kind: "remote" }, { name: "v1", kind: "tag" }]),
				page.foldRemoteCopies([{ name: "origin/feature", kind: "remote" }]),
			],
			[
				[{ name: "HEAD", kind: "head" }, { name: "docs/one", kind: "local", remotes: ["origin", "fork"] }, { name: "v1", kind: "tag" }],
				[{ name: "origin/feature", kind: "remote" }],
			],
		);
		const ref = (name, kind) => ({ name, kind });
		const straight = page.lanes([
			{ sha: "c", parents: ["b"], refs: [ref("feature", "local")] },
			{ sha: "b", parents: ["a"], refs: [ref("origin/main", "remote")] },
			{ sha: "a", parents: [] },
		]);
		check("a lane takes the name of each branch tip it passes, so below where a branch left main, it's main's", straight.rows.map((r) => r.branch), ["feature", "origin/main", "origin/main"]);
		const merged = page.lanes([
			{ sha: "m", parents: ["b", "f"], refs: [ref("HEAD", "head"), ref("main", "local")] },
			{ sha: "f", parents: ["a"], refs: [ref("origin/topic", "remote")] },
			{ sha: "b", parents: ["a"] },
			{ sha: "a", parents: [] },
		]);
		check(
			"a lane started at a branch's tip is named after it, and so is the lane a merge brings in from its own tip",
			[merged.rows.map((r) => r.branch), merged.rows[0].bottom, merged.rows[1].top],
			[["main", "origin/topic", "main", "main"], [[0, 0, 0, "main"], [0, 1, 1, "", false, false, "origin/topic"]], [[0, 0, 0, "main"], [1, 1, 1, "origin/topic"]]],
		);
		const commitsHere = [{ sha: "p1", pushed: true }, { sha: "p2", pushed: true }, { sha: "p3", pushed: true }, { sha: "u", pushed: false }];
		const statuses = { p1: { verified: true, state: "success" }, p2: { verified: false, state: "failure" } };
		const kept = (filter, github = true) => page.keepByStatus(commitsHere, statuses, filter, github).map((c) => c.sha);
		check(
			"the signature and checks filters keep what GitHub answered, and a pushed commit with no answer yet",
			[kept({ signature: "verified" }), kept({ signature: "unverified" }), kept({ checks: "failure" }), kept({ signature: "verified", checks: "failure" }), kept({ checks: "success" }, false)],
			[["p1", "p3"], ["p2", "p3", "u"], ["p2", "p3"], ["p3"], ["p1", "p2", "p3", "u"]],
		);
		const html = page.pageHtml({ cspSource: "x", nonce: "n", script: "s", style: "c" });
		check(
			"the page has the branch, signature, checks and path filters, the signature and checks ones marked as GitHub's",
			[/id="branch"/.test(html), /class="pick github"><button id="signature"/.test(html), /class="pick github"><button id="checksFilter"/.test(html), /id="pathButton"/.test(html), /id="pathChip"/.test(html), /id="pathClear"/.test(html)],
			[true, true, true, true, true, true],
		);
	}

	{
		// The role filter, and the committer and signer beside the authors
		const page = require("../commits-page");
		const dir = repo();
		const key = path.join(home, "signing-key");
		childProcess.execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "", "-f", key], { stdio: "pipe" });
		fs.writeFileSync(path.join(home, "allowed-signers"), `ana@example.com ${fs.readFileSync(`${key}.pub`, "utf8")}`);
		git(dir, "config", "gpg.format", "ssh");
		git(dir, "config", "user.signingkey", key);
		git(dir, "config", "gpg.ssh.allowedSignersFile", path.join(home, "allowed-signers"));
		const quiet = { ...process.env, SSH_AUTH_SOCK: "" };
		const commitAs = (file, subject, env, ...more) => {
			fs.writeFileSync(path.join(dir, file), `${file}\n`);
			git(dir, "add", file);
			childProcess.execFileSync("git", ["-C", dir, "commit", "-q", "-m", subject, ...more], { env: { ...quiet, ...env }, stdio: "pipe" });
		};
		const ana = { GIT_AUTHOR_NAME: "Ana", GIT_AUTHOR_EMAIL: "ana@example.com" };
		commitAs("w.txt", "written", { ...ana, GIT_COMMITTER_NAME: "Ana", GIT_COMMITTER_EMAIL: "ana@example.com" });
		commitAs("x.txt", "co-written", {}, "-m", "Co-authored-by: Ana <ana@example.com>");
		commitAs("y.txt", "committed", { GIT_COMMITTER_NAME: "Ana", GIT_COMMITTER_EMAIL: "ana@example.com" });
		commitAs("z.txt", "signed", {}, "-S");
		// Their address in the message, but on no Co-authored-by line
		commitAs("v.txt", "mentioned", {}, "-m", "Thanks to Ana <ana@example.com> for the idea");
		// An address with a + in it, under a git config that reads --grep
		// patterns as extended ones, where + repeats what comes before it
		commitAs("sam.txt", "co-written by sam", {}, "-m", "Co-authored-by: Sam <sam+dev@example.com>");
		git(dir, "config", "grep.patternType", "extended");
		const { fake, api } = start(dir);
		await until(() => items(api).length === 9);
		await settle();
		await api.commits.signing;
		await settle();
		const rowOf = (subject) => fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === subject);
		check(
			"a commit someone else committed says so, with their avatar after the authors'",
			[rowOf("committed").byline.replace(/ · (.+ ago|just now|yesterday|last \w+|on .+)$/, ""), rowOf("committed").avatars.map((o) => o.title)],
			["Test · committed by Ana", ["Test: author", "Ana: committer"]],
		);
		check("a commit someone else signed has their avatar too, named from its signature", [rowOf("signed").byline.replace(/ · (.+ ago|just now|yesterday|last \w+|on .+)$/, ""), rowOf("signed").avatars.map((o) => o.title)], ["Test · signed by ana@example.com", ["Test: author and committer", "ana@example.com: signer"]]);
		check(
			"a commit its author committed and nobody else signed has one avatar per author, and a co-author who committed shows once with both roles",
			[rowOf("written").avatars.map((o) => o.title), rowOf("co-written").avatars.map((o) => o.title)],
			[["Ana: author and committer"], ["Test: author and committer", "Ana: co-author"]],
		);
		const subjectsOf = () => fake.rows().groups.flatMap((g) => g.commits.map((c) => c.subject));
		const filterBy = async (filter, kept = filter) => {
			await fake.receive({ type: "filter", filter });
			await settle();
			await untilFiltered(fake, kept);
			await api.commits.signing;
			await settle();
		};
		await filterBy({ author: "ana@example.com" });
		check("with no role picked, the author filter keeps the commits they wrote or co-wrote", subjectsOf().sort(), ["co-written", "written"]);
		await filterBy({ author: "ana@example.com", role: "author" });
		check("the author role keeps only the commits they wrote", subjectsOf(), ["written"]);
		await filterBy({ author: "ana@example.com", role: "coauthor" });
		check("the co-author role keeps only the commits that name them as co-author", subjectsOf(), ["co-written"]);
		await filterBy({ author: "sam+dev@example.com", role: "coauthor" });
		check("a co-author's address is matched as written, whatever grep.patternType the repository sets", subjectsOf(), ["co-written by sam"]);
		await filterBy({ author: "ana@example.com", role: "committer" });
		check("the committer role keeps only the commits they committed", subjectsOf().sort(), ["committed", "written"]);
		await filterBy({ author: "ana@example.com", role: "signer" });
		check("the signer role keeps only the commits they signed, from git here alone", subjectsOf(), ["signed"]);
		await filterBy({ author: "ana@example.com", role: "nobody" }, { author: "ana@example.com" });
		check("a role the page doesn't offer is dropped", fake.rows().filter, { author: "ana@example.com" });

		check(
			"a signature names its signer by name and email, by email, or by name",
			[page.signerOf("Ana Lee <ana@example.com>"), page.signerOf("ana@example.com"), page.signerOf("Ana"), page.signerOf("")],
			[{ name: "Ana Lee", email: "ana@example.com" }, { name: "ana@example.com", email: "ana@example.com" }, { name: "Ana", email: "" }, undefined],
		);
		const signature = (more) => page.statusOf({ signature: { isValid: true, email: "ana@example.com", wasSignedByGitHub: false, signer: { login: "ana", name: null }, ...more }, statusCheckRollup: null });
		check(
			"GitHub's answer names who signed, with their login, except a signature GitHub made itself",
			[signature({}).signer, signature({ signer: { login: "ana", name: "Ana Lee" } }).signer, signature({ wasSignedByGitHub: true }).signer],
			[{ name: "ana", email: "ana@example.com", login: "ana" }, { name: "Ana Lee", email: "ana@example.com", login: "ana" }, undefined],
		);
		const here = [{ sha: "s1", pushed: true }, { sha: "s2", pushed: true }, { sha: "s3", pushed: true }, { sha: "s4", pushed: false }, { sha: "s5", pushed: false }];
		const signers = { s1: { name: "Ana", email: "ANA@example.com" }, s2: null, s3: null, s4: null };
		const statuses = { s2: { verified: true, signer: { name: "ana", email: "ana@example.com" } }, s3: { verified: false } };
		check(
			"the signer filter keeps what git here or GitHub says they signed, and what neither has answered for yet",
			[page.keepBySigner(here, "ana@example.com", signers, statuses, true).map((c) => c.sha), page.keepBySigner(here, "ana@example.com", signers, {}, false).map((c) => c.sha)],
			[["s1", "s2", "s5"], ["s1", "s5"]],
		);
		check(
			"GitHub's merge on its website is no committer worth showing, and someone who committed and signed shows once",
			[
				page.othersOf({ author: "Sam", email: "sam@example.com", committer: { name: "GitHub", email: "noreply@github.com" } }, undefined),
				page.othersOf({ author: "Sam", email: "sam@example.com", committer: { name: "Mo", email: "mo@example.com" } }, { name: "Mo", email: "MO@example.com" }),
			],
			[[], [{ name: "Mo", email: "mo@example.com", roles: ["committed", "signed"] }]],
		);

		// Someone who only committed, and someone who only signed
		const second = path.join(home, "second-key");
		childProcess.execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "", "-f", second], { stdio: "pipe" });
		fs.appendFileSync(path.join(home, "allowed-signers"), `sig@example.com ${fs.readFileSync(`${second}.pub`, "utf8")}`);
		commitAs("u.txt", "rebased", { GIT_COMMITTER_NAME: "Cy", GIT_COMMITTER_EMAIL: "cy@example.com" });
		fs.writeFileSync(path.join(dir, "v.txt"), "v\n");
		git(dir, "add", "v.txt");
		childProcess.execFileSync("git", ["-C", dir, "-c", `user.signingkey=${second}`, "commit", "-q", "-S", "-m", "re-signed"], { env: quiet, stdio: "pipe" });
		await filterBy({});
		await api.commits.load();
		await api.commits.signing;
		await settle();
		const offered = fake.rows().authors.map((p) => p.email);
		check("the author filter offers someone who only committed or only signed, for the committer and signer roles", [offered.includes("cy@example.com"), offered.includes("sig@example.com")], [true, true]);
		const rolesOf = (email) => (fake.rows().authors.find((p) => p.email === email) || {}).roles;
		check(
			"each person offered carries the roles they were seen in, so the page can list one role's people",
			[rolesOf("cy@example.com"), rolesOf("sig@example.com"), rolesOf("ana@example.com").sort()],
			[["committer"], ["signer"], ["author", "coauthor", "committer", "signer"]],
		);
		const loads = api.commits.limit;
		api.commits.limit = -1;
		await fake.receive({ type: "filter", filter: { role: "signer" } });
		check("a role picked before any person keeps the role and loads nothing again", [api.commits.filter, api.commits.limit], [{ role: "signer" }, -1]);
		api.commits.limit = loads;
		await filterBy({});

		// One person under GitHub's noreply address as author and their own as
		// committer, as a pull request merged on GitHub then re-signed leaves
		commitAs("rowan.txt", "one person", { GIT_AUTHOR_NAME: "Rowan", GIT_AUTHOR_EMAIL: "4321+rowanlee@users.noreply.github.com", GIT_COMMITTER_NAME: "Rowan Lee", GIT_COMMITTER_EMAIL: "rowan@example.com" });
		await filterBy({});
		await api.commits.load();
		await settle();
		const oneRow = fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === "one person");
		const rowans = fake.rows().authors.filter((p) => /rowan/i.test(p.name));
		check(
			"one person as a noreply author and their own committer shows once, by the fuller name, in the row and in the author filter",
			[oneRow.byline.replace(/ · (.+ ago|just now|yesterday|last \w+|on .+)$/, ""), oneRow.avatars.map((o) => o.title), rowans.map((p) => p.name)],
			["Rowan Lee", ["Rowan Lee: author and committer"], ["Rowan Lee"]],
		);
		await filterBy({ author: rowans[0].email, role: "author" });
		const asAuthor = fake.rows().groups.flatMap((g) => g.commits.map((c) => c.subject));
		await filterBy({ author: rowans[0].email, role: "committer" });
		const asCommitter = fake.rows().groups.flatMap((g) => g.commits.map((c) => c.subject));
		check("and picking them matches either address", [asAuthor, asCommitter], [["one person"], ["one person"]]);
		check(
			"two people of one name with different GitHub logins stay two",
			page.samePerson({ name: "Sam", email: "1+sama@users.noreply.github.com" }, { name: "Sam", email: "2+samb@users.noreply.github.com" }),
			false,
		);
	}

	{
		// A renamed file's path filter with another filter set: the rename's own
		// commit is left out by the other filter
		const dir = repo();
		fs.appendFileSync(path.join(dir, "a.txt"), "tweak\n");
		git(dir, "commit", "-q", "-am", "tweak app");
		git(dir, "mv", "a.txt", "main.txt");
		git(dir, "commit", "-q", "-m", "move a");
		fs.appendFileSync(path.join(dir, "main.txt"), "more\n");
		git(dir, "commit", "-q", "-am", "tweak main");
		const { fake, api } = start(dir);
		await until(() => items(api).length === 7);
		await settle();
		const subjectsOf = () => fake.rows().groups.flatMap((g) => g.commits.map((c) => c.subject));
		const filterBy = async (filter, kept = filter) => {
			await fake.receive({ type: "filter", filter });
			await settle();
			await untilFiltered(fake, kept);
		};
		await filterBy({ path: "main.txt", query: "tweak" });
		check("a renamed file's path and the search keep the commits from before the rename too", subjectsOf(), ["tweak main", "tweak app"]);
		const opened = fake.rows().groups.flatMap((g) => g.commits).find((c) => c.subject === "tweak app");
		await fake.receive({ type: "open", sha: opened.sha });
		await settle();
		check("and one from before the rename opens the file under its name then", fake.executed.at(-1)[3], `a.txt (${git(dir, "rev-parse", "--short", opened.sha)})`);
	}

	{
		// A commit written days before it was committed, as a rebase or
		// re-signing leaves it: the dates are the ones its row is shown under
		const dir = repo();
		const at = (authored, committed) => ({ ...process.env, GIT_AUTHOR_DATE: `${authored}T12:00:00`, GIT_COMMITTER_DATE: `${committed}T12:00:00` });
		const commitAt = (file, subject, authored, committed) => {
			fs.writeFileSync(path.join(dir, file), `${file}\n`);
			git(dir, "add", file);
			childProcess.execFileSync("git", ["-C", dir, "commit", "-q", "-m", subject], { env: at(authored, committed), stdio: "pipe" });
		};
		commitAt("o.txt", "written early", "2026-04-02", "2026-04-20");
		commitAt("n.txt", "written late", "2026-04-19", "2026-04-20");
		const { fake, api } = start(dir);
		await until(() => items(api).length === 5);
		await settle();
		const subjectsOf = () => fake.rows().groups.flatMap((g) => g.commits.map((c) => c.subject));
		const filterBy = async (filter, kept = filter) => {
			await fake.receive({ type: "filter", filter });
			await settle();
			await untilFiltered(fake, kept);
		};
		await filterBy({ since: "2026-04-01", until: "2026-04-05" });
		check("the dates match the day a commit was written, as its row's heading shows", subjectsOf(), ["written early"]);
		await filterBy({ since: "2026-04-10", until: "2026-04-30" });
		check("and leave out a commit written before them, whenever it was committed", subjectsOf(), ["written late"]);
		await filterBy({ since: "2026-04-01", query: "written" });
		api.commits.limit = 1;
		await api.commits.load();
		check("a list filtered by date still comes a page at a time", [subjectsOf(), fake.rows().more], [["written late"], true]);
	}

	{
		// A redraw lays the graph out once, for its rows and its width alike
		const dir = repo();
		const { fake, api } = start(dir);
		await until(() => items(api).length === 3);
		await settle();
		const page = require("../commits-page");
		const [graphBelow, groups] = [page.graphBelow, page.groups];
		let layouts = 0;
		page.graphBelow = (...args) => (layouts++, graphBelow(...args));
		page.groups = (commits, avatar, now, own, options = {}) => (options.laid || layouts++, groups(commits, avatar, now, own, options));
		const before = fake.view.posted.length;
		api.commits.draw();
		const width = fake.view.posted.slice(before).find((m) => m.type === "rows").width;
		[page.graphBelow, page.groups] = [graphBelow, groups];
		check("a redraw lays the graph out once, and still sends its width", [layouts, width > 0], [1, true]);
	}

	{
		// Clock skew: a commit committed before its parent, beside a run of
		// parents committed after it. The graph lists the older child before
		// those parents, and it is still not pushed
		const dir = repo();
		const commitAt = (file, subject, committed) => {
			fs.writeFileSync(path.join(dir, file), `${file}\n`);
			git(dir, "add", file);
			childProcess.execFileSync("git", ["-C", dir, "commit", "-q", "-m", subject], { env: { ...process.env, GIT_COMMITTER_DATE: `${committed}T12:00:00` }, stdio: "pipe" });
		};
		commitAt("p3.txt", "parent 3", "2099-01-07");
		commitAt("p2.txt", "parent 2", "2099-01-08");
		commitAt("p1.txt", "parent 1", "2099-01-09");
		git(dir, "branch", "side");
		commitAt("n.txt", "newer child", "2099-01-10");
		git(dir, "checkout", "-q", "side");
		commitAt("o.txt", "older child", "2099-01-02");
		git(dir, "checkout", "-q", "feature");
		const { fake, api } = start(dir);
		await until(() => items(api).length > 0);
		await settle();
		api.commits.limit = 2;
		await api.commits.load();
		const shown = fake.rows().groups.flatMap((g) => g.commits).map((c) => [c.subject, c.pushed]);
		check("a commit not pushed shows as not pushed, whatever its date says", shown.slice(0, 2), [["newer child", false], ["older child", false]]);
	}

	{
		// More than 1,000 commits not pushed: a filter that finds the oldest
		// of them still shows it as not pushed
		const dir = repo();
		const tip = git(dir, "rev-parse", "HEAD");
		const stream = [];
		for (let i = 0; i < 1005; i++) {
			const message = i === 0 ? "needle" : `filler ${i}`;
			stream.push("commit refs/heads/feature", `committer Test <test@example.com> ${1900000000 + i} +0000`, `data ${Buffer.byteLength(message)}`, message);
			if (i === 0) stream.push(`from ${tip}`);
			stream.push("");
		}
		childProcess.execFileSync("git", ["-C", dir, "fast-import", "--quiet"], { input: `${stream.join("\n")}\n`, stdio: ["pipe", "pipe", "pipe"] });
		git(dir, "reset", "-q", "--hard", "feature");
		const { fake, api } = start(dir);
		await until(() => items(api).length > 0);
		await settle();
		await fake.receive({ type: "filter", filter: { query: "needle" } });
		await settle();
		await untilFiltered(fake, { query: "needle" });
		const found = fake.rows().groups.flatMap((g) => g.commits).map((c) => [c.subject, c.pushed]);
		check("a filtered list past 1,000 commits not pushed still shows the older ones as not pushed", found, [["needle", false]]);
	}

	{
		// A child written before its parent, as a rebase leaves it, one found
		// as its author and one as its co-author: the filtered list's pages
		// follow the commit dates the unfiltered list is in
		const dir = repo();
		const at = (authored, committed, more) => ({ ...process.env, GIT_AUTHOR_DATE: `${authored}T12:00:00`, GIT_COMMITTER_DATE: `${committed}T12:00:00`, ...more });
		const commitAt = (file, authored, committed, more, ...message) => {
			fs.writeFileSync(path.join(dir, file), `${file}\n`);
			git(dir, "add", file);
			childProcess.execFileSync("git", ["-C", dir, "commit", "-q", ...message.flatMap((m) => ["-m", m])], { env: at(authored, committed, more), stdio: "pipe" });
		};
		commitAt("p.txt", "2026-05-19", "2026-05-20", {}, "rebased parent", "Co-authored-by: Ana <ana@example.com>");
		commitAt("q.txt", "2026-05-02", "2026-05-21", { GIT_AUTHOR_NAME: "Ana", GIT_AUTHOR_EMAIL: "ana@example.com" }, "rebased child");
		const { fake, api } = start(dir);
		await until(() => items(api).length === 5);
		await settle();
		const subjectsOf = () => fake.rows().groups.flatMap((g) => g.commits.map((c) => c.subject)).filter((s) => s.startsWith("rebased"));
		const unfiltered = subjectsOf();
		await fake.receive({ type: "filter", filter: { author: "ana@example.com" } });
		await settle();
		await untilFiltered(fake, { author: "ana@example.com" });
		check("a filtered list is in commit date order, as the unfiltered one is, after a rebase", [unfiltered, subjectsOf()], [["rebased child", "rebased parent"], ["rebased child", "rebased parent"]]);
		api.commits.limit = 1;
		await api.commits.load();
		check("and its first page is the newest commit by that order, not the one written last", subjectsOf(), ["rebased child"]);
	}

	{
		// A filter that leaves out the default branch's tip, on it and off it
		const searchFor = async (fake, api, query) => {
			await until(() => items(api).length > 0 || fake.rows());
			await settle();
			await fake.receive({ type: "filter", filter: { query, branch: "all" } });
			await settle();
			await until(() => fake.rows() && fake.rows().filter.query === query);
		};
		const rowsOf = (fake) => Object.fromEntries(fake.rows().groups.flatMap((g) => g.commits).map((c) => [c.subject, [c.graph.lane, c.graph.branch]]));

		const onMain = repo();
		git(onMain, "checkout", "-q", "main");
		commit(onMain, "m1.txt", "m1\n", "m1 keep");
		git(onMain, "push", "-q", "origin", "main");
		git(onMain, "checkout", "-q", "-b", "side");
		commit(onMain, "s.txt", "s\n", "s1 keep");
		git(onMain, "push", "-q", "origin", "side");
		git(onMain, "checkout", "-q", "main");
		commit(onMain, "m2.txt", "m2\n", "m2 other");
		git(onMain, "push", "-q", "origin", "main");
		{
			const { fake, api } = start(onMain);
			await searchFor(fake, api, "keep");
			const rows = rowsOf(fake);
			check("on main, a filter that leaves out its tip still draws main in the first column, by name", [rows["m1 keep"], rows["s1 keep"] && rows["s1 keep"][0] > 0], [[0, "main"], true]);
		}

		const offMain = repo();
		git(offMain, "checkout", "-q", "main");
		commit(offMain, "m1.txt", "m1\n", "m1 keep");
		commit(offMain, "m2.txt", "m2\n", "m2 other");
		git(offMain, "push", "-q", "origin", "main");
		git(offMain, "checkout", "-q", "feature");
		commit(offMain, "f.txt", "f\n", "f keep");
		{
			const { fake, api } = start(offMain);
			await searchFor(fake, api, "keep");
			const rows = rowsOf(fake);
			check("off main, a filter that leaves out main's tip and where the branch left it still draws main leftmost", [rows["m1 keep"], rows["f keep"] && rows["f keep"][0] > 0], [[0, "main"], true]);
		}

		// A branch sharing no commit with main, as one made before main's
		// history was rewritten is
		const apart = repo();
		git(apart, "checkout", "-q", "main");
		commit(apart, "m1.txt", "m1\n", "m1 keep");
		git(apart, "push", "-q", "origin", "main");
		git(apart, "checkout", "-q", "--orphan", "unrelated");
		git(apart, "rm", "-q", "-r", "--cached", ".");
		commit(apart, "u.txt", "u\n", "u keep");
		{
			const { fake, api } = start(apart);
			await until(() => fake.rows() && fake.rows().groups.length);
			await settle();
			const colours = () => Object.fromEntries(fake.rows().groups.flatMap((g) => g.commits).map((c) => [c.subject, [c.graph.lane, c.graph.colour, c.graph.branch]]));
			check("off a branch sharing no commit with main, main is still grey and leftmost, by name", colours()["m1 keep"], [0, "main", "main"]);
			check("and the branch takes a colour of its own", colours()["u keep"][1] !== "main", true);
			await searchFor(fake, api, "keep");
			check("and so it is under a filter", colours()["m1 keep"], [0, "main", "main"]);
		}
	}

	{
		// Checks still running, asked of GitHub while loads keep coming
		const dir = repo();
		git(dir, "push", "-q", "-u", "origin", "feature");
		git(dir, "config", "remote.origin.pushurl", git(dir, "remote", "get-url", "origin"));
		git(dir, "config", "remote.origin.url", "https://github.com/example/project.git");
		const { api } = start(dir);
		api.commits.recheckMs = 60 * 60 * 1000;
		let asked = 0;
		api.commits.gh = async (command, args) => {
			const query = args[3] || "";
			if (!query.includes("statusCheckRollup")) return { err: null, out: JSON.stringify({ data: { repository: {} } }) };
			asked++;
			await sleep(200);
			const repository = {};
			[...query.matchAll(/oid: "([0-9a-f]+)"/g)].forEach((m, i) => {
				repository[`c${i}`] = { signature: { isValid: true }, statusCheckRollup: { state: "PENDING", contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", conclusion: null }] } } };
			});
			return { err: null, out: JSON.stringify({ data: { repository } }) };
		};
		await until(() => items(api).length === 4);
		await api.commits.checking;
		asked = 0;
		api.commits.statuses = {};
		await api.commits.load();
		const first = api.commits.checking;
		await api.commits.load();
		await Promise.all([first, api.commits.checking]);
		check("a commit already being asked about isn't asked again by the next load", asked, 1);
		await api.commits.load();
		await api.commits.checking;
		check("and one whose checks are still running waits for its recheck rather than every load", asked, 1);
		const before = asked;
		api.commits.recheckMs = 0;
		api.commits.checking = undefined;
		api.commits.recheck();
		await until(() => api.commits.checking);
		await api.commits.checking;
		check("its recheck still asks again", asked, before + 1);
	}

	{
		// VS Code's Git extension reports every save as a repository change; the
		// list loads again only when a ref or HEAD moved
		const dir = repo();
		const changes = new (fakeVscode().vscode.EventEmitter)();
		const { fake, api } = start(dir, {}, {
			before: (f) => {
				f.installed["vscode.git"] = {
					isActive: true,
					exports: { getAPI: () => ({ repositories: [{ rootUri: f.vscode.Uri.file(dir), state: { onDidChange: changes.event } }], onDidOpenRepository: () => ({ dispose() {} }) }) },
				};
			},
		});
		await until(() => fake.rows() && fake.rows().groups.length);
		await api.commits.load({ join: true });
		let fetches = 0;
		const fetch = api.commits.fetch.bind(api.commits);
		api.commits.fetch = () => (fetches++, fetch());
		fs.writeFileSync(path.join(dir, "a.txt"), "edited, not committed\n");
		await changes.fire();
		await sleep(1200);
		check("a saved file the Git extension reports doesn't load the list again", fetches, 0);
		commit(dir, "a.txt", "committed\n", "d");
		await changes.fire();
		check("a new commit does", await until(() => fetches === 1, 5000), true);
	}
	{
		// Two folders open, each its own repository: the list shows the active
		// editor's one, the title bar's picker switches, and the editor moving
		// to the other folder's file follows it
		const first = repo();
		const second = repo();
		commit(second, "only-second.txt", "2\n", "only in the second");
		const subjectsOf = (rows) => rows.groups.flatMap((g) => g.commits.map((c) => c.subject));
		const editorOn = (f, dir, name) => ({ document: textDocument(f.vscode.Uri.file(path.join(dir, name)), "x\n"), selection: { active: new f.vscode.Position(0, 0) } });
		const { fake, api } = start(first, {}, {
			folders: [first, second],
			before: (f) => (f.vscode.window.activeTextEditor = editorOn(f, second, "a.txt")),
		});
		const shows = (subject) => until(() => fake.rows() && subjectsOf(fake.rows()).includes(subject), 5000);
		check("the active editor's folder's repository is listed, not the first folder's", [await shows("only in the second"), api.commits.root()], [true, second]);
		check("the title names the folder shown", fake.view.description.startsWith(`${path.basename(second)} · `), true);
		check(
			"Switch Repository sits first in the list's title bar while more than one folder is open",
			require("../package.json").contributes.menus["view/title"][0],
			{ command: "betterGit.pickRepository", when: "view == betterGit.view && workspaceFolderCount > 1", group: "navigation@0" },
		);
		fake.answers.push((items) => items.find((i) => i.root === first));
		await fake.run("betterGit.pickRepository");
		await until(() => fake.rows() && !subjectsOf(fake.rows()).includes("only in the second"), 5000);
		check("picking the other repository lists its commits", [api.commits.root(), subjectsOf(fake.rows()).includes("only in the second")], [first, false]);
		await fake.fireActiveEditor(editorOn(fake, second, "b.txt"));
		check("opening a file of the other folder follows it", [await shows("only in the second"), api.commits.root()], [true, second]);
	}

	{
		// Finished checks saved by one window are read back after a reload
		const dir = repo();
		git(dir, "push", "-q", "-u", "origin", "feature");
		git(dir, "config", "remote.origin.pushurl", git(dir, "remote", "get-url", "origin"));
		git(dir, "config", "remote.origin.url", "https://github.com/example/saved-checks.git");
		const answering = async (command, args) => {
			const shas = [...args[3].matchAll(/oid: "([0-9a-f]+)"/g)].map((m) => m[1]);
			const repository = {};
			shas.forEach((sha, i) => (repository[`c${i}`] = { signature: { isValid: true }, statusCheckRollup: { state: "SUCCESS", contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", conclusion: "SUCCESS" }] } } }));
			return { err: null, out: JSON.stringify({ data: { repository } }) };
		};
		const first = start(dir);
		first.api.commits.gh = answering;
		await until(() => items(first.api).length === 3);
		await first.api.commits.load();
		await first.api.commits.checking;
		const [a] = byName(first.api, "a");
		const reopened = start(dir);
		const asked = [];
		reopened.api.commits.gh = async (command, args) => (asked.push(args[3]), { err: new Error("gh: offline"), out: "" });
		await until(() => items(reopened.api).length === 3);
		await reopened.api.commits.load();
		await reopened.api.commits.checking;
		check(
			"after a reload, a commit whose checks finished comes from the saved file and isn't asked of GitHub",
			[asked.some((query) => String(query).includes(a.sha)), (reopened.api.commits.statuses[a.sha] || {}).state],
			[false, "success"],
		);
	}

	{
		// The Tags menu: tags made on three days and one now, an annotated one
		// on main's first commit, a plain one on b, and one on a side branch
		// This branch only doesn't draw
		const dir = repo();
		const at = (when, ...args) => childProcess.execFileSync("git", ["-C", dir, ...args], { stdio: "pipe", env: { ...process.env, GIT_COMMITTER_DATE: `${when} +0000` } });
		at("@1577836800", "tag", "-a", "-m", "old", "v-old", "main");
		at("@1893456000", "tag", "-a", "-m", "new", "v-new", "HEAD");
		git(dir, "tag", "light", "HEAD~1");
		git(dir, "checkout", "-q", "-b", "side", "main");
		commit(dir, "s.txt", "s\n", "s");
		at("@1735689600", "tag", "-a", "-m", "side", "side-tag", "HEAD");
		git(dir, "checkout", "-q", "feature");
		const { fake, api } = start(dir, {}, { allBranches: false });
		await api.commits.load();
		await settle();
		await fake.receive({ type: "tags" });
		await settle();
		const listed = fake.view.posted.filter((m) => m.type === "tags").at(-1);
		check(
			"the Tags menu lists every tag, newest first, each with the commit it names, an annotated tag's own commit",
			listed && listed.tags.map((t) => [t.name, t.sha]),
			[
				["v-new", git(dir, "rev-parse", "feature")],
				["light", git(dir, "rev-parse", "feature~1")],
				["side-tag", git(dir, "rev-parse", "side")],
				["v-old", git(dir, "rev-parse", "main")],
			],
		);
		const oldSha = git(dir, "rev-parse", "main");
		await fake.receive({ type: "goToTag", name: "v-old" });
		await settle();
		check("picking a tag on this branch scrolls to its commit and picks it", [fake.rows().reveal, fake.rows().pick], [oldSha, oldSha]);
		const sideSha = git(dir, "rev-parse", "side");
		fake.answers.push("Clear Filters");
		await fake.receive({ type: "goToTag", name: "side-tag" });
		await settle();
		await until(() => fake.rows().reveal === sideSha);
		const said = fake.messages.find((m) => m.level === "info" && /side-tag/.test(m.text));
		check(
			"a tag This branch only leaves out is said so, with Clear Filters, which shows every branch and scrolls to it",
			[said && said.text, said && said.items, fake.rows().filter.branch, fake.rows().reveal, fake.rows().pick],
			[`The tag side-tag (${sideSha.slice(0, 7)}) is left out by the branch filter.`, ["Clear Filters"], "all", sideSha, sideSha],
		);
	}

	check("every filter sent comes back from the view as it keeps it, without the wait running out", filterWaitsRanOut, []);
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
