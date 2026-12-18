const vscode = require("vscode");
const { placeOf, settled, putBack } = require("../shared/screen-row");

// VS Code's Fold Level commands go up to 7; past that, everything is open
const DEEPEST = 7;

// VS Code's fold commands whose keys the user still has, each run as
// foldLevels.<name> so the cursor keeps its row of the screen
const KEEPING_ROW = [
	"fold",
	"unfold",
	"toggleFold",
	"foldRecursively",
	"unfoldRecursively",
	"toggleFoldRecursively",
	...[1, 2, 3, 4, 5, 6, 7].map((n) => `foldLevel${n}`),
	"foldAllBlockComments",
	"foldAllMarkerRegions",
];

// Runs folding commands, keeping the cursor on its row of the screen, or,
// when it's off the screen, the line at the top where it was
async function keepingRow(run) {
	const editor = vscode.window.activeTextEditor;
	const place = placeOf(editor);
	const shown = editor && settled(editor);
	await run();
	await shown;
	await putBack(editor, place);
}

function activate(context) {
	// How many levels are open in each file since Fold All
	const open = new Map();
	const key = () => vscode.window.activeTextEditor?.document.uri.toString();

	context.subscriptions.push(
		vscode.commands.registerCommand("foldLevels.foldAll", async () => {
			open.set(key(), 0);
			await keepingRow(() => vscode.commands.executeCommand("editor.foldAll"));
		}),
		// Opens every region down to one level deeper than before, and folds
		// the rest
		vscode.commands.registerCommand("foldLevels.unfoldLevel", async () => {
			const levels = (open.get(key()) ?? 0) + 1;
			open.set(key(), levels);
			await keepingRow(async () => {
				await vscode.commands.executeCommand("editor.unfoldAll");
				if (levels < DEEPEST) await vscode.commands.executeCommand(`editor.foldLevel${levels + 1}`);
			});
		}),
		...KEEPING_ROW.map((name) => vscode.commands.registerCommand(`foldLevels.${name}`, () => keepingRow(() => vscode.commands.executeCommand(`editor.${name}`)))),
	);
}

module.exports = { activate, KEEPING_ROW };
