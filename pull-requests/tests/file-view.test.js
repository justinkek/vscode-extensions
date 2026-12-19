// Checks a pull request's file shown as the worktree's own in place of its
// diff: what's drawn on it, its line kept both ways, the file after it opened
// the same way, and where it isn't offered
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");
const { userFile } = require("../../test-support/user-config");

const check = checker();
const jobs = require("../../shared/background-jobs");
const fake = fakeVscode({ folders: ["/shop"] });
const { vscode } = fake;
fake.files = { has: () => true };
vscode.RelativePattern = class {};
vscode.CodeLens = class {
	constructor(range, command) {
		Object.assign(this, { range, command });
	}
};
vscode.workspace.createFileSystemWatcher = () => ({ onDidChange: () => ({ dispose() {} }), onDidCreate: () => ({ dispose() {} }), dispose() {} });
vscode.window.registerWebviewViewProvider = () => ({ dispose() {} });

// Each document's text by its scheme and path; the base has two lines the
// worktree lacks, which adds one
const BASE = "a\ngone\ngone too\nb\nc\n";
const NOW = "a\nb\nnew\nc\n";
const document = (uri) => {
	const text = uri.scheme === "file" ? NOW : BASE;
	const lines = text.split("\n");
	return { uri, getText: () => text, lineCount: lines.length, lineAt: (n) => ({ text: lines[n], range: { end: new vscode.Position(n, lines[n].length) } }) };
};
vscode.workspace.onDidChangeConfiguration = () => ({ dispose() {} });
vscode.workspace.openTextDocument = async (uri) => document(uri);

// One group whose preview tab each file or diff opened replaces
const group = { viewColumn: 1, tabs: [], activeTab: undefined };
Object.assign(vscode.window.tabGroups, { activeTabGroup: group, all: [group] });
const drawn = new Map();
const editorOf = (uri, viewColumn) => ({
	document: document(uri),
	viewColumn,
	selection: new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0)),
	visibleRanges: [new vscode.Range(0, 0, 4, 0)],
	revealRange() {},
	setDecorations(type, ranges) {
		drawn.set(`${uri.path} ${type.options.gutterIconPath ? "removed" : "added"}`, ranges.map((r) => r.start.line));
	},
});
vscode.window.createTextEditorDecorationType = (options) => ({ options, dispose() {} });
const front = (input, label, editors) => {
	const tab = { input, label };
	const closed = group.tabs;
	Object.assign(group, { tabs: [tab], activeTab: tab });
	vscode.window.visibleTextEditors = editors;
	vscode.window.activeTextEditor = editors.at(-1);
	fake.fireTabsChanged({ opened: [tab], closed });
};
vscode.window.showTextDocument = async (doc, options) => {
	fake.shown.push({ uri: doc.uri, options });
	const editor = editorOf(doc.uri, 1);
	front(new vscode.TabInputText(doc.uri), path.basename(doc.uri.path), [editor]);
	return editor;
};
const execute = vscode.commands.executeCommand;
vscode.commands.executeCommand = async (command, ...args) => {
	const result = await execute(command, ...args);
	if (command === "vscode.diff") {
		const [left, right, title] = args;
		front(new vscode.TabInputTextDiff(left, right), title, [editorOf(left, undefined), editorOf(right, undefined)]);
	}
	return result;
};

const file = (p, changeType = "MODIFIED") => ({ path: p, additions: 1, deletions: 2, changeType, viewerViewedState: "UNVIEWED" });
const FILES = ["src/a.js", "src/b.js"].map((p) => file(p)).concat(file("z.md"), file("z.svg"));
const marked = [];
const child_process = {
	execFile(command, args, options, done) {
		const reply = (out) => setImmediate(() => done(null, out, ""));
		const all = args.join(" ");
		if (all.includes("get-url")) return reply("git@github.com:Owner/Shop.git\n");
		if (all.includes("--abbrev-ref")) return reply("branch-7\n");
		if (all.includes("--absolute-git-dir")) return reply("/shop/.git\n");
		if (all.includes("merge-base")) return reply("f".repeat(40));
		if (all.includes("--name-status")) return reply("R090\tsrc/was.js\tsrc/b.js\n");
		if (command !== "gh") return reply("");
		if (args[1] === "user") return reply("me\n");
		if (all.includes("markFileAsViewed")) return marked.push(all), reply('{"data":{}}');
		if (all.includes("PullRequestDetail"))
			return reply(
				JSON.stringify({
					data: { repository: { pullRequest: { id: "PR", number: 7, baseRefName: "main", baseRefOid: "b".repeat(40), headRefOid: "h".repeat(40), files: { totalCount: 4, nodes: FILES, pageInfo: {} }, commits: { nodes: [] }, reviewThreads: { nodes: [] } } } },
				}),
			);
		const listed = { number: 7, title: "Change", url: "https://github.com/owner/shop/pull/7", headRefName: "branch-7", author: { login: "me" }, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", reviewRequests: { nodes: [] }, commits: { nodes: [] }, files: { totalCount: 4, nodes: [], pageInfo: {} } };
		return reply(JSON.stringify({ data: { repository: { pullRequests: { nodes: [listed] } } } }));
	},
};
const storage = fs.mkdtempSync(path.join(os.tmpdir(), "file-view."));
const context = fakeContext({ globalStorage: storage });
context.extensionUri = vscode.Uri.file("/ext");
const extension = load(path.join(__dirname, ".."), vscode, { child_process, "../shared/background-jobs": { ...jobs, jobsOf: () => new jobs.Jobs("") } });
const key = (name) => (fake.executed.filter((e) => e[0] === "setContext" && e[1] === name).at(-1) || [])[2];
const inFront = () => {
	const { input } = group.activeTab;
	return input.original ? `diff ${input.modified.path}` : input.uri ? `file ${input.uri.path}` : "page";
};
const wait = () => new Promise((r) => setTimeout(r, 250)).then(() => settle());

(async () => {
	const { changesOf } = require("../file-view");
	check("removed lines are above the line that follows them, and added ones where they are", changesOf(BASE, NOW), { added: [2], removed: [{ line: 1, below: false, start: 1, count: 2 }] });
	check("lines changed are removed above the first that replaces them", changesOf("a\nold\nolder\nb", "a\nnew\nnewer\nnewest\nb"), { added: [1, 2, 3], removed: [{ line: 1, below: false, start: 1, count: 2 }] });
	check("lines removed at the end are said below the last line", changesOf("a\nb\nc", "a"), { added: [], removed: [{ line: 0, below: true, start: 1, count: 2 }] });
	check("a line only indented differently is a change unless whitespace is ignored", [changesOf("a\nb", "a\n\tb").added, changesOf("a\nb", "a\n\tb", true).added, changesOf("a\nb", "a\n\tb", true).removed], [[1], [], []]);
	check("Windows line endings aren't a change", changesOf("a\r\nb\r\n", "a\nb\n"), { added: [], removed: [] });

	await extension.activate(context);
	fake.treeViews["pullRequests.files"].fireVisible(true);
	await wait();
	await fake.run("pullRequests.openFile", "src/a.js");
	await wait();
	check("a file opens as its diff, which can show as the file", [inFront(), key("pullRequests.canShowFile"), key("pullRequests.inFileView")], ["diff /shop/src/a.js", true, false]);
	const left = group.activeTab.input.original;
	const right = vscode.window.visibleTextEditors[1];
	right.selection = new vscode.Selection(new vscode.Position(3, 1), new vscode.Position(3, 1));
	await fake.run("pullRequests.showInFile");
	await wait();
	check(
		"Show Changes in File shows the worktree's file at the same line, still counted as the pull request's",
		[inFront(), vscode.window.activeTextEditor.selection.active.line, key("pullRequests.inFileView"), key("pullRequests.canShowFile"), key("pullRequests.inPullRequestDiff")],
		["file /shop/src/a.js", 3, true, false, true],
	);
	check("with the added line green and a mark where lines were removed", [drawn.get("/shop/src/a.js added"), drawn.get("/shop/src/a.js removed")], [[2], [1]]);
	const { provider } = fake.codeLensProviders.at(-1);
	const lenses = await provider.provideCodeLenses(document(vscode.Uri.file("/shop/src/a.js")));
	check("a row above says how many", lenses.map((l) => [l.range.start.line, l.command.title]), [[1, "$(diff-removed) 2 lines removed"]]);
	await fake.run(lenses[0].command.command, ...lenses[0].command.arguments);
	const peeked = fake.executed.at(-1);
	check("and a click shows them, as the base has them", [peeked[0], peeked[3][0].uri.toString(), peeked[3][0].range.start.line, peeked[3][0].range.end.line], ["editor.action.peekLocations", left.toString(), 1, 2]);
	check("a file nobody showed this way has no rows", await provider.provideCodeLenses(document(vscode.Uri.file("/shop/src/b.js"))), []);

	await fake.run("pullRequests.nextFile");
	await wait();
	check("the next file opens the same way, at its first change, against its name at the base", [inFront(), vscode.window.activeTextEditor.selection.active.line, drawn.get("/shop/src/b.js added")], ["file /shop/src/b.js", 1, [2]]);
	await fake.run("pullRequests.showAsDiff");
	await wait();
	check("Show Changes as Diff goes back to the diff", [inFront(), group.activeTab.input.original.path, key("pullRequests.inFileView")], ["diff /shop/src/b.js", "/src/was.js", false]);
	await fake.run("pullRequests.previousFile");
	await wait();
	check("and the files after it open as diffs again", inFront(), "diff /shop/src/a.js");

	await fake.run("pullRequests.showInFile");
	await wait();
	await fake.run("pullRequests.markViewedAndNext");
	await wait();
	check("marking viewed marks the file shown and opens the next the same way", [marked.length > 0, inFront()], [true, "file /shop/src/b.js"]);
	vscode.window.activeTextEditor.selection = new vscode.Selection(new vscode.Position(2, 0), new vscode.Position(2, 0));
	await fake.run("pullRequests.showAsDiff");
	await wait();
	check("going back keeps the line", vscode.window.visibleTextEditors[1].selection.active.line, 2);

	const ownLeft = vscode.window.visibleTextEditors[0];
	ownLeft.selection = new vscode.Selection(new vscode.Position(3, 0), new vscode.Position(3, 0));
	vscode.window.activeTextEditor = ownLeft;
	await fake.run("pullRequests.showInFile");
	check("a line of the old side is the one the file has it at", vscode.window.activeTextEditor.selection.active.line, 1);

	// A fold key pressed in the diff: the file at the cursor's line, folded
	await fake.run("pullRequests.showAsDiff");
	await wait();
	vscode.window.visibleTextEditors[1].selection = new vscode.Selection(new vscode.Position(3, 0), new vscode.Position(3, 0));
	vscode.window.activeTextEditor = vscode.window.visibleTextEditors[1];
	const before = fake.executed.length;
	await fake.run("pullRequests.inFile.editor.foldRecursively");
	await wait();
	check(
		"a fold command in a pull request's diff shows the file at the cursor's line, then folds there",
		[inFront(), vscode.window.activeTextEditor.selection.active.line, fake.executed.slice(before).map((e) => (Array.isArray(e) ? e[0] : e)).filter((c) => /fold/i.test(c))],
		["file /shop/src/b.js", 3, ["editor.foldRecursively"]],
	);

	// The cursor's line on the second row of the diff's screen, as the user
	// left it, which the file's editor first shows on its fourth
	await fake.run("pullRequests.showAsDiff");
	await wait();
	const scrolled = vscode.window.visibleTextEditors[1];
	scrolled.selection = new vscode.Selection(new vscode.Position(3, 0), new vscode.Position(3, 0));
	scrolled.visibleRanges = [new vscode.Range(2, 0, 10, 0)];
	vscode.window.activeTextEditor = scrolled;
	const sinceDiff = fake.executed.length;
	await fake.run("pullRequests.showInFile");
	await wait();
	check(
		"Show Changes in File keeps the cursor on the row of the screen it was on in the diff",
		fake.executed.slice(sinceDiff).filter((e) => Array.isArray(e) && e[0] === "editorScroll"),
		[["editorScroll", { to: "down", by: "wrappedLine", value: 2 }]],
	);

	// A fold key in the diff: the file shown, then folded, and the screen
	// the fold moved put back, the cursor's line three rows down as before
	await fake.run("pullRequests.showAsDiff");
	await wait();
	const folding = vscode.window.visibleTextEditors[1];
	folding.selection = new vscode.Selection(new vscode.Position(3, 0), new vscode.Position(3, 0));
	vscode.window.activeTextEditor = folding;
	fake.commandResults["editor.fold"] = () => (vscode.window.activeTextEditor.visibleRanges = [new vscode.Range(3, 0, 10, 0)]);
	const sinceFold = fake.executed.length;
	await fake.run("pullRequests.inFile.editor.fold");
	await wait();
	delete fake.commandResults["editor.fold"];
	check(
		"a fold key in the diff leaves the cursor on the row of the screen it was on",
		fake.executed.slice(sinceFold).filter((e) => Array.isArray(e) && e[0] === "editorScroll"),
		[["editorScroll", { to: "up", by: "wrappedLine", value: 3 }]],
	);
	if (userFile("keybindings.json")) {
		const { FOLDS, WHEN } = require("../fold-in-file");
		const pkg = require("../package.json").contributes;
		const commands = new Set(fake.registered());
		const strip = (text) => text.replace(/\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1");
		const user = JSON.parse(strip(fs.readFileSync(userFile("keybindings.json"), "utf8")));
		const removed = new Set(user.filter((k) => k.command.startsWith("-")).map((k) => `${k.key} ${k.command.slice(1)}`));
		const bound = [...pkg.keybindings, ...user].filter((k) => k.command.startsWith("pullRequests.inFile."));
		const foldKeys = user.filter((k) => /^(editor\.(un)?fold|editor\.toggleFold|foldLevels\.)/.test(k.command));
		check(
			"every fold command has its own in the diff, in the Command Palette only there, and its key only where VS Code's own folding is off",
			[
				FOLDS.every((f) => pkg.commands.some((c) => c.command === f.own) && pkg.menus.commandPalette.some((m) => m.command === f.own && m.when === "isInDiffEditor && pullRequests.canShowFile")),
				bound.every((k) => k.when === `editorTextFocus && ${WHEN}`),
				FOLDS.every((f) => commands.has(f.own)),
			],
			[true, true, true],
		);
		// Fold Levels' foldLevels.<name> runs VS Code's editor.<name>, so in the
		// diff the same key runs that command's own
		const { KEEPING_ROW } = require("../../fold-levels/extension.js");
		const runs = (command) => {
			const name = command.replace(/^foldLevels\./, "");
			return command.startsWith("foldLevels.") && KEEPING_ROW.includes(name) ? [command, `editor.${name}`] : [command];
		};
		check(
			"a key the user took from a fold command stays unbound in the diff, and the user's own fold keys work there too",
			[
				bound.filter((k) => removed.has(`${k.key} ${FOLDS.find((f) => f.own === k.command).command}`)),
				foldKeys.filter((k) => !bound.some((b) => b.key === k.key && runs(k.command).some((c) => b.command === `pullRequests.inFile.${c}`))).map((k) => k.key),
			],
			[[], []],
		);
	}

	const b = vscode.Uri.file("/shop/src/b.js");
	front(new vscode.TabInputText(vscode.Uri.file("/shop/other.js")), "other.js", []);
	drawn.clear();
	front(new vscode.TabInputText(b), "b.js", [editorOf(b, 1)]);
	await wait();
	check("the file opened on its own after its tab closed isn't drawn on", [[...drawn.keys()], key("pullRequests.inFileView")], [[], false]);

	const diff = (original, modified) => new vscode.TabInputTextDiff(original, modified);
	const offered = async (original, modified) => {
		front(diff(original, modified), "x", []);
		await wait();
		return key("pullRequests.canShowFile");
	};
	const side = (file) => vscode.Uri.from({ scheme: left.scheme, path: `/${file}`, query: JSON.stringify({ dir: "/shop", ref: "f".repeat(40), file }) });
	check(
		"it isn't offered for a diff whose new side is from git, a Markdown file, an image, or a diff that isn't the pull request's",
		[await offered(side("src/a.js"), side("src/a.js")), await offered(side("z.md"), vscode.Uri.file("/shop/z.md")), await offered(side("z.svg"), vscode.Uri.file("/shop/z.svg")), await offered(vscode.Uri.file("/shop/x"), b), await offered(side("src/a.js"), vscode.Uri.file("/shop/src/a.js"))],
		[false, false, false, false, true],
	);
	fs.rmSync(storage, { recursive: true, force: true });
	check.done();
})().catch((err) => {
	console.error(err);
	process.exit(1);
});
