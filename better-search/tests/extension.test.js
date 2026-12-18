// Runs Better Search's commands against a stand-in for VS Code, on files in a
// temporary folder: the references list, its view and preview, Cmd+G, the
// declaration links, and Find and Replace in Files with a real ripgrep.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, textDocument, load, settle, until, checker } = require("../../test-support/fake-vscode");

const check = checker();

// The project: Bar is declared in Bar.java, imported and used twice on one
// line in Foo.java, and used in a test.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "better-search.")));
const root = path.join(tmp, "project");
const files = {
	"src/Bar.java": "package app;\nclass Bar {\n\tvoid go() {}\n}\n",
	"src/Foo.java":
		"package app;\n\nimport app.Bar;\n\nclass Foo {\n\tBar bar = new Bar();\n\tvoid run() {\n\t\tbar.go();\n\t}\n}\n",
	"test/BarTest.java": "class BarTest {\n\tBar bar;\n}\n",
};
const write = () => {
	for (const [name, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
		fs.writeFileSync(path.join(root, name), text);
	}
};
write();

// The kinds of thing on the clipboard, as a test sets them, so no test reads
// the real clipboard
const { textOnly } = require("../clipboard-kinds");
const clipboard = { types: ["public.utf8-plain-text"] };
// Every git diff the extension runs, counted through a child_process that
// otherwise passes each call on
const realChild = require("child_process");
const diffRuns = { count: 0 };
const countingChild = {
	...realChild,
	execFile: (file, args, ...rest) => {
		if (file === "git" && args.includes("diff")) diffRuns.count++;
		return realChild.execFile(file, args, ...rest);
	},
};
const stubs = () => ({ "./clipboard-kinds": { onlyText: async () => textOnly(clipboard.types), textOnly }, child_process: countingChild });

// Activates the extension with an editor open on `file` at `line`:`character`
function start({
	file = "src/Bar.java",
	line = 1,
	character = 7,
	selection,
	settings = {},
	appRoot,
	folder = root,
	folders = folder ? [folder] : [],
} = {}) {
	const fake = fakeVscode({
		folders,
		settings: { "workbench.editor.useModal": "some", ...settings },
		appRoot,
	});
	const context = fakeContext();
	clipboard.types = ["public.utf8-plain-text"];
	load(path.join(__dirname, ".."), fake.vscode, stubs()).activate(context);
	const { Uri, Position } = fake.vscode;
	const uri = Uri.file(path.join(root, file));
	const active = new Position(line, character);
	fake.vscode.window.activeTextEditor = {
		document: textDocument(uri, files[file], "java"),
		selection: selection || Object.assign(new fake.vscode.Range(active, active), { active }),
		viewColumn: 1,
	};
	return {
		fake,
		context,
		...fake.vscode,
		uri,
		at: (name, l, from, to) =>
			new fake.vscode.Location(Uri.file(path.join(root, name)), new fake.vscode.Range(l, from, l, to)),
	};
}

// Every reference to Bar, the declaration first
const barReferences = ({ at }) => [
	at("src/Bar.java", 1, 6, 9),
	at("src/Foo.java", 5, 15, 18),
	at("src/Foo.java", 2, 11, 14),
	at("test/BarTest.java", 1, 1, 4),
	at("src/Foo.java", 5, 1, 4),
];
const rows = (html) =>
	[...html.matchAll(/<tr class="([^"]*)"[^>]*><td class="file">([^<]*)<\/td><td class="num">(\d+)<\/td>/g)].map((m) => [
		m[1],
		m[2],
		Number(m[3]),
	]);
const previews = (panel) => panel.posted.filter((m) => m.type === "preview");

(async () => {
	{
		const { fake, context } = start();
		check("registers its commands", fake.registered(), [
			"betterSearch.split",
			"betterSearch.search",
			"betterSearch.replace",
			"betterSearch.definitionOrReferences",
			"betterSearch.splitAt",
			"betterSearch.find",
		]);
		check(
			"a document scheme for the references list, and one for a file's text before the branch changed it",
			fake.contentProviders.map((c) => c.scheme),
			["better-search", "better-search-old"],
		);
		check("and declaration links", fake.linkProviders.length, 1);
		check("everything is a subscription", context.subscriptions.length, 11);
	}

	// Find All References as a search results document
	{
		const t = start();
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => barReferences(t);
		await t.fake.run("betterSearch.find");
		const [shown] = t.fake.shown;
		check(
			"opens a document named after the word",
			[shown.uri.scheme, shown.uri.path, shown.options],
			["better-search", "/Bar references", { preview: false }],
		);
		const { document } = t.fake.decorations[0];
		check("coloured as search results", document.languageId, "search-result");
		const text = document.getText();
		check("lists each file's references with two lines around them, nearby ones in one block", text.split("\n"), [
			"# Query: Bar",
			"",
			"5 references - 3 files",
			"",
			"src/Bar.java:",
			"  1  package app;",
			"  2: class Bar {",
			"  3  \tvoid go() {}",
			"  4  }",
			"",
			"src/Foo.java:",
			"  1  package app;",
			"  2  ",
			"  3: import app.Bar;",
			"  4  ",
			"  5  class Foo {",
			"  6: \tBar bar = new Bar();",
			"  7  \tvoid run() {",
			"  8  \t\tbar.go();",
			"",
			"test/BarTest.java:",
			"  1  class BarTest {",
			"  2: \tBar bar;",
			"  3  }",
			"  4  ",
			"",
		]);
		check(
			"and highlights every reference in it",
			t.fake.decorations[0].ranges.map((r) => [r.start.line, r.start.character, r.end.character]),
			[
				[6, 11, 14],
				[13, 16, 19],
				[16, 6, 9],
				[16, 20, 23],
				[22, 6, 9],
			],
		);
	}
	{
		const t = start();
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => [];
		await t.fake.run("betterSearch.find");
		check(
			"with no references it says so",
			t.fake.messages.map((m) => m.text),
			["No references to Bar."],
		);
		t.fake.vscode.window.activeTextEditor = undefined;
		await t.fake.run("betterSearch.find");
		await t.fake.run("betterSearch.split");
		await settle();
		check("with no editor open nothing happens", [t.fake.messages.length, t.fake.panels.length], [1, 0]);
	}

	// The references view
	{
		const t = start();
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => barReferences(t);
		await t.fake.run("betterSearch.split");
		await settle();
		const [panel] = t.fake.panels;
		check(
			"opens a view titled after the word",
			[panel.viewType, panel.title],
			["betterSearch.split", "References: Bar"],
		);
		check(
			"in the overlay: the overlay setting is turned on, then put back",
			t.fake.settingUpdates.map((u) => u.value),
			["all", "some"],
		);
		check("asks for references at the cursor", t.fake.executed[0].slice(0, 2), [
			"vscode.executeReferenceProvider",
			t.uri,
		]);
		check(
			"lists references by file, without the declaration or the import, test files marked",
			rows(panel.webview.html),
			[
				["row first", "src/Foo.java", 6],
				["row", "src/Foo.java", 6],
				["row first test", "test/BarTest.java", 2],
			],
		);
		check(
			"says how many and how many imports are hidden",
			/<b>3 references to Bar<\/b><span class="hidden-count">1 import hidden<\/span>/.test(panel.webview.html),
			true,
		);
		check(
			"the reference is marked in its code",
			panel.webview.html.includes("<mark>Bar</mark> bar = new Bar();"),
			true,
		);
		check(
			"the first is previewed",
			previews(panel).map((m) => m.path),
			["src/Foo.java"],
		);
		check(
			"its line shaded among the lines around it",
			/<div class="pl hit"><span class="pn">6<\/span>/.test(previews(panel)[0].html),
			true,
		);

		await panel.receive({ type: "preview", index: 2 });
		await settle();
		check(
			"moving through the list previews each",
			previews(panel)
				.map((m) => m.path)
				.pop(),
			"test/BarTest.java",
		);
		await panel.receive({ type: "open", index: 1 });
		await settle();
		check(
			"Enter opens the reference in the editor and closes the view",
			[panel.disposed, t.fake.shown.length],
			[true, 1],
		);
		const [{ uri, options }] = t.fake.shown;
		check(
			"at the reference",
			[uri.fsPath, options.selection.start, options.preview],
			[path.join(root, "src/Foo.java"), { line: 5, character: 15 }, false],
		);
	}
	{
		const t = start();
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => barReferences(t);
		await t.fake.run("betterSearch.split");
		await settle();
		const [panel] = t.fake.panels;
		await panel.receive({ type: "close" });
		await settle();
		check(
			"Escape closes the view and goes back where you were",
			[panel.disposed, t.fake.shown.map((s) => s.uri.fsPath)],
			[true, [t.uri.fsPath]],
		);
		await t.fake.run("betterSearch.split");
		await settle();
		await t.fake.run("betterSearch.split");
		await settle();
		check(
			"a new view replaces the one open",
			t.fake.panels.map((p) => p.disposed),
			[true, true, false],
		);
	}
	for (const side of ["original", "modified"]) {
		const t = start();
		const { Uri, Range, TabInputTextDiff } = t;
		const original = Uri.parse("pr-base:/src/Bar.java");
		const diff = new TabInputTextDiff(original, t.uri);
		t.fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: diff, label: "Bar.java (#7)", isPreview: true, group: { viewColumn: 1 } };
		const origin = t.fake.vscode.window.activeTextEditor;
		origin.document = textDocument(diff[side], files["src/Bar.java"], "java");
		origin.visibleRanges = [new Range(1, 0, 3, 0)];
		const revealed = [];
		const sideEditor = { document: origin.document, viewColumn: 1, selection: undefined, revealRange: (range, type) => revealed.push([range.start.line, type]) };
		t.fake.vscode.window.visibleTextEditors = [sideEditor];
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => barReferences(t);
		await t.fake.run("betterSearch.split");
		await settle();
		await t.fake.panels[0].receive({ type: "close" });
		await settle();
		check(
			`Escape from the ${side} side of a diff goes back to the diff's tab, not the file on its own`,
			[t.fake.shown.length, t.fake.executed.filter((e) => e[0] === "vscode.diff").map((e) => [e[1].toString(), e[2].fsPath, e[3], e[4].preview])],
			[0, [[original.toString(), t.uri.fsPath, "Bar.java (#7)", true]]],
		);
		check(
			`with that side focused and its cursor and scroll as they were`,
			[t.fake.executed.filter((e) => typeof e === "string" && e.startsWith("workbench.action.compareEditor")), sideEditor.selection === origin.selection, revealed],
			[[side === "original" ? "workbench.action.compareEditor.focusSecondarySide" : "workbench.action.compareEditor.focusPrimarySide"], true, [[1, t.TextEditorRevealType.AtTop]]],
		);
	}
	{
		const t = start({ settings: { "betterSearch.includeDeclaration": true, "betterSearch.showImports": true } });
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => barReferences(t);
		await t.fake.run("betterSearch.split");
		await settle();
		const [panel] = t.fake.panels;
		check(
			"settings can list the declaration and the imports",
			rows(panel.webview.html).map((r) => `${r[1]}:${r[2]}`),
			["src/Bar.java:2", "src/Foo.java:3", "src/Foo.java:6", "src/Foo.java:6", "test/BarTest.java:2"],
		);
		check("and then no imports are hidden", panel.webview.html.includes("imports hidden"), false);
	}
	{
		const t = start();
		t.fake.commandResults["vscode.executeReferenceProvider"] = () =>
			barReferences(t)
				.slice(0, 3)
				.filter((l) => l.range.start.line !== 5);
		await t.fake.run("betterSearch.split");
		await settle();
		await settle();
		check(
			"when the only other reference is an import, it opens",
			t.fake.shown.map((s) => s.uri.fsPath.split("/").slice(-2).join("/")),
			["src/Foo.java"],
		);
	}
	{
		const t = start();
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => [barReferences(t)[0], barReferences(t)[3]];
		await t.fake.run("betterSearch.split");
		await settle();
		await settle();
		check("with one reference the view closes", t.fake.panels[0].disposed, true);
		check(
			"and that reference opens in the editor you started from, not the closing overlay",
			t.fake.shown.map((s) => [
				s.uri.fsPath.split("/").slice(-2).join("/"),
				s.options && s.options.selection && s.options.selection.start.line,
				s.options && s.options.viewColumn,
			]),
			[["test/BarTest.java", 1, 1]],
		);
	}
	// Cmd+click on a declaration with a single usage, as on an enum used once
	{
		const t = start();
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => [barReferences(t)[0], barReferences(t)[3]];
		await t.fake.run("betterSearch.splitAt", 1, 6);
		await settle();
		await settle();
		check("a click on a name used once opens no view", t.fake.panels.length, 0);
		check(
			"and goes straight to the usage, in the editor clicked",
			t.fake.shown.map((s) => [s.uri.fsPath.split("/").slice(-2).join("/"), s.options.selection.start.line, s.options.viewColumn]),
			[["test/BarTest.java", 1, 1]],
		);
	}
	{
		const t = start();
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => barReferences(t).slice(0, 1);
		await t.fake.run("betterSearch.splitAt", 1, 6);
		await settle();
		check(
			"a click on a name with no usages opens no view and says so",
			[t.fake.panels.length, t.fake.messages.map((m) => m.text), t.fake.shown.length],
			[0, ["No usages of Bar."], 0],
		);
	}
	{
		const t = start();
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => barReferences(t);
		await t.fake.run("betterSearch.splitAt", 1, 6);
		await settle();
		await settle();
		check(
			"a click on a name used several times lists them",
			[t.fake.panels.length, rows(t.fake.panels[0].webview.html).length > 1],
			[1, true],
		);
	}
	{
		const t = start();
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => barReferences(t).slice(0, 1);
		await t.fake.run("betterSearch.split");
		await settle();
		await settle();
		check("with only the declaration the view closes", t.fake.panels[0].disposed, true);
		check(
			"and says so",
			t.fake.messages.map((m) => m.text),
			["No usages of Bar."],
		);
		check(
			"going back where you were",
			t.fake.shown.map((s) => s.uri.fsPath),
			[t.uri.fsPath],
		);
	}
	{
		const t = start({ file: "src/Foo.java", line: 0, character: 0 });
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => barReferences(t);
		await t.fake.run("betterSearch.splitAt", 4, 7);
		check(
			"a declaration link asks for references at its own position",
			[t.fake.panels[0].title, t.fake.executed[0][2]],
			["References: Foo", { line: 4, character: 7 }],
		);
	}

	// Cmd+G
	{
		const t = start({ file: "src/Foo.java", line: 5, character: 2 });
		t.fake.commandResults["vscode.executeDefinitionProvider"] = () => [
			{ targetUri: t.at("src/Bar.java", 1, 6, 9).uri, targetSelectionRange: new t.Range(1, 6, 1, 9) },
		];
		await t.fake.run("betterSearch.definitionOrReferences");
		check(
			"on a usage goes to the definition",
			[t.fake.executed.pop(), t.fake.panels.length],
			["editor.action.revealDefinition", 0],
		);
	}
	{
		const t = start();
		t.fake.commandResults["vscode.executeDefinitionProvider"] = () => [t.at("src/Bar.java", 1, 6, 9)];
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => barReferences(t);
		await t.fake.run("betterSearch.definitionOrReferences");
		check(
			"on the definition shows its references",
			t.fake.panels.map((p) => p.title),
			["References: Bar"],
		);
	}
	{
		const t = start();
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => barReferences(t);
		await t.fake.run("betterSearch.definitionOrReferences");
		check("with no definition known shows references", t.fake.panels.length, 1);
	}

	// Declaration links
	{
		const t = start();
		const doc = textDocument(t.at("src/Foo.java", 0, 0, 0).uri, files["src/Foo.java"], "java");
		t.fake.commandResults["vscode.executeDocumentSymbolProvider"] = () => [
			{
				name: "Foo extends Object",
				location: { range: new t.Range(4, 0, 9, 1) },
				children: [{ name: "run", selectionRange: new t.Range(6, 6, 6, 9) }],
			},
			{ name: "<anonymous>", selectionRange: new t.Range(0, 0, 0, 1) },
		];
		const links = await t.fake.linkProviders[0].provideDocumentLinks(doc);
		check(
			"each declared name links to its references, children too",
			links.map((l) => [
				l.range.start.line,
				l.range.start.character,
				l.range.end.character,
				l.target.scheme,
				l.target.path,
				decodeURIComponent(l.target.query),
				l.tooltip,
			]),
			[
				[4, 6, 9, "command", "betterSearch.splitAt", "[4,6]", "Show references"],
				[6, 6, 9, "command", "betterSearch.splitAt", "[6,6]", "Show references"],
			],
		);
		check(
			"files like Markdown keep VS Code's own links",
			await t.fake.linkProviders[0].provideDocumentLinks({ ...doc, languageId: "markdown" }),
			[],
		);
	}

	// Cmd+Shift+F starts from the text selected wherever it opens from
	{
		const boxOf = (html) => (html.match(/<input id="query" placeholder="Search" value="([^"]*)">/) || [])[1];
		const editorOn = (t, uri, text, [line, from, to]) => {
			const { Position, Range } = t.fake.vscode;
			t.fake.vscode.window.activeTextEditor = {
				document: textDocument(uri, text),
				selection: Object.assign(new Range(line, from, line, to), { active: new Position(line, to) }),
				viewColumn: 1,
			};
		};
		const opened = async (t, ...args) => {
			await t.fake.run("betterSearch.search", ...args);
			const panel = t.fake.panels.pop();
			const { html } = panel.webview;
			panel.dispose();
			return html;
		};
		const yaml = "steps:\n  key: build-${{ hashFiles('buildSrc/**') }}\n  path: buildSrc/build\n";
		const cases = [
			["a text editor", "file", "/project/src/Foo.java", files["src/Foo.java"], [5, 1, 4], "Bar"],
			["a side-by-side diff's left side", "git", "/project/.github/workflows/int-tests.yml", yaml, [2, 8, 22], "buildSrc/build"],
			["a side-by-side diff's right side", "file", "/project/.github/workflows/int-tests.yml", yaml, [1, 17, 26], "hashFiles"],
			["a pull request's file", "pull-request-file", "/7/.github/workflows/int-tests.yml", yaml, [1, 7, 12], "build"],
		];
		for (const [where, scheme, file, text, at, want] of cases) {
			const t = start();
			editorOn(t, t.fake.vscode.Uri.from({ scheme, path: file }), text, at);
			check(`text selected in ${where} fills the search box`, boxOf(await opened(t)), want);
		}

		{
			const t = start();
			editorOn(t, t.fake.vscode.Uri.from({ scheme: "git", path: "/project/a.yml" }), yaml, [1, 2, 2]);
			t.fake.clipboardText = "what you copied";
			let copiedWith;
			t.fake.commandResults["editor.action.clipboardCopyAction"] = () => {
				copiedWith = t.fake.clipboardText;
				t.fake.clipboardText = "buildSrc/build";
			};
			const html = await opened(t, { copySelection: true });
			check(
				"text selected in an inline diff's removed line, which the editor's selection leaves out, is copied into the search box",
				[boxOf(html), copiedWith !== "what you copied", t.fake.clipboardText],
				["buildSrc/build", true, "what you copied"],
			);
		}
		{
			const t = start();
			editorOn(t, t.fake.vscode.Uri.from({ scheme: "git", path: "/project/a.yml" }), yaml, [2, 8, 8]);
			t.fake.clipboardText = "what you copied";
			t.fake.commandResults["editor.action.clipboardCopyAction"] = () => {};
			const html = await opened(t, { copySelection: true });
			check(
				"with nothing selected on a removed line, the box starts empty rather than with the word under the other side's cursor, and the clipboard is as it was",
				[boxOf(html), t.fake.clipboardText],
				["", "what you copied"],
			);
			const plain = start();
			editorOn(plain, plain.fake.vscode.Uri.from({ scheme: "git", path: "/project/a.yml" }), yaml, [2, 8, 8]);
			await opened(plain);
			check("from an editor's text, nothing is copied", plain.fake.executed.includes("editor.action.clipboardCopyAction"), false);
		}
		for (const [what, types] of [
			["a picture", ["public.png", "public.tiff"]],
			["files copied in Finder", ["public.file-url", "NSFilenamesPboardType", "public.utf8-plain-text", "public.tiff"]],
		]) {
			const t = start();
			editorOn(t, t.fake.vscode.Uri.from({ scheme: "git", path: "/project/a.yml" }), yaml, [2, 8, 8]);
			clipboard.types = types;
			t.fake.commandResults["editor.action.clipboardCopyAction"] = () => void (t.fake.clipboardText = "buildSrc/build");
			const html = await opened(t, { copySelection: true });
			check(
				`with ${what} on the clipboard, nothing is copied over it and the box starts empty`,
				[t.fake.executed.includes("editor.action.clipboardCopyAction"), boxOf(html)],
				[false, ""],
			);
		}
		check(
			"text copied from VS Code, a terminal or a web page counts as text",
			[
				["public.utf8-plain-text", "public.html", "Apple HTML pasteboard type", "org.chromium.web-custom-data"],
				["public.utf8-plain-text", "public.utf16-external-plain-text", "NSStringPboardType", "public.rtf"],
				["public.rtf", "com.apple.webarchive", "public.html", "public.utf8-plain-text"],
				[],
			].map(textOnly),
			[true, true, true, true],
		);
		{
			const { onlyText } = require("../clipboard-kinds");
			const answer = (err, out) => (cmd, args, options, done) => done(err, out);
			check(
				"on macOS the kinds come from osascript, and one that fails or answers nonsense counts as more than text",
				await Promise.all([
					onlyText({ platform: "darwin", run: answer(null, '["public.utf8-plain-text"]\n') }),
					onlyText({ platform: "darwin", run: answer(null, '["public.png"]') }),
					onlyText({ platform: "darwin", run: answer(new Error("no osascript")) }),
					onlyText({ platform: "darwin", run: answer(null, "not json") }),
					onlyText({ platform: "linux", run: answer(new Error("never run")) }),
				]),
				[true, false, false, false, true],
			);
		}
		{
			const t = start();
			t.fake.vscode.window.activeTextEditor = undefined;
			t.fake.commandResults["markdownDiff.selectedText"] = () => "rendered paragraph";
			check("text selected on Markdown Diff's rendered page fills the search box", boxOf(await opened(t)), "rendered paragraph");
			const lines = start();
			lines.fake.vscode.window.activeTextEditor = undefined;
			lines.fake.commandResults["markdownDiff.selectedText"] = () => "one line\nand another";
			check("but not when it runs over more than one line", boxOf(await opened(lines)), "");
		}
		{
			const t = start();
			await t.fake.run("betterSearch.search");
			const [panel] = t.fake.panels;
			editorOn(t, t.fake.vscode.Uri.file(path.join(root, "src/Foo.java")), files["src/Foo.java"], [7, 2, 5]);
			await t.fake.run("betterSearch.search");
			check(
				"with the search open, text selected since replaces what it searches for",
				panel.posted.slice(-2),
				[{ type: "setQuery", query: "bar" }, { type: "focusQuery" }],
			);
			check("which the page puts in its box and searches", /data\.type === "setQuery"\) \{\s*query\.value = data\.query;\s*return send\(\);/.test(panel.webview.html), true);
			panel.dispose();
		}
	}

	// Find and Replace in Files, with VS Code's ripgrep or your own
	const rg = [
		"/Applications/Visual Studio Code.app/Contents/Resources/app/node_modules/@vscode/ripgrep/bin/rg",
		"/opt/homebrew/bin/rg",
		"/usr/local/bin/rg",
		"/usr/bin/rg",
	].find((p) => fs.existsSync(p));
	const appRoot = path.join(tmp, "app");
	if (rg) {
		fs.mkdirSync(path.join(appRoot, "node_modules", "@vscode", "ripgrep", "bin"), { recursive: true });
		fs.symlinkSync(rg, path.join(appRoot, "node_modules", "@vscode", "ripgrep", "bin", "rg"));
	} else console.log("  --  no ripgrep found, Find in Files not tested");
	const results = (panel) => panel.posted.filter((m) => m.type === "results");
	const search = async (panel, options) => {
		const before = results(panel).length;
		await panel.receive({
			type: "search",
			query: "Bar",
			files: "",
			matchCase: true,
			wholeWord: true,
			regex: false,
			replace: null,
			...options,
		});
		await until(() => results(panel).length > before);
		await settle();
		return results(panel).pop();
	};
	// The search box's buttons, in VS Code's icon font when its install has it
	{
		const t = start({ appRoot });
		await t.fake.run("betterSearch.search");
		const [panel] = t.fake.panels;
		check(
			"without VS Code's icon font, the buttons are text",
			["⇄", "Aa", "ab", ".*"].every((text) => panel.webview.html.includes(`>${text}</button>`)),
			true,
		);
		panel.dispose();
	}
	{
		const withFont = path.join(tmp, "app-with-font");
		fs.mkdirSync(path.join(withFont, "out", "media"), { recursive: true });
		fs.writeFileSync(path.join(withFont, "out", "media", "codicon.ttf"), "");
		const t = start({ appRoot: withFont });
		await t.fake.run("betterSearch.search");
		const [panel] = t.fake.panels;
		const html = panel.webview.html;
		check("with it, the page loads the font", /font-family: "codicon"; src: url\("[^"]*\/out\/media\/codicon\.ttf"\)/.test(html), true);
		check(
			"and each button is its icon, named for screen readers",
			[...html.matchAll(/<button class="toggle[^"]*" id="(\w+)"[^>]*aria-label="[^"]+"><span class="codicon" aria-hidden="true">(.)<\/span><\/button>/gu)].map((m) => [m[1], m[2].codePointAt(0).toString(16)]),
			[
				["toggleReplace", "eb3d"],
				["matchCase", "eab1"],
				["wholeWord", "eb7e"],
				["regex", "eb38"],
			],
		);
		check(
			"the page may read the font's folder",
			panel.options.localResourceRoots.map((u) => u.fsPath).includes(path.join(withFont, "out", "media")),
			true,
		);
		panel.dispose();
		const copies = ["better-search", "better-terminal", "markdown-diff"].map((name) => fs.readFileSync(path.join(__dirname, "..", "..", name, "codicons.js"), "utf8"));
		check("the three extensions carry the same copy of the icon font's code", copies.every((c) => c === copies[0]), true);
	}
	if (rg) {
		// The pull request's review comments, from Markdown Diff, under the files
		{
			const t = start({ appRoot });
			const open = { root, path: "docs/notes.md", line: 9, side: "right", commit: "abc1234", outdated: true };
			t.fake.commandResults["markdownDiff.commentsFor"] = () => [
				{ ...open, resolved: true, comments: [{ author: "octo-reader", body: "Why a Bar here?\n\nIt reads oddly." }, { author: "octo-writer", body: "Renamed it." }] },
				{ root, path: "docs/notes.md", line: 3, side: "right", commit: "def5678", outdated: false, resolved: false, comments: [{ author: "barbara", body: "Looks fine." }] },
			];
			await t.fake.run("betterSearch.search");
			const [panel] = t.fake.panels;
			const comments = () => panel.posted.filter((m) => m.type === "comments");
			const found = await search(panel, { matchCase: false, wholeWord: false });
			await until(() => comments(panel).length);
			const section = comments(panel).pop();
			check(
				"review comments that match are listed after the files, by line, the author's name matching too",
				[...section.html.matchAll(/<td class="num">(\d+)<\/td><td class="code">(.*?)<\/td>/g)].map((m) => [m[1], m[2].replace(/<[^>]+>/g, "")]),
				[
					["3", "barbara: Looks fine."],
					["9", "octo-reader: Why a Bar here?OutdatedResolved"],
				],
			);
			check("the match is marked", section.html.includes("Why a <mark>Bar</mark> here?"), true);
			check("with the count", section.count, 2);
			check("asked of Markdown Diff for the folder", t.fake.executed.find((e) => e[0] === "markdownDiff.commentsFor"), ["markdownDiff.commentsFor", root]);
			await panel.receive({ type: "preview", index: found.count + 1 });
			await settle();
			check(
				"a comment row previews its whole thread",
				[previews(panel).pop().path, /Renamed it\./.test(previews(panel).pop().html)],
				["Review comment · docs/notes.md · Ln 9", true],
			);
			const before = comments(panel).length;
			const whole = await search(panel, { matchCase: false, wholeWord: true });
			await until(() => comments(panel).length > before);
			check("whole word leaves out a name it's only part of", comments(panel).pop().count, 1);
			await panel.receive({ type: "open", index: whole.count });
			await settle();
			check(
				"Enter on a comment closes the view and opens it where the Review Comments list would",
				[panel.disposed, t.fake.executed.filter((e) => e[0] === "markdownDiff.openComment")],
				[true, [["markdownDiff.openComment", open]]],
			);
		}
		{
			const other = path.join(tmp, "other");
			fs.mkdirSync(path.join(other, "lib"), { recursive: true });
			fs.writeFileSync(path.join(other, "lib", "Baz.java"), "class Baz extends Bar {}\n");
			const t = start({ appRoot, folders: [root, other] });
			t.fake.commandResults["markdownDiff.commentsFor"] = (folder) =>
				folder === other ? [{ root: other, path: "lib/Baz.java", line: 1, side: "right", commit: "abc1234", outdated: false, resolved: false, comments: [{ author: "dana", body: "Why extend Bar?" }] }] : [];
			await t.fake.run("betterSearch.search");
			const [panel] = t.fake.panels;
			const comments = () => panel.posted.filter((m) => m.type === "comments");
			const found = await search(panel);
			check(
				"with two folders open, both are searched in the workspace's order, each match labelled with its folder's name",
				[...found.html.matchAll(/<td class="file">(.*?)<\/td><td class="num">(\d+)/g)].map((m) => `${m[1].replace(/<span class="path-short">.*?<\/span>/, "").replace(/<[^>]+>/g, "")}:${m[2]}`),
				["project/src/Bar.java:2", "project/src/Foo.java:3", "project/src/Foo.java:6", "project/src/Foo.java:6", "project/test/BarTest.java:2", "other/lib/Baz.java:1"],
			);
			await until(() => comments(panel).length);
			check("and each folder's review comments, labelled the same way", /other\/lib\/Baz\.java/.test(comments(panel).pop().html), true);
			await panel.receive({ type: "open", index: 5 });
			await settle();
			check("a match opens the file in its own folder", t.fake.shown.map((s) => s.uri.fsPath), [path.join(other, "lib", "Baz.java")]);
		}
		// Lines the branch removed, since its merge base with the base branch
		{
			const repo = path.join(tmp, "branch");
			const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
			const sh = (...args) => require("child_process").execFileSync("git", args, { cwd: repo, encoding: "utf8", env }).trim();
			const put = (name, text) => {
				fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
				fs.writeFileSync(path.join(repo, name), text);
			};
			put("src/App.java", "class App {\n\tString version = Registry.version();\n\tint keep;\n}\n");
			put("src/AppSpec.java", "class AppSpec {\n-- Registry.version() in a spec\n}\n");
			put("docs/notes.md", "# Notes\n\nUse Registry here.\n\nEnd.\n");
			put("src/Gone.java", "class Gone { Registry h; }\n");
			sh("init", "-q", "-b", "main");
			sh("add", ".");
			sh("commit", "-qm", "base");
			const baseSha = sh("rev-parse", "HEAD");
			sh("update-ref", "refs/remotes/origin/main", "HEAD");
			sh("switch", "-qc", "feature");
			put("src/App.java", "class App {\n\tString version = Build.version();\n\tint keep;\n}\n");
			sh("rm", "-q", "src/Gone.java");
			sh("commit", "-qam", "drop Registry");
			put("src/AppSpec.java", "class AppSpec {\n}\n");
			put("docs/notes.md", "# Notes\n\nEnd.\n");
			const opened = async (settings = {}) => {
				const t = start({ appRoot, folders: [repo], ...settings });
				for (const name of ["src/App.java", "src/AppSpec.java", "docs/notes.md"]) t.fake.files.add(path.join(repo, name));
				await t.fake.run("betterSearch.search");
				return { t, panel: t.fake.panels[0] };
			};
			const removedOf = (panel) => panel.posted.filter((m) => m.type === "comments" && /removed/.test(m.html));
			const searchRemoved = async (panel, options) => {
				const before = removedOf(panel).length;
				const found = await search(panel, { query: "Registry", matchCase: false, wholeWord: false, ...options });
				await until(() => removedOf(panel).length > before);
				return { found, removed: removedOf(panel).pop() };
			};
			const diffOf = (t) => {
				const call = t.fake.executed.find((e) => e[0] === "vscode.diff") || [];
				const provider = t.fake.contentProviders.find((c) => c.scheme === "better-search-old").provider;
				return { args: call, focus: t.fake.executed.includes("workbench.action.compareEditor.focusSecondarySide"), text: () => provider.provideTextDocumentContent(call[1]) };
			};
			{
				const { t, panel } = await opened();
				const { found, removed } = await searchRemoved(panel);
				check("a search for text only the branch's removed lines hold finds nothing in the files", found.count, 0);
				check(
					"its removed lines are listed after the files, by file and old line number, committed and uncommitted alike",
					rows(removed.html).map(([cls, file, line]) => [cls, file.replace(/<[^>]+>/g, ""), line]),
					[
						["row extra removed first", "docs/notes.md", 3],
						["row extra removed first", "src/App.java", 2],
						["row extra removed first test", "src/AppSpec.java", 2],
						["row extra removed first", "src/Gone.java", 1],
					],
				);
				check("under a heading of their own, counted", [/In lines this branch removed/.test(removed.html), removed.count, removed.label], [true, 4, "removed lines"]);
				check("with the match marked", removed.html.includes("<mark>Registry</mark>"), true);
				const spec = await searchRemoved(panel, { files: "*.java, !*Spec.java" });
				check("the files box picks and leaves out removed lines as it does files", rows(spec.removed.html).map((r) => r[1].replace(/<[^>]+>/g, "")), ["src/App.java", "src/Gone.java"]);
				const exact = await searchRemoved(panel, { query: "registry.version", matchCase: false, regex: false });
				check("case and plain text are honoured", rows(exact.removed.html).map((r) => r[1].replace(/<[^>]+>/g, "")), ["src/App.java", "src/AppSpec.java"]);
				const word = await searchRemoved(panel, { query: "Registry\\.\\w+\\(", regex: true, matchCase: true });
				check("and so is a regular expression", word.removed.count, 2);
				await searchRemoved(panel);
				await panel.receive({ type: "preview", index: 1 });
				await until(() => previews(panel).length);
				const preview = previews(panel).pop();
				check(
					"a removed line previews the file as it was, the line marked",
					[preview.path, /class="pl hit"><span class="pn">2<\/span>.*Registry/.test(preview.html)],
					[`src/App.java · removed since ${baseSha.slice(0, 7)} · Ln 2`, true],
				);
				await panel.receive({ type: "open", index: 1 });
				await settle();
				const diff = diffOf(t);
				check("Enter closes the view", panel.disposed, true);
				check(
					"and opens the diff since the base, the old side in front",
					[diff.args[1].scheme, diff.args[2].fsPath, diff.args[3], diff.focus],
					["better-search-old", path.join(repo, "src/App.java"), `App.java (removed since ${baseSha.slice(0, 7)})`, true],
				);
				check("whose old side reads the file at the base", await diff.text(), "class App {\n\tString version = Registry.version();\n\tint keep;\n}\n");
			}
			{
				const { t, panel } = await opened();
				await searchRemoved(panel);
				await panel.receive({ type: "open", index: 3 });
				await settle();
				check("a removed line of a deleted file opens the file as it was", [t.fake.shown.map((s) => s.uri.scheme), t.fake.shown[0].options.selection.start.line], [["better-search-old"], 0]);
			}
			{
				const { t, panel } = await opened();
				t.fake.commandResults["markdownDiff.previewDiffPage"] = () => "<html>rendered diff</html>";
				await searchRemoved(panel);
				await panel.receive({ type: "preview", index: 0 });
				await until(() => previews(panel).length);
				const preview = previews(panel).pop();
				check(
					"a removed line of a Markdown file previews Markdown Diff's rendered diff, at the line on the old side",
					[preview.html, preview.markdown.line, preview.markdown.side, preview.markdown.match],
					["<html>rendered diff</html>", 2, "left", "Registry"],
				);
				check("which the frame scrolls to on that side", /side: wanted\.side \|\| "right"/.test(panel.webview.html), true);
				await panel.receive({ type: "open", index: 0 });
				await settle();
				const asked = t.fake.executed.find((e) => e[0] === "markdownDiff.openDiffAt");
				check(
					"and opens the rendered diff there",
					[asked && asked[1].scheme, asked && asked[2].fsPath, asked && asked[3], t.fake.executed.some((e) => e[0] === "vscode.diff")],
					["better-search-old", path.join(repo, "docs/notes.md"), 3, false],
				);
			}
			{
				sh("update-ref", "-d", "refs/remotes/origin/main");
				const { t, panel } = await opened();
				t.fake.commandResults["markdownDiff.pullRequestBase"] = () => ({ base: "nowhere", baseOid: baseSha });
				const { removed } = await searchRemoved(panel);
				check("the open pull request's base is diffed from when Markdown Diff knows it", removed.count, 4);
			}
			{
				const { panel } = await opened();
				const before = diffRuns.count;
				await searchRemoved(panel);
				await searchRemoved(panel, { query: "Registry.version" });
				check("a second search with nothing changed reuses the branch's diff instead of running git diff again", diffRuns.count - before, 1);
				put("src/App.java", "class App {\n\tString version = Build.version();\n}\n");
				const edited = await searchRemoved(panel, { query: "int keep" });
				check("a file changed on disk since diffs the branch again and lists the line it lost", [diffRuns.count - before, edited.removed.count], [2, 1]);
				sh("add", "src/App.java");
				sh("commit", "-qm", "drop keep");
				const committed = await searchRemoved(panel, { query: "int keep" });
				check("committing that change diffs again and the line stays listed", [diffRuns.count - before, committed.removed.count], [3, 1]);
				put("src/App.java", "class App {\n\tString version = Build.version();\n\tint keep;\n}\n");
				const restored = await searchRemoved(panel, { query: "Registry|int keep", regex: true });
				check("putting the line back drops it from the list", [diffRuns.count - before, restored.removed.count], [4, 4]);
			}
		}
		// A removed line of an HTML file opens Markdown Diff's rendered diff,
		// as an HTML file's diff opens everywhere else
		{
			const repo = path.join(tmp, "pages");
			const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
			const sh = (...args) => require("child_process").execFileSync("git", args, { cwd: repo, encoding: "utf8", env }).trim();
			fs.mkdirSync(repo);
			fs.writeFileSync(path.join(repo, "index.html"), "<html>\n<body>\n<p>Registry here</p>\n<p>End</p>\n</body>\n</html>\n");
			sh("init", "-q", "-b", "main");
			sh("add", ".");
			sh("commit", "-qm", "base");
			sh("update-ref", "refs/remotes/origin/main", "HEAD");
			sh("switch", "-qc", "feature");
			fs.writeFileSync(path.join(repo, "index.html"), "<html>\n<body>\n<p>End</p>\n</body>\n</html>\n");
			const openHtml = async (settings) => {
				const t = start({ appRoot, folders: [repo], settings });
				t.fake.files.add(path.join(repo, "index.html"));
				await t.fake.run("betterSearch.search");
				const [panel] = t.fake.panels;
				const before = panel.posted.length;
				await search(panel, { query: "Registry", matchCase: false, wholeWord: false });
				await until(() => panel.posted.slice(before).some((m) => m.type === "comments" && /removed/.test(m.html)));
				await panel.receive({ type: "open", index: 0 });
				await settle();
				const asked = t.fake.executed.find((e) => e[0] === "markdownDiff.openDiffAt");
				return [asked && asked[1].scheme, asked && asked[2].fsPath, asked && asked[3], t.fake.executed.some((e) => e[0] === "vscode.diff")];
			};
			check("a removed line of an HTML file opens the rendered diff at the line on the old side", await openHtml(), ["better-search-old", path.join(repo, "index.html"), 3, false]);
			check("and a text diff when markdownDiff.renderHtml is off", await openHtml({ "markdownDiff.renderHtml": false }), [undefined, undefined, undefined, true]);
		}
		// Past the cap: the first 2,000 by path, then 2,000 more at a time
		{
			const many = path.join(tmp, "many");
			fs.mkdirSync(many);
			// 30 files of 150 matches: 4,500 in all
			for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(many, `f${String(i).padStart(2, "0")}.txt`), "Bar\n".repeat(150));
			const t = start({ appRoot, folders: [many] });
			await t.fake.run("betterSearch.search");
			const [panel] = t.fake.panels;
			const pages = () => panel.posted.filter((m) => m.type === "more");
			const files = (html) => [...new Set(rows(html).map((r) => r[1]))];
			const found = await search(panel);
			check(
				"past 2,000 matches, the first 2,000 in path order, saying where the list stops",
				[found.count, found.more, files(found.html)[0], files(found.html).at(-1), /First 2,000 matches - cut from <code>f13\.txt<\/code> on<\/span><button class="action" id="showMore" title="[^"]+">Show 2,000 more<\/button>/.test(found.html)],
				[2000, true, "f00.txt", "f13.txt", true],
			);
			check("the same 2,000 every time", (await search(panel)).html, found.html);
			await panel.receive({ type: "more" });
			await panel.receive({ type: "more" });
			await until(() => pages().length);
			await settle();
			const second = pages()[0];
			check(
				"Show more lists the next 2,000 under them, numbered on, the cut file not headed twice, and pressing twice asks once",
				[pages().length, second.added, second.count, second.more, /data-i="(\d+)"/.exec(second.html)[1], rows(second.html)[0][0], files(second.html)[1], /cut from <code>f26\.txt<\/code> on/.test(second.note), /First 4,000 matches/.test(second.note)],
				[1, 2000, 4000, true, "2000", "row", "f14.txt", true, true],
			);
			await panel.receive({ type: "preview", index: 2500 });
			await until(() => previews(panel).length);
			check("a match it added is previewed", previews(panel).pop().path, "f16.txt");
			await panel.receive({ type: "more" });
			await until(() => pages().length > 1);
			check("the last page says there are no more", [pages()[1].added, pages()[1].count, pages()[1].more, pages()[1].note], [500, 4500, false, ""]);
			await search(panel);
			await panel.receive({ type: "more" });
			await search(panel, { query: "Nowhere" });
			await settle();
			check("a page asked for before another search is dropped", pages().length, 2);
			panel.dispose();
		}
		{
			const t = start({ appRoot, folder: null });
			await t.fake.run("betterSearch.search");
			check(
				"searching with no folder open says so",
				t.fake.messages.map((m) => m.text),
				["Open a folder to search in."],
			);
		}
		{
			const t = start({ appRoot });
			await t.fake.run("betterSearch.search");
			const [panel] = t.fake.panels;
			check(
				"opens a search view in the overlay",
				[panel.title, t.fake.executed],
				["Search", []],
			);
			check(
				"starting from the word under the cursor",
				panel.webview.html.includes('<input id="query" placeholder="Search" value="Bar">'),
				true,
			);
			check("with the replace box hidden", panel.webview.html.includes('class="replace-row hidden"'), true);
			check(
				"the files box's placeholder is short enough to fit, its examples in full on hover",
				panel.webview.html.includes(
					'<input id="files" placeholder="Files, e.g. *.groovy" title="Files to search, e.g. *.groovy, !*Spec.groovy - a ! leaves files out">',
				),
				true,
			);

			const found = await search(panel);
			check(
				"lists every match by file and line",
				rows(found.html).map((r) => `${r[1]}:${r[2]}`),
				["src/Bar.java:2", "src/Foo.java:3", "src/Foo.java:6", "src/Foo.java:6", "test/BarTest.java:2"],
			);
			check("with the count", [found.count, found.more], [5, false]);
			check("matches marked", found.html.includes("import app.<mark>Bar</mark>"), true);
			check("test files marked", rows(found.html)[4][0], "row first test");

			check("file patterns narrow it", (await search(panel, { files: "*Test.java" })).count, 1);
			check(
				"case and whole word toggles widen it",
				(await search(panel, { matchCase: false, wholeWord: false })).count,
				9,
			);
			check("an empty search lists nothing", await search(panel, { query: "" }), {
				type: "results",
				html: "",
				count: 0,
			});
			const failed = await search(panel, { query: "(", regex: true });
			check(
				"a bad regular expression shows ripgrep's error",
				[/regex parse error/.test(failed.error), /<tr class="empty error"><td colspan="3">[^<]*regex parse error/.test(failed.html)],
				[true, true],
			);
			const none = await search(panel, { query: "Nowhere" });
			check(
				"a search with no matches says so in the list",
				[none.count, none.html],
				[0, '<tr class="empty"><td colspan="3">No matches for "Nowhere"</td></tr>'],
			);
			check(
				"naming the file pattern when one is set",
				(await search(panel, { query: "Nowhere", files: "*.java" })).html,
				'<tr class="empty"><td colspan="3">No matches for "Nowhere" in files matching *.java</td></tr>',
			);

			await search(panel);
			await panel.receive({ type: "preview", index: 1 });
			await until(() => previews(panel).length);
			check(
				"a match is previewed",
				previews(panel).map((m) => m.path),
				["src/Foo.java"],
			);

			await t.fake.run("betterSearch.replace");
			check(
				"Replace with the search open reveals its replace box",
				[t.fake.panels.length, panel.posted.pop()],
				[1, { type: "showReplace" }],
			);

			const revealedBefore = panel.revealed;
			await t.fake.run("betterSearch.search");
			check(
				"Search with the search open keeps it and its results, and selects the search box",
				[t.fake.panels.length, panel.disposed, panel.revealed - revealedBefore, panel.posted.pop()],
				[1, false, 1, { type: "focusQuery" }],
			);
			check("the page selects the search box's text on that message", /data\.type === "focusQuery"\) \{\s*query\.focus\(\);\s*return query\.select\(\);/.test(panel.webview.html), true);

			await panel.receive({ type: "open", index: 4 });
			await settle();
			check(
				"Enter opens the match and closes the view",
				[panel.disposed, t.fake.shown.map((s) => [s.uri.fsPath, s.options.selection.start])],
				[true, [[path.join(root, "test/BarTest.java"), { line: 1, character: 1 }]]],
			);
			await t.fake.run("betterSearch.replace");
			check(
				"Replace with no search open opens one with the replace box",
				[t.fake.panels.length, t.fake.panels[1].webview.html.includes('class="replace-row"')],
				[2, true],
			);
		}
		{
			const t = start({ appRoot });
			await t.fake.run("betterSearch.replace");
			const [panel] = t.fake.panels;
			const found = await search(panel, { replace: "Baz" });
			check(
				"replacing shows each match struck out with its replacement",
				found.html.includes("class <mark><del>Bar</del></mark><ins>Baz</ins> {"),
				true,
			);
			await panel.receive({ type: "replaceOne", index: 0 });
			await until(() => t.fake.appliedEdits.length);
			const edits = (n) =>
				t.fake.appliedEdits[n].edits.map((e) => [
					path.relative(root, e.uri.fsPath),
					e.range.start.line,
					e.range.start.character,
					e.text,
					e.metadata,
				]);
			check("Replace replaces the selected match, through the editor", edits(0), [
				["src/Bar.java", 1, 6, "Baz", undefined],
			]);
			await until(() => results(panel).length > 1);

			const regex = await search(panel, { query: "B(a)r", regex: true, replace: "X$1" });
			await panel.receive({ type: "replaceAll" });
			await until(() => t.fake.appliedEdits.length > 1);
			check(
				"Replace All sends every match, with regex groups filled in, to the preview for review",
				[
					regex.count,
					edits(1)
						.map((e) => e.slice(3))
						.slice(0, 2),
				],
				[
					5,
					[
						["Xa", { needsConfirmation: true, label: 'Replace "Bar"' }],
						["Xa", { needsConfirmation: true, label: 'Replace "Bar"' }],
					],
				],
			);
			await until(() => results(panel).length > 3);

			// \B holds only with the letter before the match, which the
			// matched text alone doesn't have
			const inside = await search(panel, { query: "\\B(a)r\\b", regex: true, wholeWord: false, replace: "Q$1" });
			await panel.receive({ type: "replaceAll" });
			await until(() => t.fake.appliedEdits.length > 2);
			check(
				"a pattern that needs the text around its match still fills the replacement in, on the row and in the file",
				[inside.html.includes("<ins>Qa</ins>"), edits(2)[0].slice(3, 4)],
				[true, ["Qa"]],
			);
			await until(() => results(panel).length > 3);

			await search(panel, { replace: "Baz" });
			fs.writeFileSync(path.join(root, "src/Bar.java"), "package app;\nclass Qux {\n}\n");
			await panel.receive({ type: "replaceOne", index: 0 });
			await until(() => t.fake.messages.length);
			check(
				"a match changed since the search is skipped",
				[t.fake.messages.map((m) => m.text), t.fake.appliedEdits.length],
				[["1 match changed since the search and was skipped."], 3],
			);
			write();
		}
	}

	// The files read for a search are let go 5 seconds after the last read
	{
		const timers = [];
		const realSet = global.setTimeout;
		const realClear = global.clearTimeout;
		global.setTimeout = (fn, ms) => {
			const timer = { fn, ms, cleared: false, unref() {} };
			timers.push(timer);
			return timer;
		};
		global.clearTimeout = (timer) => timer && (timer.cleared = true);
		try {
			const t = start();
			const extension = load(path.join(__dirname, ".."), t.fake.vscode, stubs());
			const read = (name) => extension.readLines(t.Uri.file(path.join(root, name)));
			await read("src/Bar.java");
			await read("src/Foo.java");
			const live = () => timers.filter((x) => !x.cleared && x.ms === 5000);
			check("two reads leave one clearing timer, of 5 seconds", [extension.lineCache.size, live().length], [2, 1]);
			live()[0].fn();
			check("the timer empties the cache", extension.lineCache.size, 0);
		} catch (err) {
			check("readLines is exported and clears its cache", String(err), "");
		} finally {
			global.setTimeout = realSet;
			global.clearTimeout = realClear;
		}
	}

	// A Markdown file's match: previewed rendered, opened as the File Explorer
	// opens it
	{
		const guide = path.join(root, "docs", "guide.md");
		fs.mkdirSync(path.dirname(guide), { recursive: true });
		fs.writeFileSync(guide, "# Guide\n\nSome intro.\n\nUse the **widget** here.\n");
		const t = start();
		const asked = [];
		const PAGE = '<!DOCTYPE html><html style=""><head></head><body class="vscode-body inline single preview"><div id="inline">Use the <strong>widget</strong> here.</div></body></html>';
		t.fake.commandResults["markdownDiff.previewPage"] = (uri) => {
			asked.push(uri.fsPath);
			return PAGE;
		};
		const mdAt = (l, from, to) => new t.Location(t.Uri.file(guide), new t.Range(l, from, l, to));
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => [mdAt(4, 10, 16), mdAt(2, 5, 10), ...barReferences(t)];
		await t.fake.run("betterSearch.split");
		await settle();
		const [panel] = t.fake.panels;
		await until(() => previews(panel).length);
		const [first] = previews(panel);
		check(
			"a Markdown file's match previews Markdown Diff's own rendered page of the file",
			[first.path, first.html, asked],
			["docs/guide.md", PAGE, [guide]],
		);
		check(
			"with the page named, the match's line, counted from 0, and the text it matched",
			[typeof (first.markdown && first.markdown.page), first.markdown && first.markdown.line, first.markdown && first.markdown.match],
			["number", 2, "intro"],
		);
		check(
			"shown in a frame of the view's own, not drawn into the view",
			[/<iframe id="previewPage"/.test(panel.webview.html), /attachShadow/.test(panel.webview.html), /frame\.srcdoc = framed\(html\)/.test(panel.webview.html)],
			[true, false, true],
		);
		await panel.receive({ type: "preview", index: 1 });
		await settle();
		const second = previews(panel).pop();
		check(
			"another match in the same file makes the page once and doesn't send it again",
			[second.markdown.line, second.markdown.page === first.markdown.page, "html" in second, asked.length],
			[4, true, false, 1],
		);
		await panel.receive({ type: "preview", index: 2 });
		await settle();
		check("a code file's preview stays its lines", [previews(panel).pop().markdown, /class="pl hit"/.test(previews(panel).pop().html)], [undefined, true]);
		await panel.receive({ type: "preview", index: 0 });
		await settle();
		const back = previews(panel).pop();
		check(
			"back on the Markdown file, the view keeps the page it holds",
			[back.markdown && back.markdown.line, "html" in back, asked.length],
			[2, false, 1],
		);
		await panel.receive({ type: "open", index: 1 });
		await settle();
		check(
			"Enter on a Markdown match asks Markdown Diff to open it as the File Explorer would, at the match's line",
			[panel.disposed, t.fake.executed.filter((e) => e[0] === "markdownDiff.openAt").map((e) => [e[1].fsPath, e[2], e[3]]), t.fake.shown.length],
			[true, [[guide, 5, t.ViewColumn.Active]], 0],
		);
	}
	{
		const guide = path.join(root, "docs", "guide.md");
		const t = start();
		t.fake.commandResults["markdownDiff.previewPage"] = () => Promise.reject(new Error("command 'markdownDiff.previewPage' not found"));
		t.fake.commandResults["markdownDiff.openAt"] = () => Promise.reject(new Error("command 'markdownDiff.openAt' not found"));
		t.fake.commandResults["vscode.executeReferenceProvider"] = () => [new t.Location(t.Uri.file(guide), new t.Range(4, 10, 4, 16)), ...barReferences(t)];
		await t.fake.run("betterSearch.split");
		await settle();
		const [panel] = t.fake.panels;
		await until(() => previews(panel).length);
		check("without Markdown Diff, a Markdown file previews as its lines", [previews(panel)[0].markdown, /class="pl hit"/.test(previews(panel)[0].html)], [undefined, true]);
		await panel.receive({ type: "open", index: 0 });
		await settle();
		check(
			"and without Markdown Diff, Enter opens it as text at the match",
			t.fake.shown.map((s) => [s.uri.fsPath, s.options.selection.start]),
			[[guide, { line: 4, character: 10 }]],
		);
	}

	fs.rmSync(tmp, { recursive: true, force: true });
	check.done();
})();
