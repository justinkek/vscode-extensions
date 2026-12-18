// The page's find box (see shared/find-box.js): part of the page's script
// (see page.js), run in the page in order after the parts before it. It
// searches the layout on screen, below the pinned headings, folds opened.
const { findScript } = require("../../shared/find-box");
module.exports =
	`const findHooks = { root: () => shown(), pinned: () => pinnedBottom(), unfold: () => unfold() };
` +
	findScript() +
	String.raw`addEventListener("resize", () => (document.body.classList.contains(fitted()) ? drawRuler() : showLayout()));
addEventListener("load", () => {
	drawRuler();
	// Drawn again after the file changed: back where you were; else at the
	// first change
	const kept = vscode.getState();
	// With the threads drawn already, nothing pushes the line down later
	if (revealing) reveal(revealing), firstThreads && (revealing = 0);
	else if (returned || (kept && kept.scrollY)) scrollTo(0, (returned && placeBack) || (kept && kept.scrollY) || 0);
	else go(0);
	drawSticky();
	// The find box as it was before the page was drawn again
	restoreFind(kept && kept.find);
	vscode.setState({ ...vscode.getState(), drawn: DRAWN });
});
`;
