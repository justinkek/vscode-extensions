// vscode: the extension's own, as one isn't required from here
const applySuggestionIn = (vscode) =>
	async function applySuggestion(uri, { start, end, removed, added }) {
		const doc = await vscode.workspace.openTextDocument(uri);
		if (doc.isDirty) throw new Error("The file has unsaved changes. Save or undo them, then apply the suggestion");
		const text = doc.getText();
		const lines = text.split(/\r?\n/);
		if (lines.slice(start - 1, end).join("\n") !== removed.join("\n") || end > lines.length)
			throw new Error("The file has changed at these lines since the suggestion was shown, so it wasn't applied");
		const eol = text.includes("\r\n") ? "\r\n" : "\n";
		// Whole lines with their line ends, or up to the end of the last line,
		// taking the line end before it when the suggestion removes them
		let from = new vscode.Position(start - 1, 0);
		let to;
		let insert;
		if (end < lines.length) {
			to = new vscode.Position(end, 0);
			insert = added.length ? added.join(eol) + eol : "";
		} else {
			to = new vscode.Position(end - 1, lines[end - 1].length);
			insert = added.join(eol);
			if (!added.length && start > 1) from = new vscode.Position(start - 2, lines[start - 2].length);
		}
		const edit = new vscode.WorkspaceEdit();
		edit.replace(uri, new vscode.Range(from, to), insert);
		if (!(await vscode.workspace.applyEdit(edit))) throw new Error("VS Code didn't take the edit");
		await doc.save();
	};

module.exports = { applySuggestionIn };
