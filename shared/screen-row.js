// Where a line sits on an editor's screen, and putting it back there after
// folding, unfolding or showing another editor moved it. A row counts a
// folded region as its one row, as the editor shows it; a wrapped line
// counts as one row too. vscode is looked up on each call, so a test's
// stand-in for it reaches this file too.

// The screen counts as settled once its lines haven't changed for QUIET_MS,
// or after SETTLE_MS whatever they do
const QUIET_MS = 80;
const SETTLE_MS = 600;

// The row of the screen a line is on, from 0, or undefined when it is off
// the screen
function rowOf(editor, line) {
	return rowIn((editor && editor.visibleRanges) || [], line);
}

function rowIn(ranges, line) {
	let row = 0;
	for (const r of ranges) {
		if (line >= r.start.line && line <= r.end.line) return row + line - r.start.line;
		row += r.end.line - r.start.line + 1;
	}
	return undefined;
}

// Where you are on the screen: the cursor's line and its row, with the lines
// shown then, or, with the cursor off the screen, the line at the top
function placeOf(editor) {
	if (!editor || !editor.selection) return undefined;
	const line = editor.selection.active.line;
	const ranges = [...(editor.visibleRanges || [])];
	const row = rowIn(ranges, line);
	if (row !== undefined) return { line, row, ranges, cursor: true };
	return ranges.length ? { line: ranges[0].start.line, row: 0 } : undefined;
}

// Resolves once the editor's lines on screen have stopped changing
function settled(editor) {
	const vscode = require("vscode");
	return new Promise((resolve) => {
		let listener;
		let quiet;
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			clearTimeout(quiet);
			clearTimeout(limit);
			if (listener) listener.dispose();
			resolve();
		};
		const wait = () => {
			clearTimeout(quiet);
			quiet = setTimeout(finish, QUIET_MS);
		};
		const limit = setTimeout(finish, SETTLE_MS);
		wait();
		if (vscode.window.onDidChangeTextEditorVisibleRanges)
			listener = vscode.window.onDidChangeTextEditorVisibleRanges((e) => e.textEditor === editor && wait());
	});
}

// Resolves once a line is on the editor's screen, as an editor just opened
// at it reports it only after its first lines, or after SETTLE_MS
async function showing(editor, line) {
	const until = Date.now() + SETTLE_MS;
	await settled(editor);
	while (rowOf(editor, line) === undefined && Date.now() < until) await settled(editor);
}

// The line back on the row it was on: shown, then scrolled by the rows
// between where it lands and where it was. A cursor a fold moved to its
// region's first line keeps that line on the row it was on
async function putBack(editor, place) {
	if (!editor || !place) return;
	const vscode = require("vscode");
	const moved = place.cursor && editor.selection ? editor.selection.active.line : place.line;
	if (moved !== place.line) {
		const was = rowIn(place.ranges, moved);
		place = { line: moved, row: was === undefined ? place.row : was };
	}
	if (rowOf(editor, place.line) === undefined) {
		const shown = settled(editor);
		editor.revealRange(new vscode.Range(place.line, 0, place.line, 0), vscode.TextEditorRevealType.InCenter);
		await shown;
	}
	const now = rowOf(editor, place.line);
	if (now === undefined || now === place.row) return;
	const shown = settled(editor);
	await vscode.commands.executeCommand("editorScroll", { to: now > place.row ? "down" : "up", by: "wrappedLine", value: Math.abs(now - place.row) });
	await shown;
}

module.exports = { rowOf, placeOf, settled, showing, putBack, SETTLE_MS };
