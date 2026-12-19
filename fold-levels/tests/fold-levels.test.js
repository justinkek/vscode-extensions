// Runs Fold Levels' commands against a stand-in for VS Code and checks which
// folding commands they run.
const fs = require("fs");
const path = require("path");
const { fakeVscode, fakeContext, load, checker } = require("../../test-support/fake-vscode");
const { userFile } = require("../../test-support/user-config");

const check = checker();

(async () => {
	const fake = fakeVscode();
	load(path.join(__dirname, ".."), fake.vscode).activate(fakeContext());
	const open = (file) => (fake.vscode.window.activeTextEditor = { document: { uri: fake.vscode.Uri.file(file) } });
	const run = async (id) => {
		fake.executed.length = 0;
		await fake.run(id);
		return [...fake.executed];
	};

	open("/a.js");
	check("fold all folds everything", await run("foldLevels.foldAll"), ["editor.foldAll"]);
	check("the first unfold opens the top level", await run("foldLevels.unfoldLevel"), ["editor.unfoldAll", "editor.foldLevel2"]);
	check("the next unfold opens one level deeper", await run("foldLevels.unfoldLevel"), ["editor.unfoldAll", "editor.foldLevel3"]);

	open("/b.js");
	check("another file counts its own levels", await run("foldLevels.unfoldLevel"), ["editor.unfoldAll", "editor.foldLevel2"]);

	open("/a.js");
	for (let i = 0; i < 4; i++) await run("foldLevels.unfoldLevel");
	check("past level 7 everything is open", await run("foldLevels.unfoldLevel"), ["editor.unfoldAll"]);
	await run("foldLevels.foldAll");
	check("fold all starts the count again", await run("foldLevels.unfoldLevel"), ["editor.unfoldAll", "editor.foldLevel2"]);

	// An editor 40 rows high showing lines from `top`. Unfolding moves the
	// screen as VS Code does, to `moveTo`; a scroll moves it by its rows
	const ROWS = 40;
	const screen = (cursor, top, moveTo) => {
		const { Range, Selection, Position } = fake.vscode;
		const editor = {
			document: { uri: fake.vscode.Uri.file("/c.js") },
			selection: new Selection(new Position(cursor, 0), new Position(cursor, 0)),
			top,
			get visibleRanges() {
				return [new Range(this.top, 0, this.top + ROWS - 1, 0)];
			},
			revealRange(range, how) {
				this.top = how === fake.vscode.TextEditorRevealType.AtTop ? range.start.line : Math.max(0, range.start.line - ROWS / 2);
			},
		};
		fake.vscode.window.activeTextEditor = editor;
		fake.commandResults["editor.unfoldAll"] = () => (editor.top = moveTo);
		fake.commandResults.editorScroll = ({ to, value }) => (editor.top += to === "down" ? value : -value);
		return editor;
	};
	const row = (editor) => editor.selection.active.line - editor.top;
	await run("foldLevels.foldAll");
	let editor = screen(30, 10, 25);
	await run("foldLevels.unfoldLevel");
	check("unfolding keeps the cursor on the row of the screen it was on", [editor.selection.active.line, row(editor)], [30, 20]);
	editor = screen(10, 50, 5);
	await run("foldLevels.unfoldLevel");
	check("with the cursor off the screen, the line that was at the top stays at the top", editor.top, 50);

	// VS Code's Fold Level 1 moving the screen, as it does, and Fold moving
	// the cursor up to its region's first line, two lines above
	editor = screen(30, 10, 10);
	fake.commandResults["editor.foldLevel1"] = () => (editor.top = 22);
	await run("foldLevels.foldLevel1");
	check("VS Code's fold and unfold keys, run through Fold Levels, keep the cursor on its row", [editor.selection.active.line, row(editor)], [30, 20]);
	editor = screen(30, 10, 10);
	fake.commandResults["editor.fold"] = () => {
		const { Selection, Position } = fake.vscode;
		editor.selection = new Selection(new Position(28, 0), new Position(28, 0));
		editor.top = 25;
	};
	await run("foldLevels.fold");
	check("a fold that moves the cursor to its region's first line keeps that line on its row", [editor.selection.active.line, row(editor)], [28, 18]);
	for (const id of ["editor.unfoldAll", "editorScroll", "editor.foldLevel1", "editor.fold"]) delete fake.commandResults[id];

	if (userFile("tests", "bindings.js")) {
		const { KEEPING_ROW } = require("../extension.js");
		const pkg = require("../package.json").contributes;
		const ours = require(userFile("tests", "bindings.js")).macBindings().filter((k) => k.command.startsWith("foldLevels."));
		const wrapped = ours.filter((k) => !["foldLevels.foldAll", "foldLevels.unfoldLevel"].includes(k.command));
		check(
			"each fold key the user has runs through Fold Levels, which declares the command, out of the Command Palette",
			[
				wrapped.map((k) => k.command.slice("foldLevels.".length)).sort(),
				wrapped.every((k) => k.when === "editorTextFocus && foldingEnabled"),
				KEEPING_ROW.every((n) => pkg.commands.some((c) => c.command === `foldLevels.${n}`) && pkg.menus.commandPalette.some((m) => m.command === `foldLevels.${n}` && m.when === "false")),
				KEEPING_ROW.every((n) => fake.registered().includes(`foldLevels.${n}`)),
			],
			[[...KEEPING_ROW].sort(), true, true, true],
		);
	}

	check.done();
})();
