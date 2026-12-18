// Checks that a file whose permissions change says so in its row and where it
// opens, alone or with an edit or a move, and that only a file whose diff is
// really missing counts as too large; read by real git in a repository of its
// own.
const { execFile, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, checker, settle } = require("../../test-support/fake-vscode");

const check = checker();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "modes."));
const shop = path.join(root, "shop");
process.env.HOME = root;
fs.mkdirSync(shop);
const git = (...args) => execFileSync("git", ["-C", shop, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const at = (name) => path.join(shop, name);
const write = (name, text, mode = 0o644) => {
	fs.mkdirSync(path.dirname(at(name)), { recursive: true });
	fs.writeFileSync(at(name), text);
	fs.chmodSync(at(name), mode);
};
const commit = (message) => (git("add", "--all"), git("commit", "--quiet", "--message", message), git("rev-parse", "HEAD"));
git("init", "--quiet", "--initial-branch=main");
const lines = "1\n2\n3\n4\n5\n6\n7\n8\n";
write("on.sh", lines);
write("off.sh", `${lines}off\n`, 0o755);
write("guide.md", "# Guide\n");
write("logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]));
write("tool.bin", Buffer.from([0, 1, 2, 0]));
write("edited.sh", `${lines}edited\n`);
write("moved.sh", `${lines}moved\n`);
write("plain.txt", `${lines}plain\n`);
write("late.sh", `${lines}late\n`);
write("turned.txt", "on.sh");
write("ends.sh", "1\n2\n");
const baseOid = commit("base");
git("checkout", "--quiet", "-b", "fix/one");
write("edited.sh", `${lines}changed\n`, 0o755);
write("plain.txt", `${lines}changed\n`);
const first = commit("edits");
for (const name of ["on.sh", "guide.md", "logo.png", "tool.bin", "moved.sh", "late.sh"]) fs.chmodSync(at(name), 0o755);
fs.chmodSync(at("off.sh"), 0o644);
write("ends.sh", "1\r\n2\r\n", 0o755);
git("mv", "moved.sh", "new.sh");
fs.unlinkSync(at("turned.txt"));
fs.symlinkSync("on.sh", at("turned.txt"));
const headOid = commit("modes");

const fake = fakeVscode({ folders: [shop] });
load(path.join(__dirname, ".."), fake.vscode);
fake.vscode.workspace.fs.stat = async (uri) => fs.statSync(uri.fsPath);
fake.vscode.workspace.fs.readFile = async (uri) => fs.readFileSync(uri.fsPath);
const { ThisPullRequest } = require("../this-pull-request");
const run = (command, args) => new Promise((resolve) => execFile(command, args, (err, out, stderr) => resolve({ err: err && (stderr.trim() || err.message), out })));
const context = () => fakeContext({ globalState: {}, globalStorage: path.join(root, "storage") });
const owner = () => ({ dir: shop, repo: "owner/shop", shown: { number: 7, branch: "fix/one", title: "One" }, source: { setViewedMany: async () => ({ refused: [] }) }, saveList() {}, show() {} });
const view = new ThisPullRequest(context(), owner(), run);
view.key = "owner/shop#7";
const file = (name, change = "MODIFIED", counts = 0) => ({ path: name, change, additions: counts, deletions: counts, comments: 0, threads: [] });
const files = () => [file("on.sh"), file("off.sh"), file("guide.md"), file("logo.png"), file("tool.bin"), file("edited.sh", "MODIFIED", 1), file("new.sh", "RENAMED"), file("plain.txt", "MODIFIED", 1), file("late.sh"), file("turned.txt", "CHANGED"), file("huge.txt"), file("ends.sh", "MODIFIED", 2)];
view.detail = { id: "PR_7", number: 7, headOid, baseOid, base: "main", files: files(), commits: [] };

const row = (name) => view.fileItem({ kind: "file", name: path.posix.basename(name), path: name, file: view.detail.files.find((f) => f.path === name) });
const notes = () => fake.panels.filter((p) => p.viewType === "pullRequests.unchanged" && !p.disposed);
const images = () => fake.panels.filter((p) => p.viewType === "pullRequests.image" && !p.disposed);
const says = (panel) => (panel ? [panel.title, panel.webview.html.match(/<p>(.*?)<\/p>/)[1], [...panel.webview.html.matchAll(/>([^<>]+)<\/a>/g)].map((m) => m[1])] : "no page");
// Opens a file, giving its page, or the title of its diff
const opened = async (name, options) => {
	const before = fake.executed.length;
	await view.openFile(name, options);
	const diff = fake.executed.slice(before).find((e) => e[0] === "vscode.diff");
	return diff ? diff[3] : says(notes().at(-1));
};

(async () => {
	check("before git has said, a file with no counts isn't called large", row("on.sh").description, "+0 −0");
	await view.findBinaries();
	if (view.findEntries) await view.findEntries();

	// The rows
	check("a file made executable says so in its row", row("on.sh").description, "made executable · -rw-r--r-- → -rwxr-xr-x");
	check("and one no longer executable", row("off.sh").description, "no longer executable · -rwxr-xr-x → -rw-r--r--");
	check("its tooltip says so too", row("on.sh").tooltip.split("\n")[1], "Modified (M), made executable (-rw-r--r-- → -rwxr-xr-x)");
	check("an image and a binary file say it, not binary", [row("logo.png").description, row("tool.bin").description], ["made executable · -rw-r--r-- → -rwxr-xr-x", "made executable · -rw-r--r-- → -rwxr-xr-x"]);
	check("an edited file made executable has its counts too", row("edited.sh").description, "+1 −1 · made executable");
	check("a moved file made executable says both", [row("new.sh").description, row("new.sh").tooltip.split("\n")[1]], ["made executable · -rw-r--r-- → -rwxr-xr-x", "Renamed (R), made executable (-rw-r--r-- → -rwxr-xr-x)"]);
	check("a file turned into a symlink to what it said says so", row("turned.txt").description, "now a symlink, was a file · -rw-r--r-- → lrwxr-xr-x");
	check("a file with only an edit says nothing of its permissions", [row("plain.txt").description, row("plain.txt").tooltip.split("\n")[1]], ["+1 −1", "Modified (M), +1 −1"]);
	check("a file GitHub gives no counts for and git knows no mode change of is still large", row("huge.txt").description, "+0 −0 · large diff");

	// What each opens to
	const page = (title, text) => [title, text, ["Open File", "Mark Viewed", "Comment on File"]];
	check("it opens to a page saying so, with no diff to load", await opened("on.sh"), page("on.sh (made executable)", "File permissions changed: made executable (-rw-r--r-- → -rwxr-xr-x). Its contents are the same."));
	check("and one no longer executable", await opened("off.sh"), page("off.sh (no longer executable)", "File permissions changed: no longer executable (-rwxr-xr-x → -rw-r--r--). Its contents are the same."));
	check("a Markdown file too", (await opened("guide.md"))[0], "guide.md (made executable)");
	check("a binary file too", (await opened("tool.bin"))[0], "tool.bin (made executable)");
	check("an image too, with no image page of two copies", [(await opened("logo.png"))[0], images().length], ["logo.png (made executable)", 0]);
	check("a moved one says where from", await opened("new.sh"), page("new.sh (made executable)", "Moved from moved.sh. File permissions changed: made executable (-rw-r--r-- → -rwxr-xr-x). Its contents are the same."));
	check("a file turned into a symlink says what it is now", (await opened("turned.txt"))[1], "The kind of file changed: now a symlink, was a file (-rw-r--r-- → lrwxr-xr-x). Its contents are the same.");
	check("an edited one's diff says it in its title", await opened("edited.sh"), "edited.sh (#7, made executable)");
	check("one whose line endings change too says both", await opened("ends.sh"), ["ends.sh (line endings)", "Only line endings changed: LF → CRLF on 2 lines. It was also made executable (-rw-r--r-- → -rwxr-xr-x).", ["Show Diff", "Mark Viewed", "Comment on File"]]);
	await opened("edited.sh");
	check("its page closes as a diff opens", notes().length, 0);
	check("one with only an edit opens as before", await opened("plain.txt"), "plain.txt (#7)");

	// Marked viewed, stepped through and filtered
	await opened("on.sh");
	fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: new fake.vscode.TabInputWebview("mainThreadWebview-pullRequests.unchanged") };
	check("the page's file is the one in front", view.activeFile(), "on.sh");
	await view.setViewed(["on.sh"], true);
	check("Mark Viewed ticks it and the page says so", [view.detail.files[0].viewed, notes()[0].webview.html.includes("> · Viewed · <")], [true, true]);
	view.asList = true;
	await view.stepFile(1);
	check("Cmd+E goes on to the next file", notes()[0] ? notes()[0].file : fake.executed.at(-1)[3], "plain.txt (#7)");
	await view.stepFile(-1, { from: "plain.txt" });
	check("and Cmd+Q back to it", [notes()[0] && notes()[0].file, notes()[0] && notes()[0].title], ["on.sh", "on.sh (made executable)"]);
	view.hideRenamed = true;
	check("Hide Renamed Files keeps a moved file whose permissions change", view.shownFiles().map((f) => f.path).includes("new.sh"), true);
	view.hideRenamed = false;

	// All changes at once
	const before = fake.messages.length;
	await view.openAllChanges();
	const all = fake.executed.filter((e) => e[0] === "vscode.changes").at(-1)[2].map((r) => path.basename(r[0].fsPath));
	check("All Changes leaves them out, as it has nothing to show of them", all, ["edited.sh", "plain.txt", "ends.sh"]);
	check(
		"and says why, apart from the large ones",
		fake.messages.slice(before).map((m) => m.text),
		["Left out of All Changes, as only their permissions change: on.sh, off.sh, guide.md, logo.png, tool.bin, new.sh, late.sh and turned.txt.", "Left out of All Changes, as large, binary or generated: huge.txt."],
	);

	// The commits shown
	await view.compareCommits(headOid, headOid);
	check("a commit that only makes it executable opens to the same page", (await opened("late.sh"))[0], "late.sh (made executable)");
	check("a file that commit leaves as it was says so", (await opened("edited.sh"))[0], "edited.sh (no changes)");
	await view.compareCommits(first, first);
	check("a commit before it was made executable leaves it as it was", (await opened("on.sh"))[0], "on.sh (no changes)");
	check("and its whole change is still the page", (await opened("on.sh", { whole: true }))[0], "on.sh (made executable)");
	check("a commit that edits it and makes it executable says it in the title", await opened("edited.sh"), `edited.sh (${first.slice(0, 7)}, made executable)`);
	view.setRange(undefined);
	view.detail.files.forEach((f) => (f.viewed = false));
	view.detail.files.find((f) => f.path === "edited.sh").viewed = true;
	view.keepViewedAt({ "late.sh": { oid: first, at: "2026-01-01" }, "edited.sh": { oid: first, at: "2026-01-01" } });
	view.sinceLastViewed = true;
	check("one made executable since you viewed it opens to the page", (await opened("late.sh"))[0], "late.sh (made executable)");
	check("one made executable before you viewed it has no changes since", (await opened("edited.sh"))[0], "edited.sh (no changes)");
	view.sinceLastViewed = false;

	// This worktree's own edits
	fs.appendFileSync(at("on.sh"), "mine\n");
	check("one you've edited here opens its diff, for your edits", await opened("on.sh"), "on.sh (#7, made executable)");
	git("checkout", "--", "on.sh");

	// A merged pull request
	view.owner.viewing = { number: 7 };
	view.mergedBase = async () => ({ fork: baseOid, renames: new Map() });
	check("a merged pull request's page has neither link", await opened("on.sh"), ["on.sh (made executable)", "File permissions changed: made executable (-rw-r--r-- → -rwxr-xr-x). Its contents are the same.", []]);
	await settle();
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
