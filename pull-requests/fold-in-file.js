// VS Code's diff editor can't fold. A fold command given in a pull request's
// diff that can show as the file shows the file there instead, at the
// cursor's line, and folds it: each command its own, so it has a key and a
// Command Palette entry of its own, shown only in such a diff, where VS
// Code's own are not. key: VS Code's default key on a Mac, when the user's
// keybindings leave it to that command; the Fold Levels keys are the user's
// and bound in their keybindings.
const FOLDS = [
	{ command: "editor.fold", title: "Fold", key: "alt+cmd+[" },
	{ command: "editor.unfold", title: "Unfold", key: "alt+cmd+]" },
	{ command: "editor.toggleFold", title: "Toggle Fold", key: "cmd+k cmd+l" },
	{ command: "editor.foldRecursively", title: "Fold Recursively", key: "cmd+k cmd+[" },
	{ command: "editor.unfoldRecursively", title: "Unfold Recursively", key: "cmd+k cmd+]" },
	{ command: "editor.toggleFoldRecursively", title: "Toggle Fold Recursively", key: "cmd+k shift+cmd+l" },
	{ command: "editor.foldAll", title: "Fold All" },
	{ command: "editor.unfoldAll", title: "Unfold All" },
	...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ command: `editor.foldLevel${n}`, title: `Fold Level ${n}`, key: `cmd+k cmd+${n}` })),
	{ command: "editor.foldAllBlockComments", title: "Fold All Block Comments", key: "cmd+k cmd+/" },
	{ command: "editor.foldAllMarkerRegions", title: "Fold All Regions", key: "cmd+k cmd+8" },
	{ command: "editor.unfoldAllMarkerRegions", title: "Unfold All Regions" },
	{ command: "editor.foldAllExcept", title: "Fold All Except Selected" },
	{ command: "editor.unfoldAllExcept", title: "Unfold All Except Selected" },
	{ command: "foldLevels.foldAll", title: "Fold All", category: "Fold Levels" },
	{ command: "foldLevels.unfoldLevel", title: "Unfold One Level", category: "Fold Levels" },
].map((f) => ({ ...f, own: `pullRequests.inFile.${f.command}` }));

// Where they apply: a diff that can show as the file, with VS Code's own
// folding off there
const WHEN = "isInDiffEditor && pullRequests.canShowFile && !foldingEnabled";

module.exports = { FOLDS, WHEN };
