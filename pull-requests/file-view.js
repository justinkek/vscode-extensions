// A pull request's file shown as the file in the worktree, in place of its
// diff: an ordinary editor, so it folds, edits and goes to definitions, with
// the diff's changes drawn on it. Added lines have the diff's green; where
// lines were removed, a red mark in the margin and a row above it that says
// how many and shows them when clicked. Only a file opened through here, in
// the group it was opened in, is drawn on.
const vscode = require("vscode");
const { unify, lineMover } = require("../shared/review/head-lines");
const { pairLines } = require("../better-git/map-line");

const REDRAW_MS = 150;

// What changed from one text to another: the added lines, 0-based, and each
// run of removed ones as the line of the new text it was above, or the last
// one with `below` when it was at the end, with its first line in the old
// text and how many
function changesOf(before, after, ignoreWhitespace) {
	const split = (text) => unify(text).split("\n");
	const [a, b] = [split(before), split(after)];
	const alike = (lines) => (ignoreWhitespace ? lines.map((l) => l.trim()) : lines);
	const pairs = pairLines(alike(a), alike(b));
	const added = [];
	const removed = [];
	let next = 0;
	let anchor;
	const upTo = (old, line) => {
		if (old > next) removed.push({ line: Math.min(line, b.length - 1), below: line >= b.length, start: next, count: old - next });
	};
	pairs.forEach((pair, i) => {
		if (!pair) {
			added.push(i);
			if (anchor === undefined) anchor = i;
			return;
		}
		upTo(pair - 1, anchor === undefined ? i : anchor);
		next = pair;
		anchor = undefined;
	});
	upTo(a.length, anchor === undefined ? b.length : anchor);
	return { added, removed };
}

const keyOf = (column, uri) => `${column}|${uri.toString()}`;
const textTab = (tab) => (tab && tab.input instanceof vscode.TabInputText ? tab.input.uri : undefined);

class FileViews {
	constructor(context, changed) {
		this.context = context;
		this.changed = changed;
		// Each view by its group and file: { uri, left, path, title, column }
		this.views = new Map();
		this.drawn = new Set();
	}

	of(uri) {
		return [...this.views.values()].filter((v) => v.uri.toString() === uri.toString());
	}

	// The view in front, if one is
	inFront() {
		const group = vscode.window.tabGroups.activeTabGroup;
		const uri = textTab(group && group.activeTab);
		return uri && this.views.get(keyOf(group.viewColumn, uri));
	}

	// The file shown in place of its diff against `left`, in the active
	// group; place: { line, character, top } to put the cursor and the top
	// line at
	async open({ uri, left, path, title }, { preserveFocus = false, place } = {}) {
		this.start();
		const column = vscode.window.tabGroups.activeTabGroup.viewColumn;
		const key = keyOf(column, uri);
		const view = { uri, left, path, title, column, opening: true };
		this.views.set(key, view);
		try {
			const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { viewColumn: column, preview: true, preserveFocus });
			if (place) put(editor, place);
			else {
				// The first change, as a diff opens at it
				const { added, removed } = await this.changes(view, editor.document);
				const first = Math.min(...added, ...removed.map((r) => r.line));
				if (Number.isFinite(first)) put(editor, { line: first, character: 0 });
			}
			return editor;
		} finally {
			view.opening = false;
			this.prune();
			this.changed();
		}
	}

	// The diff in front as its file, at its line; a line of the old side as
	// the new side numbers it
	async fromDiff(path) {
		const group = vscode.window.tabGroups.activeTabGroup;
		const { input, label } = group.activeTab;
		const diff = { uri: input.modified, left: input.original, path, title: label };
		const own = shownIn(group.viewColumn, input.modified);
		const active = vscode.window.activeTextEditor;
		if (active && active.document.uri.toString() === input.original.toString()) {
			const modified = own ? own.document : await vscode.workspace.openTextDocument(input.modified);
			const move = lineMover(active.document.getText(), modified.getText(), true) || ((line) => line);
			return this.open(diff, { place: { line: move(active.selection.active.line + 1) - 1, character: 0 } });
		}
		return this.open(diff, { place: own && placeOf(own) });
	}

	// The view in front as its diff again, at its line
	async toDiff() {
		const view = this.inFront();
		if (!view) return;
		const editor = shownIn(view.column, view.uri);
		const place = editor && placeOf(editor);
		await vscode.commands.executeCommand("vscode.diff", view.left, view.uri, view.title, { preview: true, viewColumn: view.column });
		const shown = place && shownIn(view.column, view.uri);
		if (shown) put(shown, place);
	}

	// Views whose tab has closed or moved to another group go
	prune() {
		for (const [key, view] of this.views) {
			if (view.opening) continue;
			const group = vscode.window.tabGroups.all.find((g) => g.viewColumn === view.column);
			if (!group || !group.tabs.some((t) => String(textTab(t)) === view.uri.toString())) this.views.delete(key);
		}
		this.redraw(0);
	}

	start() {
		if (this.added) return;
		const { context } = this;
		this.added = vscode.window.createTextEditorDecorationType({
			isWholeLine: true,
			backgroundColor: new vscode.ThemeColor("diffEditor.insertedLineBackground"),
			overviewRulerColor: new vscode.ThemeColor("diffEditorOverview.insertedForeground"),
			...(vscode.OverviewRulerLane ? { overviewRulerLane: vscode.OverviewRulerLane.Full } : {}),
		});
		this.removed = vscode.window.createTextEditorDecorationType({
			gutterIconPath: vscode.Uri.joinPath(context.extensionUri, "media", "removed-lines.svg"),
			gutterIconSize: "contain",
			overviewRulerColor: new vscode.ThemeColor("diffEditorOverview.removedForeground"),
			...(vscode.OverviewRulerLane ? { overviewRulerLane: vscode.OverviewRulerLane.Left } : {}),
		});
		this.lensesChanged = new vscode.EventEmitter();
		context.subscriptions.push(
			this.added,
			this.removed,
			this.lensesChanged,
			vscode.languages.registerCodeLensProvider({ scheme: "file" }, { onDidChangeCodeLenses: this.lensesChanged.event, provideCodeLenses: (doc) => this.lenses(doc) }),
			vscode.window.tabGroups.onDidChangeTabs(() => this.prune()),
			vscode.window.onDidChangeVisibleTextEditors(() => this.redraw()),
			vscode.workspace.onDidChangeTextDocument((e) => this.of(e.document.uri).length && this.redraw()),
			vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("diffEditor.ignoreTrimWhitespace") && this.redraw()),
			{ dispose: () => clearTimeout(this.waiting) },
		);
	}

	redraw(after = REDRAW_MS) {
		clearTimeout(this.waiting);
		this.waiting = setTimeout(() => this.draw().catch(() => {}), after);
	}

	async changes(view, document) {
		const base = await vscode.workspace.openTextDocument(view.left);
		const ignore = vscode.workspace.getConfiguration("diffEditor").get("ignoreTrimWhitespace", true);
		return changesOf(base.getText(), document.getText(), ignore);
	}

	// The view an editor shows: not the new side of a diff of the same file,
	// nor the file opened in another group
	viewOf(editor) {
		const group = vscode.window.tabGroups.all.find((g) => g.viewColumn === editor.viewColumn);
		const uri = textTab(group && group.activeTab);
		return uri && uri.toString() === editor.document.uri.toString() ? this.views.get(keyOf(editor.viewColumn, uri)) : undefined;
	}

	async draw() {
		const line = (n) => new vscode.Range(n, 0, n, 0);
		for (const editor of vscode.window.visibleTextEditors) {
			const view = this.viewOf(editor);
			if (!view && !this.drawn.has(editor)) continue;
			const found = view ? await this.changes(view, editor.document) : { added: [], removed: [] };
			if (this.viewOf(editor) !== view) continue;
			editor.setDecorations(this.added, found.added.map(line));
			editor.setDecorations(this.removed, found.removed.map((r) => line(r.line)));
			if (view) this.drawn.add(editor);
			else this.drawn.delete(editor);
		}
		for (const editor of this.drawn) if (!vscode.window.visibleTextEditors.includes(editor)) this.drawn.delete(editor);
		this.lensesChanged.fire();
	}

	async lenses(document) {
		const view = this.of(document.uri)[0];
		if (!view) return [];
		const { removed } = await this.changes(view, document);
		return removed.map((r) => {
			const title = `$(diff-removed) ${r.count} line${r.count === 1 ? "" : "s"} removed${r.below ? " at the end" : ""}`;
			return new vscode.CodeLens(new vscode.Range(r.line, 0, r.line, 0), {
				title,
				tooltip: "Show the removed lines",
				command: "pullRequests.peekRemoved",
				arguments: [document.uri, r.line, view.left, r.start, r.count],
			});
		});
	}

	async peek(uri, line, left, start, count) {
		const base = await vscode.workspace.openTextDocument(left);
		const last = base.lineAt(Math.min(start + count, base.lineCount) - 1);
		const at = new vscode.Position(line, 0);
		return vscode.commands.executeCommand("editor.action.peekLocations", uri, at, [new vscode.Location(left, new vscode.Range(new vscode.Position(start, 0), last.range.end))], "peek");
	}
}

// The editor showing a file in a group; VS Code gives a diff's sides no
// group of their own until they've been in front
function shownIn(column, uri) {
	const editors = vscode.window.visibleTextEditors.filter((e) => e.document.uri.toString() === uri.toString());
	return editors.find((e) => e.viewColumn === column) || editors.find((e) => e.viewColumn === undefined);
}

function placeOf(editor) {
	const top = editor.visibleRanges && editor.visibleRanges[0];
	return { line: editor.selection.active.line, character: editor.selection.active.character, top: top && top.start.line };
}

function put(editor, { line, character, top }) {
	const at = new vscode.Position(line, character);
	editor.selection = new vscode.Selection(at, at);
	if (top !== undefined && top <= line) editor.revealRange(new vscode.Range(top, 0, top, 0), vscode.TextEditorRevealType.AtTop);
	editor.revealRange(new vscode.Range(at, at));
}

module.exports = { FileViews, changesOf };
