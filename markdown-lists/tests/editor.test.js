const fs = require("fs");
const path = require("path");
const { fakeVscode, fakeContext, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const EXTENSIONS = path.join(__dirname, "..", "..");
const KEYS = [
	[
		"markdownLists.onEnter",
		"enter",
		"editorTextFocus && !editorReadonly && editorLangId == markdown && !suggestWidgetVisible && !inlineSuggestionVisible && !editorHasMultipleSelections && !inSnippetMode && vim.mode != 'Normal' && vim.mode != 'Visual' && vim.mode != 'VisualBlock' && vim.mode != 'VisualLine' && vim.mode != 'SearchInProgressMode' && vim.mode != 'CommandlineInProgress' && vim.mode != 'Replace' && vim.mode != 'EasyMotionMode' && vim.mode != 'EasyMotionInputMode' && vim.mode != 'SurroundInputMode'"
	],
	[
		"markdownLists.onTab",
		"tab",
		"commentEditorFocused && editorTextFocus && !editorReadonly && !suggestWidgetVisible && !inlineSuggestionVisible && !inSnippetMode && !editorTabMovesFocus"
	],
	[
		"markdownLists.onShiftTab",
		"shift+tab",
		"commentEditorFocused && editorTextFocus && !editorReadonly && !suggestWidgetVisible && !inlineSuggestionVisible && !inSnippetMode && !editorTabMovesFocus"
	]
];

function start() {
	const fake = fakeVscode({ folders: ["/repo"] });
	load(path.join(__dirname, ".."), fake.vscode).activate(fakeContext());
	return fake;
}

(async () => {
	{
		const installed = fs
			.readdirSync(EXTENSIONS)
			.filter((name) => fs.existsSync(path.join(EXTENSIONS, name, "extension.js")))
			.map((name) => [name, JSON.parse(fs.readFileSync(path.join(EXTENSIONS, name, "package.json"), "utf8")).contributes]);
		check(
			"with every extension installed, one of them binds Enter, Tab and Shift+Tab in a Markdown editor, when Markdown Diff did",
			installed.flatMap(([, { keybindings = [] }]) => keybindings.filter((k) => /\.on(Enter|Tab|ShiftTab)$/.test(k.command)).map((k) => [k.command, k.key, k.when])),
			KEYS,
		);
		check(
			"and one of them colours lettered lists",
			installed.flatMap(([name, { grammars = [] }]) => grammars.map((g) => [name, g.scopeName, g.injectTo])),
			[["markdown-lists", "markdown.lettered-lists.injection", ["text.html.markdown"]]],
		);
		const fake = start();
		check("it registers each command its keys run", KEYS.map(([id]) => fake.registered().includes(id)), [true, true, true]);
		const pages = fakeVscode({ folders: ["/repo"] });
		load(path.join(EXTENSIONS, "markdown-diff"), pages.vscode).activate(fakeContext());
		check("and Markdown Diff registers none of them", pages.registered().filter((id) => /\.on(Enter|Tab|ShiftTab)$/.test(id)), []);
	}
	{
		const fake = start();
		const { Position, Range, Selection } = fake.vscode;
		const enter = async (text, line, character, end = character) => {
			fake.executed.length = 0;
			let lines = text.split("\n");
			const editor = {
				document: { languageId: "markdown", lineAt: (n) => ({ text: lines[n] }), getText: () => lines.join("\n") },
				selection: new Selection(new Position(line, character), new Position(line, end)),
				revealRange: () => {},
				edit: async (build) => {
					const offset = (p) => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
					let all = lines.join("\n");
					build({
						replace: (r, typed) => (all = all.slice(0, offset(r.start)) + typed + all.slice(offset(r.end))),
					});
					lines = all.split("\n");
					return true;
				},
			};
			editor.selections = [editor.selection];
			fake.vscode.window.activeTextEditor = editor;
			await fake.run("markdownLists.onEnter");
			const cursor = editor.selection.active;
			return [lines.join("\n"), [cursor.line, cursor.character], fake.executed];
		};
		check(
			"Enter after a numbered item in a comment box starts the next number, with the cursor after it",
			await enter("1. shall we bake pie", 0, 20),
			["1. shall we bake pie\n2. ", [1, 3], []],
		);
		check("and keeps a nested item's indent", (await enter("- a\n  - b", 1, 5))[0], "- a\n  - b\n  - ");
		check("Enter on an empty item ends the list", (await enter("1. one\n2. ", 1, 3)).slice(0, 2), ["1. one\n", [1, 0]]);
		check(
			"Enter part-way through a list renumbers the items after it in one edit",
			(await enter("1. a\n2. b\n3. c", 0, 4)).slice(0, 2),
			["1. a\n2. \n3. b\n4. c", [1, 3]],
		);
		check(
			"Enter on a line that isn't an item is a plain Enter",
			(await enter("text", 0, 4))[2],
			[["type", { text: "\n" }]],
		);
		check(
			"and so is Enter with text selected",
			await enter("- abc", 0, 2, 5),
			["- abc", [0, 5], [["type", { text: "\n" }]]],
		);
		check("and Enter in a fenced code block", (await enter("```\n- a", 1, 3))[2], [["type", { text: "\n" }]]);
		const tab = async (text, from, to, outdent = false) => {
			fake.executed.length = 0;
			let lines = text.split("\n");
			const editor = {
				document: { languageId: "markdown", lineAt: (n) => ({ text: lines[n] }), getText: () => lines.join("\n") },
				selection: new Selection(new Position(...from), new Position(...to)),
				revealRange: () => {},
				edit: async (build) => {
					const offset = (p) => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
					let all = lines.join("\n");
					build({ replace: (r, typed) => (all = all.slice(0, offset(r.start)) + typed + all.slice(offset(r.end))) });
					lines = all.split("\n");
					return true;
				},
			};
			editor.selections = [editor.selection];
			fake.vscode.window.activeTextEditor = editor;
			await fake.run(outdent ? "markdownLists.onShiftTab" : "markdownLists.onTab");
			const { anchor, active } = editor.selection;
			return [lines.join("\n"), [anchor.line, anchor.character, active.line, active.character], fake.executed];
		};
		check(
			"Tab on a numbered item in a comment box nests it under the item above, numbered from 1, the cursor kept on its text",
			await tab("1. one\n2. two", [1, 6], [1, 6]),
			["1. one\n   1. two", [1, 9, 1, 9], []],
		);
		check(
			"Shift+Tab moves it back out, numbered on from its parent",
			(await tab("1. one\n   1. two\n2. three", [1, 6], [1, 6], true))[0],
			"1. one\n2. two\n3. three",
		);
		check(
			"Tab with several items selected nests each of them",
			(await tab("- a\n- b\n- c", [1, 0], [2, 3]))[0],
			"- a\n  - b\n  - c",
		);
		check("Tab off a list is VS Code's own Tab", (await tab("text", [0, 4], [0, 4]))[2], ["tab"]);
		check("and Shift+Tab off a list its own Shift+Tab", (await tab("text", [0, 4], [0, 4], true))[2], ["outdent"]);
		check("and Tab in a fenced code block", (await tab("```\n- a", [1, 3], [1, 3]))[2], ["tab"]);
		fake.vscode.window.activeTextEditor = undefined;
	}
	check.done();
})();
