const vscode = require("vscode");
const { enterInList, inFence, tabInList } = require("../shared/list");

const linesOf = (editor) => editor.document.getText().split(/\r?\n/);
const apply = (editor, change) => editor.edit((edit) => edit.replace(new vscode.Range(...change.from, ...change.to), change.text));

async function onEnter() {
	const editor = vscode.window.activeTextEditor;
	const plain = () => vscode.commands.executeCommand("type", { text: "\n" });
	if (!editor || editor.selections.length !== 1 || !editor.selection.isEmpty) return plain();
	const at = editor.selection.active;
	const lines = linesOf(editor);
	const change = !inFence(lines.slice(0, at.line)) && enterInList(lines, at.line, at.character);
	if (!change) return plain();
	await apply(editor, change);
	const cursor = new vscode.Position(...change.cursor);
	editor.selection = new vscode.Selection(cursor, cursor);
	editor.revealRange(new vscode.Range(cursor, cursor));
}

async function onTab(outdent) {
	const editor = vscode.window.activeTextEditor;
	const plain = () => vscode.commands.executeCommand(outdent ? "outdent" : "tab");
	if (!editor || editor.selections.length !== 1) return plain();
	const { anchor, active } = editor.selection;
	const lines = linesOf(editor);
	const start = Math.min(anchor.line, active.line);
	const end = Math.max(anchor.line, active.line);
	const change = !inFence(lines.slice(0, start)) && tabInList(lines, start, end, outdent);
	if (!change) return plain();
	if (change.text === undefined) return;
	await apply(editor, change);
	const moved = (p) => new vscode.Position(p.line, change.shift(p.line, p.character));
	editor.selection = new vscode.Selection(moved(anchor), moved(active));
}

function activate(context) {
	context.subscriptions.push(
		vscode.commands.registerCommand("markdownLists.onEnter", onEnter),
		vscode.commands.registerCommand("markdownLists.onTab", () => onTab(false)),
		vscode.commands.registerCommand("markdownLists.onShiftTab", () => onTab(true)),
	);
}

module.exports = { activate };
