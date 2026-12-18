// A file at the pull request's head, and its lines moved onto the file in
// the worktree's or back: GitHub keeps a comment on the head's lines, and a
// local edit or a push not yet pulled moves them. The rendered page and the
// text editor's comment boxes both place threads with these.
const { mapLine, pairLines } = require("../../better-git/map-line");

const unify = (text) => String(text).replace(/\r\n?/g, "\n");

// The file at a commit, as git shows it; a commit not in the clone, such as
// one a push replaced, is fetched from origin first
async function textAt(exec, folder, file, commit) {
	const show = () => exec("git", ["show", `${commit}:${file}`], folder);
	try {
		return await show();
	} catch {
		await exec("git", ["fetch", "-q", "origin", commit], folder).catch(() => {});
		return show();
	}
}

// A line of one text as the other numbers it, 1-based: toShown moves the
// head's lines onto the shown text's, else back. Undefined when either text
// is unknown or they don't differ
function lineMover(headText, shownText, toShown) {
	if (headText === undefined || shownText === undefined) return undefined;
	const head = unify(headText);
	const shown = unify(shownText);
	if (head === shown) return undefined;
	const [from, to] = toShown ? [head, shown] : [shown, head];
	return (line) => mapLine(from, to, line - 1) + 1;
}

// Each line of `to`, by its 0-based index, paired with the 1-based line of
// `from` a line diff keeps it as, or 0 for a line `to` added or changed, or
// one in a stretch too big to diff with no line found once on each side.
// Undefined when either text is unknown
function pairedLines(fromText, toText) {
	if (fromText === undefined || toText === undefined) return undefined;
	const a = unify(fromText).split("\n");
	const b = unify(toText).split("\n");
	return pairLines(a, b);
}

module.exports = { unify, textAt, lineMover, pairedLines };
