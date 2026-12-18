// The question an action asks before it runs, worded the same in every
// extension:
//
//   question  "Merge #12 into main?"        the verb and the thing, ending "?"
//   detail    "GitHub adds a merge commit."  what follows, in full sentences
//   button    "Merge"                        the question's verb, in Title Case
//
// ask() resolves true on yes; choose() offers more than one button and
// resolves the one picked, or undefined. `vscode` is passed in, so a test's
// stand-in for it is the one asked.
const CANT_UNDO = "This can't be undone.";

async function choose(vscode, question, detail, ...buttons) {
	return vscode.window.showWarningMessage(question, { modal: true, detail }, ...buttons);
}

async function ask(vscode, question, button, detail = CANT_UNDO) {
	return (await choose(vscode, question, detail, button)) === button;
}

// "Discard your pending review and its 2 comments?"
const confirmDiscardReview = (vscode, count) =>
	ask(vscode, `Discard your pending review${count ? ` and its ${count === 1 ? "1 comment" : `${count} comments`}` : ""}?`, "Discard Review");

module.exports = { CANT_UNDO, ask, choose, confirmDiscardReview };
