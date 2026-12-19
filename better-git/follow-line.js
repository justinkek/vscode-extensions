const vscode = require("vscode");

const { mapLine } = require("../shared/map-line");

// The cursor's line in the last file editor, or diff's changed side, that
// showed each file, and the text it was on
function remember(lines, editor) {
	const { document } = editor;
	const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
	const input = tab && tab.input;
	const diffSide = input instanceof vscode.TabInputTextDiff && input.modified.toString() === document.uri.toString();
	if (document.uri.scheme !== "file" && !diffSide) return;
	lines.set(document.uri.fsPath, { line: editor.selection.active.line, document });
}

function place(editor, line, reveal) {
	const position = new vscode.Position(line, 0);
	editor.selection = new vscode.Selection(position, position);
	if (reveal) editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
}

// A diff moves its cursor to its first change, and scrolls there, once it
// has worked the changes out. For this long after a diff opens, unless you
// move the cursor yourself, the line is put back
const HOLD_MS = 1500;

// Timeline's diffs open at the line the cursor was last on in that file,
// mapped across the versions, instead of at the top
function followLine(context) {
	const lines = new Map();
	let placed;
	// The diff just opened: the line each side is held on, until when
	let hold;
	const holding = (editor) => hold && placed === hold.id && Date.now() < hold.until && hold.wanted.has(editor.document.uri.toString());
	const yours = (e) =>
		e.kind === vscode.TextEditorSelectionChangeKind.Keyboard || e.kind === vscode.TextEditorSelectionChangeKind.Mouse;
	const open = () => {
		const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
		const input = tab && tab.input;
		if (!(input instanceof vscode.TabInputTextDiff) || input.original.scheme !== "git") return void (placed = undefined);
		const id = `${input.original}|${input.modified}`;
		const seen = lines.get(input.modified.fsPath);
		const shown = (uri) => vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === uri.toString());
		const modified = shown(input.modified);
		const original = shown(input.original);
		// Both sides, as the next Timeline entry's newer side is the one before's
		// older side, whose editor is still in view for a moment
		if (placed === id || !seen || !modified || !original) return;
		placed = id;
		const line = mapLine(seen.document.getText(), modified.document.getText(), seen.line);
		const wanted = new Map([
			[input.modified.toString(), line],
			[input.original.toString(), mapLine(modified.document.getText(), original.document.getText(), line)],
		]);
		// Only the changed side is scrolled, as the two sides scroll together
		const put = () => {
			const [now, before] = [shown(input.modified), shown(input.original)];
			if (before) place(before, wanted.get(input.original.toString()), false);
			if (now) place(now, line, true);
		};
		hold = { id, until: Date.now() + HOLD_MS, wanted, put, scrolled: input.modified.toString() };
		put();
		lines.set(input.modified.fsPath, { line, document: modified.document });
	};
	const putBack = () => {
		const { id, put } = hold;
		setTimeout(() => placed === id && put());
	};
	context.subscriptions.push(
		vscode.window.onDidChangeTextEditorSelection((e) => {
			if (holding(e.textEditor) && !yours(e)) {
				if (e.selections[0].active.line !== hold.wanted.get(e.textEditor.document.uri.toString())) putBack();
				return;
			}
			if (yours(e)) hold = undefined;
			remember(lines, e.textEditor);
		}),
		vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
			if (!holding(e.textEditor) || e.textEditor.document.uri.toString() !== hold.scrolled) return;
			const line = hold.wanted.get(hold.scrolled);
			if (!e.visibleRanges.some((r) => r.start.line <= line && line <= r.end.line)) putBack();
		}),
		vscode.window.onDidChangeActiveTextEditor((editor) => {
			open();
			if (editor && editor.document.uri.scheme === "file") remember(lines, editor);
		}),
		vscode.window.onDidChangeVisibleTextEditors(open),
		vscode.window.tabGroups.onDidChangeTabs(open),
	);
	if (vscode.window.activeTextEditor) remember(lines, vscode.window.activeTextEditor);
}

module.exports = { followLine, mapLine };
