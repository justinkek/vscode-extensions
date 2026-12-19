// Checks how each kind of file change shows in the Files view: its row and
// what it opens to, read by real git.
const { checker, settle } = require("../../test-support/fake-vscode");
const { scratch, cleanUp } = require("./scratch-pull-request");

const check = checker();
const node7 = { id: "PR_7", number: 7, baseRefName: "main", commits: { nodes: [] } };
const LINES = "1\n2\n3\n4\n5\n6\n7\n8\n";

(async () => {
	{
		// A file turned into a symlink, which GitHub lists deleted and added
		const pr = scratch(
			({ write, link }) => (write("a.txt", "a\n"), write("b.txt", "file\n"), link("c.txt", "a.txt")),
			({ remove, link, write }) => (remove("b.txt"), link("b.txt", "a.txt"), remove("c.txt"), write("c.txt", "now a file\n")),
		);
		pr.list(["b.txt", "DELETED", 0, 1], ["b.txt", "ADDED", 1, 0], ["c.txt", "DELETED", 0, 1], ["c.txt", "ADDED", 1, 0]);
		await pr.ask();
		pr.view.asList = true;
		check("a file turned into a symlink, or back, is one row", pr.view.fileChildren().map((n) => [n.path, pr.view.fileItem(n).description]), [
			["b.txt", "+1 −1 · now a symlink, was a file"],
			["c.txt", "+1 −1 · now a file, was a symlink"],
		]);
		check("and opens as what it was and what it is", [await pr.opened("b.txt"), await pr.opened("c.txt")], [
			["b.txt (#7, now a symlink, was a file)", "file\n", "a.txt"],
			["c.txt (#7, now a file, was a symlink)", "a.txt", "now a file\n"],
		]);
	}
	{
		// Files moved, with and without a change beside it
		const picture = (n) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, n]), Buffer.alloc(300, 7)]);
		const pr = scratch(
			({ write }) => (write("a.txt", LINES), write("docs/guide.md", `# Guide\n${LINES}`), write("logo.png", picture(1)), write("tool.bin", picture(2)), write("edited.bin", picture(3)), write("huge.txt", `huge\n${LINES}`), write("Case.txt", `case\n${LINES}`)),
			({ git, write }) => (git("mv", "a.txt", "b.txt"), git("mv", "docs/guide.md", "docs/manual.md"), git("mv", "logo.png", "mark.png"), git("mv", "tool.bin", "tool2.bin"), git("mv", "edited.bin", "edited2.bin"), write("edited2.bin", Buffer.concat([picture(3), Buffer.from([1])])), git("mv", "huge.txt", "huge2.txt"), write("huge2.txt", `huge\n${LINES}more\n`), git("mv", "Case.txt", "case.txt")),
		);
		const moved = (name) => [name, "RENAMED", 0, 0];
		pr.list(moved("b.txt"), moved("docs/manual.md"), moved("mark.png"), moved("tool2.bin"), moved("edited2.bin"), moved("huge2.txt"), moved("case.txt"));
		await pr.ask();
		check("a file only moved says so in its row, in place of its counts", ["b.txt", "docs/manual.md", "mark.png", "tool2.bin", "case.txt"].map((name) => pr.row(name).description), Array(5).fill("moved only"));
		check("one moved and edited doesn't", [pr.row("edited2.bin").description, pr.row("huge2.txt").description], ["binary", "+0 −0 · large diff"]);
		check("it opens to a page saying where from, not two copies alike", await pr.opened("b.txt"), ["b.txt (moved)", "Moved from a.txt, with nothing else changed."]);
		check("a Markdown file and an image too", [await pr.opened("docs/manual.md"), await pr.opened("mark.png"), pr.pages("pullRequests.image").length], [
			["manual.md (moved)", "Moved from docs/guide.md, with nothing else changed."],
			["mark.png (moved)", "Moved from logo.png, with nothing else changed."],
			0,
		]);
		check("and one whose name only changes case", (await pr.opened("case.txt"))[1], "Moved from Case.txt, with nothing else changed.");
		pr.view.hideRenamed = true;
		check("Hide Renamed Files keeps a moved file that changes, though GitHub counts no lines", pr.view.shownFiles().map((f) => f.path), ["edited2.bin", "huge2.txt"]);
		pr.write("b.txt", `${LINES}mine\n`);
		check("one you've edited here opens its diff", (await pr.opened("b.txt"))[0], "b.txt (#7)");
	}
	{
		// A file opened while git is still being asked what the files are
		const pr = scratch(
			({ write }) => (write("tool.bin", Buffer.from([0, 1, 2])), write("deps.lock", "a\n")),
			({ write }) => (write("tool.bin", Buffer.from([0, 3, 2])), write("deps.lock", "b\n"), write(".gitattributes", "deps.lock linguist-generated\n")),
		);
		pr.list(["tool.bin", "MODIFIED", 0, 0], ["deps.lock"]);
		const { run } = pr.view;
		const slow = (args) => args.includes("--numstat") || args.includes("check-attr");
		pr.view.run = async (command, args) => (slow(args) && (await settle(150)), run(command, args));
		pr.view.redraw();
		check("a binary file opened while git is still asked says it's binary", (await pr.opened("tool.bin"))[0], "tool.bin (binary)");
		pr.view.generated = pr.view.binaries = undefined;
		pr.view.redraw();
		check("and a generated one says it's generated", (await pr.opened("deps.lock"))[0], "deps.lock (generated)");
	}
	{
		// A UTF-16 file GitHub gives no counts for, as GitHub lists it again
		const utf16 = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
		const pr = scratch(
			({ write }) => (write("deps.txt", utf16("one\ntwo\n")), write("plainer.txt", utf16("one\ntwo\n"))),
			({ write }) => (write("deps.txt", utf16("one\nthree\nfour\n")), write("plainer.txt", "one\ntwo\nthree\n")),
		);
		const list = () => pr.list(["deps.txt", "MODIFIED", 0, 0], ["plainer.txt", "MODIFIED", 0, 0]);
		list();
		await pr.ask();
		check("a UTF-16 file has its line counts", pr.row("deps.txt").description, "+2 −1");
		check("and one that becomes UTF-8", pr.row("plainer.txt").description, "+1 −0");
		list();
		pr.view.redraw();
		check("and still has them once GitHub lists the files again", [pr.row("deps.txt").description, (await pr.opened("deps.txt"))[0]], ["+2 −1", "deps.txt (#7)"]);
	}
	{
		// A worktree behind the pull request's head, then pulled
		const pr = scratch(
			({ write }) => (write("a.txt", LINES), write("tool.bin", Buffer.from([0, 1, 2]))),
			({ write }) => write("early.txt", "x\n"),
			({ git, write }) => (git("mv", "a.txt", "b.txt"), write("b.txt", `${LINES}more\n`), write("tool.bin", Buffer.from([0, 3, 2]))),
		);
		pr.git("reset", "--quiet", "--hard", "HEAD~1");
		pr.list(["b.txt", "RENAMED", 1, 0], ["tool.bin", "MODIFIED", 0, 0], ["early.txt", "ADDED", 1, 0]);
		await pr.ask();
		pr.git("merge", "--quiet", "--ff-only", pr.head);
		pr.owner.branch = "fix/one";
		const { Jobs } = require("../../shared/background-jobs");
		const { run } = Jobs.prototype;
		Jobs.prototype.run = async () => ({ state: "pulled", behind: 1 });
		await pr.view.catchUp(true);
		Jobs.prototype.run = run;
		await pr.ask();
		check("once it's pulled, a moved file says where from and a binary one says so", [pr.row("b.txt").label, pr.row("tool.bin").description], ["a.txt → b.txt", "binary"]);
		check("and the moved one opens against its old copy", await pr.opened("b.txt"), ["b.txt (#7)", LINES, `${LINES}more\n`]);
	}
	{
		// Changes VS Code's diff shows as two copies alike
		const marked = (text) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]);
		const utf16 = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
		const pr = scratch(
			({ write }) => (write("mark.txt", "one\ntwo\n"), write("wide.txt", "one\ntwo\n"), write("bytes.txt", Buffer.from([0x63, 0xe9, 0x0a])), write("end.txt", "one\ntwo\n"), write("ended.txt", "one\ntwo"), write("indent.py", "if a:\n  b\n  c\n"), write("inner.txt", "a b\n"), write("both.py", "if a:\n  b\n")),
			({ write }) => (write("mark.txt", marked("one\ntwo\n")), write("wide.txt", utf16("one\ntwo\n")), write("bytes.txt", Buffer.from([0x63, 0xe8, 0x0a])), write("end.txt", "one\ntwo"), write("ended.txt", "one\ntwo\n"), write("indent.py", "if a:\n    b\n    c\n"), write("inner.txt", "a  b\n"), write("both.py", "if a:\n    b\n    c\n")),
		);
		pr.list(["mark.txt"], ["wide.txt", "MODIFIED", 0, 0], ["bytes.txt"], ["end.txt"], ["ended.txt"], ["indent.py", "MODIFIED", 2, 2], ["inner.txt"], ["both.py", "MODIFIED", 2, 1]);
		await pr.ask();
		check("a byte order mark put in says so, not two copies alike", await pr.opened("mark.txt"), ["mark.txt (encoding)", "Only the file's encoding changed: UTF-8 → UTF-8 with a byte order mark. Its text is the same."]);
		check("so does a file turned into UTF-16, which isn't large", [pr.row("wide.txt").description, await pr.opened("wide.txt")], ["encoding only", ["wide.txt (encoding)", "Only the file's encoding changed: UTF-8 → UTF-16. Its text is the same."]]);
		check("and one whose bytes that aren't UTF-8 change", await pr.opened("bytes.txt"), ["bytes.txt (encoding)", "Only bytes that aren't UTF-8 changed, which VS Code shows as the same character."]);
		check("a last line that loses its newline says so", [pr.row("end.txt").description, await pr.opened("end.txt")], ["no newline at end", ["end.txt (line endings)", "Only the end of the file changed: its last line no longer ends in a newline."]]);
		check("and one that gains it", [pr.row("ended.txt").description, await pr.opened("ended.txt")], ["newline added at end", ["ended.txt (line endings)", "Only the end of the file changed: its last line now ends in a newline."]]);
		check("a file whose indentation alone changes says its diff leaves it out", [pr.row("indent.py").description, (await pr.opened("indent.py"))[0]], ["+2 −2 · whitespace only", "indent.py (whitespace)"]);
		check("a change of spaces inside a line, or with a line added, opens its diff", [(await pr.opened("inner.txt"))[0], (await pr.opened("both.py"))[0]], ["inner.txt (#7)", "both.py (#7)"]);
		await pr.view.compareCommits(pr.head, pr.head);
		check("a commit's change is told the same way", [(await pr.opened("mark.txt"))[0], (await pr.opened("end.txt"))[0], (await pr.opened("indent.py"))[0]], ["mark.txt (encoding)", "end.txt (line endings)", "indent.py (whitespace)"]);
		pr.view.setRange(undefined);
		pr.fake.settings["diffEditor.ignoreTrimWhitespace"] = false;
		check("with diffs showing whitespace, its diff opens", [pr.row("indent.py").description, (await pr.opened("indent.py"))[0]], ["+2 −2", "indent.py (#7)"]);
	}
	{
		// A file large or binary in the whole change, not in the commits shown
		const many = Array.from({ length: 6000 }, (_, i) => `line ${i}`).join("\n") + "\n";
		const pr = scratch(
			({ write }) => (write("big.txt", "x\n"), write("was.dat", Buffer.from([0, 1]))),
			({ write }) => (write("big.txt", many), write("was.dat", "text\n")),
			({ write }) => (write("big.txt", `${many}one more\n`), write("was.dat", "text\nmore\n")),
		);
		pr.list(["big.txt", "MODIFIED", 6001, 1], ["was.dat", "MODIFIED", 0, 0]);
		await pr.ask();
		check("a large change and a binary one are held back", [(await pr.opened("big.txt"))[0], (await pr.opened("was.dat"))[0]], ["big.txt (large diff)", "was.dat (binary)"]);
		await pr.view.compareCommits(pr.head, pr.head);
		const label = pr.head.slice(0, 7);
		check("but not for a commit that changes one line of them", [(await pr.opened("big.txt"))[0], (await pr.opened("was.dat"))[0]], [`big.txt (${label})`, `was.dat (${label})`]);
		pr.view.setRange(undefined);
		pr.view.keepViewedAt({ "big.txt": { oid: pr.commits[1], at: "2026-01-01" } });
		pr.view.sinceLastViewed = true;
		check("nor for one line changed since you viewed it", (await pr.opened("big.txt"))[0], `big.txt (since ${pr.commits[1].slice(0, 7)})`);
	}
	{
		// A commit's change to a file a later commit moves
		const pr = scratch(
			({ write }) => write("a.txt", LINES),
			({ write }) => write("a.txt", `${LINES}early\n`),
			({ git, write }) => (git("mv", "a.txt", "b.txt"), write("other.txt", "x\n")),
		);
		pr.list(["b.txt", "RENAMED", 1, 0], ["other.txt", "ADDED", 1, 0]);
		await pr.ask();
		await pr.view.compareCommits(pr.commits[1], pr.commits[1]);
		check("a commit's change to a file moved later shows under its new name", await pr.opened("b.txt"), [`b.txt (${pr.commits[1].slice(0, 7)})`, LINES, `${LINES}early\n`]);
		await pr.view.compareCommits(pr.head, pr.head);
		check("and the commit that moves it says it's moved", (await pr.opened("b.txt"))[0], "b.txt (moved)");
	}
	{
		// Open File on an image's and a binary file's page
		const picture = (n) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, n]);
		const pr = scratch(
			({ write }) => (write("logo.png", picture(1)), write("tool.bin", picture(2))),
			({ write }) => (write("logo.png", picture(3)), write("tool.bin", picture(4))),
		);
		pr.list(["logo.png", "MODIFIED", 0, 0], ["tool.bin", "MODIFIED", 0, 0]);
		await pr.ask();
		await pr.view.compareCommits(pr.head, pr.head);
		await pr.opened("logo.png");
		const page = () => pr.pages("pullRequests.image").at(-1);
		await page().receive({ type: "open" });
		check("Open File on a commit's image opens the file in the worktree, as VS Code can't show one from git", pr.fake.executed.at(-1).slice(0, 2).map((a) => (a && a.fsPath) || a), ["vscode.openWith", pr.at("logo.png")]);
		pr.view.setRange(undefined);
		pr.owner.viewing = { number: 7 };
		pr.view.mergedBase = async () => ({ fork: pr.base, renames: new Map() });
		await pr.opened("logo.png");
		check("a merged pull request's image has no Open File", page().webview.html.includes('id="open"'), false);
		await pr.opened("tool.bin");
		check("nor does its binary file", /Open File/.test(pr.pages("pullRequests.unchanged").at(-1).webview.html), false);
	}
	{
		// Close Editors with a note page and a PDF's page open
		const pr = scratch(({ write }) => (write("doc.pdf", "%PDF a\0"), write("tool.bin", Buffer.from([0, 1]))), ({ write }) => (write("doc.pdf", "%PDF b\0"), write("tool.bin", Buffer.from([0, 2]))));
		pr.list(["doc.pdf", "MODIFIED", 0, 0], ["tool.bin", "MODIFIED", 0, 0]);
		await pr.ask();
		await pr.opened("tool.bin");
		pr.view.closeEditors();
		check("closing the pull request's editors closes a held-back file's page", pr.pages("pullRequests.unchanged").length, 0);
		await pr.opened("doc.pdf");
		pr.view.closeEditors();
		check("and a PDF's", pr.pages("pullRequests.pdf").length, 0);
	}
	{
		// Empty files added and deleted
		const added = scratch(({ write }) => write("a.txt", "a\n"), ({ write }) => (write("new.txt", "\n"), write("lib/__init__.py", "")));
		added.list(["lib/__init__.py", "ADDED", 0, 0], ["new.txt", "ADDED", 1, 0]);
		await added.ask();
		const deleted = scratch(({ write }) => (write("a.txt", "a\n"), write("gone.txt", "")), ({ remove }) => remove("gone.txt"));
		deleted.list(["gone.txt", "DELETED", 0, 0]);
		await deleted.ask();
		check("an empty file added or deleted says it's empty in its row", [added.row("lib/__init__.py").description, added.row("new.txt").description, deleted.row("gone.txt").description], ["empty file", "+1 −0", "empty file"]);
	}
	{
		// What a row says of a file while less than the whole change is shown
		const pr = scratch(
			({ write }) => (write("a.txt", LINES), write("b.txt", "b\n"), write("run.sh", "x\n"), write("pic.bin", Buffer.from([0, 1])), write("moved.txt", LINES)),
			({ write, at }) => (write("a.txt", `${LINES}one\ntwo\nthree\n`), write("b.txt", "b\nc\n"), require("fs").chmodSync(at("run.sh"), 0o755), write("pic.bin", "text\n")),
			({ git, write }) => (write("a.txt", `${LINES}one\n`), write("run.sh", "x\ny\n"), write("pic.bin", "text\nmore\n"), git("mv", "moved.txt", "there.txt")),
		);
		pr.list(["a.txt", "MODIFIED", 1, 0], ["b.txt", "MODIFIED", 1, 0], ["run.sh", "MODIFIED", 1, 0], ["pic.bin", "MODIFIED", 0, 0], ["there.txt", "RENAMED", 0, 0]);
		await pr.ask();
		const says = () => ["a.txt", "b.txt", "run.sh", "pic.bin", "there.txt"].map((name) => pr.row(name).description);
		const whole = ["+1 −0", "+1 −0", "+1 −0 · made executable", "binary", "moved only"];
		check("rows count the pull request's whole change", says(), whole);
		await pr.view.compareCommits(pr.head, pr.head);
		check("and only the commits' own change while those are shown", says(), ["+0 −2", "unchanged", "+1 −0", "+1 −0", "moved only"]);
		await pr.view.compareCommits(pr.commits[1], pr.commits[1]);
		check("whichever commit it is", says(), ["+3 −0", "+1 −0", "made executable · -rw-r--r-- → -rwxr-xr-x", "binary", "unchanged"]);
		pr.view.setRange(undefined);
		pr.view.keepViewedAt({ "a.txt": { oid: pr.commits[1], at: "2026-01-01" }, "b.txt": { oid: pr.commits[1], at: "2026-01-01" } });
		for (const f of pr.view.detail.files) if (f.path === "b.txt") f.viewed = true;
		pr.view.sinceLastViewed = true;
		await pr.view.findSince();
		check("and what changed since you viewed each file", says(), ["+0 −2", "unchanged", ...whole.slice(2)]);
	}
	{
		// A file a commit changes and a later one puts back
		const pr = scratch(
			({ write }) => (write("a.txt", LINES), write("lib/b.txt", "b\n")),
			({ write }) => (write("a.txt", `${LINES}one\n`), write("lib/b.txt", "tried\n"), write("gone.txt", "soon\n")),
			({ write, remove }) => (write("lib/b.txt", "b\n"), remove("gone.txt")),
			({ git, write }) => {
				git("checkout", "--quiet", "main");
				write("mains.txt", "main\n");
				git("add", "--all");
				git("commit", "--quiet", "--message", "main");
				git("checkout", "--quiet", "fix/one");
				git("merge", "--quiet", "--no-commit", "--no-ff", "main");
			},
		);
		pr.list(["a.txt", "MODIFIED", 1, 0]);
		await pr.ask();
		const rowsShown = () => pr.view.fileChildren().flatMap((n) => (n.kind === "folder" ? n.children : [n]));
		const rowOf = (name) => rowsShown().filter((n) => n.path === name).map((n) => pr.view.fileItem(n))[0] || {};
		const names = () => rowsShown().map((n) => n.path);
		await pr.view.compareCommits(pr.commits[1], pr.commits[1]);
		check("a file a commit changes that a later one puts back is listed for that commit, as on GitHub", names(), ["lib/b.txt", "a.txt", "gone.txt"]);
		check("and says so, with no box to mark it viewed, as it isn't in the pull request", [rowOf("lib/b.txt").description, rowOf("lib/b.txt").checkboxState, rowOf("gone.txt").description], ["+1 −1 · undone by a later commit", undefined, "+1 −0 · undone by a later commit"]);
		const label = pr.commits[1].slice(0, 7);
		check("it opens to its change in that commit", await pr.opened("lib/b.txt"), [`b.txt (${label})`, "b\n", "tried\n"]);
		check("and on its own when the commit added it", await pr.opened("gone.txt"), ["soon\n"]);
		pr.view.filesView = { visible: true, selection: [], reveal: async () => {} };
		const before = pr.fake.executed.length;
		await pr.view.stepFile(1, { from: "lib/b.txt" });
		await pr.view.stepFile(1, { from: "a.txt" });
		check("Cmd+E steps through it too", pr.fake.executed.slice(before).filter((e) => /^vscode\.(diff|openWith)$/.test(e[0])).map((e) => (e[0] === "vscode.diff" ? e[3] : e[1].path)), [`a.txt (${label})`, "/gone.txt"]);
		await pr.view.compareCommits(pr.commits[1], pr.head);
		check("commits that put it back, or merge main in, list no more than they change", names(), ["a.txt"]);
		pr.view.setRange(undefined);
		check("and all commits list only the pull request's files", names(), ["a.txt"]);
	}
	{
		// All Changes while less than the whole change is shown
		const pr = scratch(
			({ write }) => (write("a.txt", LINES), write("b.txt", "b\n"), write("c.txt", "c\n"), write("was.txt", LINES), write("data.bin", Buffer.from([0, 1]))),
			({ write }) => (write("a.txt", `${LINES}one\n`), write("c.txt", "c\nc\n"), write("was.txt", `${LINES}x\n`), write("data.bin", "text\n")),
			({ write, git }) => (write("a.txt", `${LINES}one\ntwo\n`), write("b.txt", "bb\n"), git("mv", "was.txt", "now.txt"), write("data.bin", "text\nmore\n")),
		);
		pr.list(["a.txt", "MODIFIED", 2, 0], ["b.txt", "MODIFIED", 1, 1], ["c.txt", "MODIFIED", 1, 0], ["now.txt", "RENAMED", 1, 0], ["data.bin", "MODIFIED", 0, 0]);
		await pr.ask();
		const all = async () => {
			await pr.view.openAllChanges();
			const [, title, files] = pr.fake.executed.filter((e) => e[0] === "vscode.changes").at(-1);
			return [title, ...(await Promise.all(files.map(async ([, left, right]) => [await pr.text(left), await pr.text(right)])))];
		};
		await pr.view.compareCommits(pr.head, pr.head);
		const last = pr.head.slice(0, 7);
		check("All Changes shows only what the commits shown change", await all(), [`#7: One (${last})`, [`${LINES}one\n`, `${LINES}one\ntwo\n`], ["b\n", "bb\n"], [`${LINES}x\n`, `${LINES}x\n`], ["text\n", "text\nmore\n"]]);
		await pr.view.compareCommits(pr.commits[1], pr.commits[1]);
		check("a file moved later from under its old name", (await all()).at(-1), [LINES, `${LINES}x\n`]);
		pr.view.setRange(undefined);
		pr.view.keepViewedAt(Object.fromEntries(["a.txt", "c.txt", "data.bin"].map((name) => [name, { oid: pr.commits[1], at: "2026-01-01" }])));
		for (const f of pr.view.detail.files) f.viewed = f.path === "c.txt";
		pr.view.sinceLastViewed = true;
		check(
			"and each file since you viewed it",
			await all(),
			["#7: One (since you viewed each file)", [`${LINES}one\n`, `${LINES}one\ntwo\n`], ["b\n", "bb\n"], [LINES, `${LINES}x\n`], ["text\n", "text\nmore\n"]],
		);
		pr.view.sinceLastViewed = false;
		check("all commits still show the whole change", [(await all())[0], (await all()).length], ["#7: One", 5]);
	}
	{
		// More files than GitHub lists
		const pr = scratch(({ write }) => write("a.txt", "a\n"), ({ write }) => write("a.txt", "b\n"));
		pr.list(["a.txt"]);
		pr.view.error = "";
		check("a pull request GitHub lists whole has no note", pr.view.message(), undefined);
		const { detailOf } = require("../source-github");
		pr.view.detail = detailOf({ ...node7, baseRefOid: pr.base, headRefOid: pr.head, changedFiles: 3412, files: { nodes: Array.from({ length: 3000 }, (_, i) => ({ path: `f${i}.txt`, changeType: "ADDED", additions: 1, deletions: 0 })) } });
		check("one with more files than GitHub lists says so above them", pr.view.message(), "GitHub lists 3,000 of this pull request's 3,412 files. The other 412 aren't shown here.");
		check("and still draws its rows", pr.view.fileChildren().length, 3000);
		pr.view.setNameFilter("f299");
		check("with a filter on too", [pr.view.fileChildren().length, /^GitHub lists 3,000/.test(pr.view.message())], [11, true]);
	}
	{
		// A fork's pull request, and a file it deletes, on GitHub
		const pr = scratch(({ write }) => (write("lib/a.txt", "a\n"), write("gone.txt", "x\n")), ({ write, remove }) => (write("lib/a.txt", "b\n"), remove("gone.txt")));
		const tip = "9".repeat(40);
		const { detailOf } = require("../source-github");
		const detail = (more) => detailOf({ ...node7, baseRefOid: pr.base, headRefOid: pr.head, files: { nodes: [{ path: "lib/a.txt", changeType: "MODIFIED" }, { path: "gone.txt", changeType: "DELETED" }] }, ...more });
		pr.view.detail = detail();
		const copied = [];
		pr.view.copyLink = async (url) => copied.push(url);
		const copy = async () => {
			copied.length = 0;
			await pr.view.copyGitHubFileLink("lib/a.txt");
			await pr.view.copyGitHubFolderLink({ kind: "folder", path: "lib" });
			return copied;
		};
		check("a file's and a folder's link name the branch", await copy(), ["https://github.com/owner/shop/blob/fix/one/lib/a.txt", "https://github.com/owner/shop/tree/fix/one/lib"]);
		pr.view.detail = detail({ isCrossRepository: true, headRepository: { nameWithOwner: "someone/shop" } });
		check("a fork's name its branch in the fork, where it is", await copy(), ["https://github.com/someone/shop/blob/fix/one/lib/a.txt", "https://github.com/someone/shop/tree/fix/one/lib"]);
		pr.view.detail = detail({ isCrossRepository: true, headRepository: null });
		check("and the commit once the fork is deleted", await copy(), [`https://github.com/owner/shop/blob/${pr.head}/lib/a.txt`, `https://github.com/owner/shop/tree/${pr.head}/lib`]);
		pr.view.base = async () => ({ fork: pr.base, renames: new Map() });
		pr.view.detail = { ...detail(), baseOid: tip };
		await pr.view.openFileOnGitHub("gone.txt");
		check("a deleted file opens on GitHub where the branch left its base, as the base may have moved or deleted it since", pr.fake.opened.at(-1), `https://github.com/owner/shop/blob/${pr.base}/gone.txt`);
	}
	{
		// What's the pull request's own change since you viewed it, after it
		// merged main in, with a git set to show diffs its own way
		const pr = scratch(
			({ write }) => (write("a.txt", LINES), write("[a].txt", LINES)),
			({ write }) => (write("a.txt", `${LINES}one\n`), write("[a].txt", `${LINES}one\n`)),
			({ git, write }) => {
				git("checkout", "--quiet", "main");
				write("[a].txt", `main\n${LINES}`);
				git("add", "--all");
				git("commit", "--quiet", "--message", "main");
				git("checkout", "--quiet", "fix/one");
				git("merge", "--quiet", "--no-commit", "--no-ff", "main");
				write("a.txt", `${LINES}one\ntwo\n`);
			},
		);
		pr.list(["a.txt", "MODIFIED", 2, 0], ["[a].txt", "MODIFIED", 1, 0]);
		pr.view.detail.baseOid = pr.git("rev-parse", "main");
		pr.view.keepViewedAt(Object.fromEntries(["a.txt", "[a].txt"].map((name) => [name, { oid: pr.commits[1], at: "2026-01-01" }])));
		for (const f of pr.view.detail.files) f.viewed = true;
		pr.view.sinceLastViewed = true;
		const changed = async () => {
			pr.view.since = undefined;
			await pr.view.findSince();
			return [...pr.view.since.files.keys()];
		};
		check("a file named like a pattern isn't taken for the ones it matches", await changed(), ["a.txt"]);
		pr.git("config", "diff.external", "true");
		check("and a diff tool of git's own doesn't hide what changed", await changed(), ["a.txt"]);
	}
	{
		// A commit made here, not yet pushed
		const pr = scratch(({ write }) => (write("a.txt", LINES), write("tool", "t\n")), ({ write }) => write("a.txt", `${LINES}one\n`));
		pr.list(["a.txt", "MODIFIED", 1, 0]);
		await pr.ask();
		const headMoved = async () => pr.view.headMoved && pr.view.headMoved();
		await headMoved();
		const asked = await pr.view.base();
		await headMoved();
		check("the Files view asks nothing again while the worktree's commit is the same", (await pr.view.base()) === asked, true);
		pr.git("mv", "a.txt", "moved.txt");
		pr.git("commit", "--quiet", "--message", "moved");
		await headMoved();
		check("a commit made here has it ask git again", [...(await pr.view.base()).renames], [["moved.txt", "a.txt"]]);
		pr.view.loadHeld("a.txt");
		const loaded = pr.view.loadedHeavy.size;
		pr.git("commit", "--quiet", "--allow-empty", "--message", "again");
		await headMoved();
		pr.view.loadHeld("a.txt");
		check("and a diff you loaded stays loaded", pr.view.loadedHeavy.size, loaded);
	}
	{
		// Symlinks named as an image is, which aren't one
		const pr = scratch(
			({ link, write }) => (link("logo.png", "a.png"), link("gone.pdf", "a.pdf"), write("real.png", Buffer.from([0x89, 0x50, 0, 1]))),
			({ link, remove }) => (remove("logo.png"), link("logo.png", "b.png"), remove("gone.pdf"), link("new.png", "c.png"), remove("real.png"), link("real.png", "a.png")),
		);
		pr.list(["logo.png"], ["gone.pdf", "DELETED", 0, 1], ["new.png", "ADDED", 1, 0], ["real.png", "CHANGED", 1, 1]);
		await pr.ask();
		check("a symlink named as an image opens as where it points", await pr.opened("logo.png"), ["logo.png (#7)", "a.png", "b.png"]);
		check("as text, not in VS Code's own editor for images", pr.fake.executed.filter((e) => e[0] === "vscode.diff").map((e) => (e[4] || {}).override).at(-1), false);
		check("so does one added, or deleted and named as a PDF", [await pr.opened("new.png"), await pr.opened("gone.pdf")], [["c.png"], ["a.pdf"]]);
		check("an image made a symlink still shows its image", (await pr.opened("real.png"))[0], "pullRequests.image");
		await pr.view.compareCommits(pr.head, pr.head);
		check("in a commit too", (await pr.opened("logo.png")).slice(1), ["a.png", "b.png"]);
		pr.view.setRange(undefined);

		// Compared with the worktree
		const compared = async (name) => {
			await pr.view.compareHeadWithLocal(name);
			const [, left, right] = pr.fake.executed.filter((e) => e[0] === "vscode.diff").at(-1);
			return [await pr.text(left), await pr.text(right)];
		};
		pr.remove("logo.png");
		pr.link("logo.png", "nowhere.png");
		check("Compare Pull Request Head with Local shows where a symlink points now, not the file it points to", await compared("logo.png"), ["b.png", "nowhere.png"]);
	}
	{
		// The image page's script, on an image that loads and ones that don't
		const { imageHtml } = require("../image-view");
		const script = imageHtml({ file: "a.png", change: "ADDED", right: { bytes: 1, data: Buffer.from("x") }, nonce: "n" }).match(/<script nonce="n">([\s\S]*?)<\/script>/)[1];
		const image = (complete, naturalWidth) => {
			const box = {};
			return { complete, naturalWidth, naturalHeight: 4, box, on: {}, addEventListener(name, f) { this.on[name] = f; }, closest: () => ({ querySelector: () => box }), replaceWith(note) { this.note = note.textContent; } };
		};
		const images = [image(true, 3), image(true, 0), image(false, 0)];
		new Function("acquireVsCodeApi", "document", script)(() => ({}), { querySelectorAll: () => images, getElementById: () => null, createElement: () => ({}) });
		if (images[2].on.error) images[2].on.error();
		check("an image that can't be drawn says so, not an empty box", images.map((i) => i.note || i.box.textContent), ["3 × 4 px", "This version can't be drawn as an image.", "This version can't be drawn as an image."]);
	}
	{
		// Files kept in Git LFS: git has a pointer to each, and the worktree the
		// file itself, which a stand-in for git-lfs puts there
		const pointer = (size) => `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize ${size}\n`;
		const pr = scratch(
			({ write, git, root }) => {
				require("fs").writeFileSync(`${root}/smudge`, '#!/bin/sh\nread -r a; read -r b; read -r c size; printf "image of %s" "$size"\n', { mode: 0o755 });
				git("config", "filter.lfs.smudge", `${root}/smudge`);
				git("config", "filter.lfs.clean", "cat");
				write(".gitattributes", "*.png filter=lfs diff=lfs merge=lfs -text\n*.psd filter=lfs diff=lfs merge=lfs -text\n");
				for (const name of ["logo.png", "a.psd", "old.psd"]) write(name, pointer(120));
			},
			({ write, remove }) => (write("logo.png", pointer(2048)), write("a.psd", pointer(12288)), remove("old.psd"), write("new.psd", pointer(5))),
		);
		pr.list(["logo.png"], ["a.psd"], ["old.psd", "DELETED", 0, 3], ["new.psd", "ADDED", 3, 0]);
		pr.write("a.psd", Buffer.alloc(12288));
		pr.write("logo.png", "image of 2048");
		await pr.ask();
		check("a file in Git LFS says so in its row, not how its pointer changed", ["a.psd", "old.psd", "new.psd"].map((name) => pr.row(name).description), ["Git LFS", "Git LFS", "Git LFS"]);
		check("it opens to a page giving its sizes, not its pointer against the file", await pr.opened("a.psd"), ["a.psd (Git LFS)", "This file is kept in Git LFS, so its diff isn't shown: 120 B → 12.0 KB."]);
		check("with no Load Diff", pr.pages("pullRequests.unchanged").some((p) => /Load Diff/.test(p.webview.html)), false);
		check("one added or deleted gives its one size", [(await pr.opened("new.psd"))[1], (await pr.opened("old.psd"))[1]], ["This file is kept in Git LFS, so its diff isn't shown: 5 B.", "This file is kept in Git LFS, so its diff isn't shown: 120 B."]);
		const images = () => [...pr.pages("pullRequests.image").at(-1).webview.html.matchAll(/base64,([^"]*)"/g)].map((m) => Buffer.from(m[1], "base64").toString());
		await pr.opened("logo.png");
		check("an image in it shows both images, as GitHub does", images(), ["image of 120", "image of 2048"]);
		await pr.view.compareCommits(pr.head, pr.head);
		await pr.opened("logo.png");
		check("in a commit too", images(), ["image of 120", "image of 2048"]);
		pr.view.setRange(undefined);
		pr.git("config", "--unset", "filter.lfs.smudge");
		await pr.opened("logo.png");
		check("one git can't fetch says it isn't here", [images(), /Kept in Git LFS, and not downloaded here/.test(pr.pages("pullRequests.image").at(-1).webview.html)], [["image of 2048"], true]);
		await pr.view.openAllChanges();
		check("All Changes leaves them out and says why", (pr.fake.messages.at(-1) || {}).text, "Left out of All Changes, as they're in Git LFS: logo.png, a.psd, old.psd and new.psd.");
	}
	{
		// Names with spaces in the Files filter
		const { fileFilter } = require("../file-filter");
		const paths = ["my file.txt", "my.txt", "docs/a file.md", "file.js"];
		const pick = (text) => paths.filter(fileFilter(text));
		check("words in quotes are matched as one", [pick('"my file"'), pick('"a file.md" my.txt'), pick('"* file.*"'), pick('"docs/a file.*"')], [["my file.txt"], ["my.txt", "docs/a file.md"], ["my file.txt", "docs/a file.md"], ["docs/a file.md"]]);
		check("a quote not yet closed takes the rest", pick('"my fi'), ["my file.txt"]);
	}
	{
		// A new file that can be run
		const pr = scratch(({ write }) => write("a.txt", "a\n"), ({ write, at }) => (write("run.sh", "x\n"), require("fs").chmodSync(at("run.sh"), 0o755), write("plain.sh", "x\n")));
		pr.list(["run.sh", "ADDED", 1, 0], ["plain.sh", "ADDED", 1, 0]);
		await pr.ask();
		const says = () => ["run.sh", "plain.sh"].map((name) => pr.row(name).description);
		check("a new file that can be run says so in its row", says(), ["+1 −0 · executable", "+1 −0"]);
		await pr.view.compareCommits(pr.head, pr.head);
		check("in its commit too", says(), ["+1 −0 · executable", "+1 −0"]);
	}
	{
		// A file moved whose line endings change
		const pr = scratch(({ write }) => (write("a.txt", LINES), write("b.txt", LINES)), ({ git, write }) => (git("mv", "a.txt", "ends.txt"), write("ends.txt", LINES.replace(/\n/g, "\r\n").replace("1\r\n", "1\n").replace("2\r\n", "2\n").replace("3\r\n", "3\n").replace("4\r\n", "4\n").replace("5\r\n", "5\n")), git("mv", "b.txt", "other.txt"), write("other.txt", `${LINES}x\n`)));
		pr.list(["ends.txt", "RENAMED", 3, 3], ["other.txt", "RENAMED", 1, 0]);
		await pr.ask();
		check("a file moved whose line endings alone change says so", ["ends.txt", "other.txt"].map((name) => pr.row(name).description), ["line endings only · LF → mixed", "+1 −0"]);
		check("and its page too", (await pr.opened("ends.txt"))[0], "ends.txt (line endings)");
	}
	{
		// Commenting on a file that opens to a page in place of its diff
		const pr = scratch(({ write }) => (write("a.sh", "x\n"), write("tool.bin", Buffer.from([0, 1])), write("old.txt", LINES)), ({ write, at, git }) => (require("fs").chmodSync(at("a.sh"), 0o755), write("tool.bin", Buffer.from([0, 2])), git("mv", "old.txt", "new.txt")));
		pr.list(["a.sh", "MODIFIED", 0, 0], ["tool.bin", "MODIFIED", 0, 0], ["new.txt", "RENAMED", 0, 0]);
		await pr.ask();
		const offered = async (name) => {
			await pr.opened(name);
			const found = /href="command:reviewComments\.commentOnFile\?([^"]*)"/.exec(pr.pages("pullRequests.unchanged").at(-1).webview.html);
			return found && JSON.parse(decodeURIComponent(found[1]));
		};
		check("a file whose permissions alone change, or only moved, offers Comment on File on its page", [await offered("a.sh"), await offered("new.txt")], [[{ path: "a.sh" }], [{ path: "new.txt" }]]);
		check("a binary one doesn't, as no editor shows its comments", await offered("tool.bin"), null);
	}
	{
		// Commits compared, then force-pushed away
		const pr = scratch(({ write }) => write("a.txt", "a\n"), ({ write }) => write("a.txt", "a\nold\n"));
		pr.list(["a.txt", "MODIFIED", 1, 0]);
		const detail = pr.view.detail;
		const answer = async (...oids) => {
			pr.owner.source.detail = async () => ({ detail: { ...detail, commits: oids.map((oid) => ({ oid, subject: "x" })) } });
			await pr.view.refresh();
			return !!pr.view.rangeChanges();
		};
		await answer(pr.head);
		await pr.view.compareCommits(pr.head, pr.head);
		check("the commits compared stay so as others are pushed, and once they're force-pushed away Files is back to every commit", [await answer("f".repeat(40), pr.head), await answer("f".repeat(40))], [true, false]);
	}
	{
		// A long list of files since you viewed each
		const pr = scratch(({ write }) => write("f0.txt", "a\n"), ({ write }) => write("f0.txt", "b\n"));
		pr.list(...Array.from({ length: 300 }, (_, i) => [`f${i}.txt`]));
		pr.view.sinceLastViewed = true;
		await pr.view.findSince();
		let keys = 0;
		const { sinceKey } = pr.view;
		pr.view.sinceKey = function () {
			keys++;
			return sinceKey.call(this);
		};
		for (const f of pr.view.detail.files) pr.row(f.path);
		check("drawing every row since you viewed each file asks once what's viewed, not once per row", keys, 1);
		await settle();
		pr.view.detail.files[0].viewed = true;
		check("and again once something has changed", !!pr.view.sinceChanges(), false);
	}
	{
		// A PDF in Git LFS that isn't downloaded
		const pointer = (size) => `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize ${size}\n`;
		const pr = scratch(({ write }) => write("a.pdf", pointer(1)), ({ write }) => (write("a.pdf", pointer(2))));
		pr.list(["a.pdf"]);
		await pr.ask();
		await pr.opened("a.pdf");
		check("a PDF in Git LFS that isn't here says so", pr.view.pdfPanel.shown.load.sides.map((s) => s.note), ["Kept in Git LFS, and not downloaded here.", "Kept in Git LFS, and not downloaded here."]);
	}
	{
		// A worktree behind the pull request's head, which has since merged
		// main in, and one ahead of it, with main merged in but not pushed
		const at = (n, first, last) => LINES.replace("1\n", `${first}\n`) + `${last}\n`;
		const made = () => {
			const pr = scratch(
				({ write, link }) => (write("shared.txt", at(0, "a", "z")), write("ends.txt", LINES), write("old.txt", LINES), link("link", "a")),
				({ write, remove, link }) => (write("shared.txt", at(0, "mine", "z")), remove("link"), link("link", "mine")),
			);
			const { git, write, remove, link } = pr;
			const [m1, h1] = pr.commits;
			git("checkout", "--quiet", "main");
			write("shared.txt", at(0, "a", "theirs"));
			write("gone.txt", "from main\n");
			remove("link");
			link("link", "theirs");
			const m2 = pr.commit();
			git("checkout", "--quiet", "-b", "ahead", h1);
			const merge = () => {
				try {
					git("merge", "--quiet", "main");
				} catch {}
				write("shared.txt", at(0, "mine", "theirs"));
				remove("link");
				link("link", "mine");
			};
			merge();
			const ahead = pr.commit();
			git("mv", "old.txt", "moved.txt");
			remove("gone.txt");
			write("tool.bin", Buffer.from([0, 1]));
			write("ends.txt", LINES.replace(/\n/g, "\r\n"));
			const h2 = pr.commit();
			return { pr, m1, h1, m2, ahead, h2 };
		};
		const since = async (pr) => {
			pr.view.sinceLastViewed = true;
			await pr.view.findSince();
			const shown = [(await pr.opened("shared.txt")).slice(1), (await pr.opened("link")).slice(1)];
			await pr.view.openAllChanges();
			const [, , resources] = pr.fake.executed.filter((e) => e[0] === "vscode.changes").at(-1);
			const changes = Object.fromEntries(await Promise.all(resources.map(async ([local, left, right]) => [require("path").basename(local.fsPath), [left && (await pr.text(left)), right && (await pr.text(right))]])));
			pr.view.sinceLastViewed = false;
			return { shown, changes };
		};
		const files = [["shared.txt"], ["link"], ["ends.txt", "MODIFIED", 12, 12], ["moved.txt", "RENAMED", 0, 0], ["gone.txt", "DELETED", 0, 1], ["tool.bin", "ADDED", 0, 0]];
		{
			const { pr, h1, m2, h2 } = made();
			pr.git("checkout", "--quiet", "fix/one");
			pr.list(...files);
			Object.assign(pr.view.detail, { baseOid: m2, headOid: h2 });
			await pr.ask();
			const { shown, changes } = await since(pr);
			const both = [[at(0, "a", "theirs"), at(0, "mine", "theirs")], ["theirs", "mine"]];
			check("in a worktree behind the pull request, a file not viewed yet opens without main's changes", shown, both);
			check("and so in All Changes, a file main added and the pull request deletes too", [changes["shared.txt"], changes.link, changes["gone.txt"]], [...both, ["from main\n", undefined]]);
			check("in all commits, a symlink too", (await pr.opened("link")).slice(1), both[1]);
			check("and a file main added that the pull request deletes", await pr.opened("gone.txt"), ["from main\n"]);
			await pr.view.openFileOnGitHub("gone.txt");
			check("which opens on GitHub where it was last", String(pr.fake.opened.at(-1)).includes(`/${m2}/`), true);
			check("a worktree file still opens against where the worktree left main", (await pr.opened("shared.txt")).slice(1), [at(0, "a", "z"), at(0, "mine", "z")]);
			check("rows say what the pull request changes, not the worktree", [pr.row("moved.txt").label, ...["ends.txt", "tool.bin"].map((name) => pr.row(name).description)], ["old.txt → moved.txt", "line endings only · LF → CRLF", "binary"]);
			await pr.view.compareCommits(h2, h2);
			check("and in one commit", (await pr.opened("gone.txt"))[0], "from main\n");
			check("the worktree is where it was", pr.git("rev-parse", "HEAD"), h1);
		}
		{
			const { pr, m2, h1, ahead } = made();
			pr.git("checkout", "--quiet", "-B", "fix/one", ahead);
			pr.list(["shared.txt"], ["link"]);
			Object.assign(pr.view.detail, { baseOid: m2, headOid: h1 });
			await pr.ask();
			const { shown, changes } = await since(pr);
			const both = [[at(0, "a", "z"), at(0, "mine", "z")], ["a", "mine"]];
			check("in a worktree ahead of it, with main merged in, a file not viewed yet opens as the pull request has it", shown, both);
			check("and so in All Changes", [changes["shared.txt"], changes.link], both);
			check("in all commits it opens with what's here, without main's changes", (await pr.opened("shared.txt")).slice(1), [at(0, "a", "theirs"), at(0, "mine", "theirs")]);
		}
	}
	await settle();
	cleanUp();
	check.done();
})();
