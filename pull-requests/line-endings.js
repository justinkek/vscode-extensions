// Which lines of a file change only their line ending between two versions,
// with no VS Code in it: VS Code reads a file with one line ending
// throughout, so its diff shows these lines as unchanged
const { pairLines } = require("../better-git/map-line");

// Each line's text and the ending after it: "\r\n", "\n", or "" for a last
// line with none
function linesOf(text) {
	const lines = [];
	const endings = [];
	const pattern = /\r?\n/g;
	let start = 0;
	for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
		lines.push(text.slice(start, match.index));
		endings.push(match[0]);
		start = match.index + match[0].length;
	}
	if (start < text.length) {
		lines.push(text.slice(start));
		endings.push("");
	}
	return { lines, endings };
}

// The name of a text's line ending: CRLF, LF, mixed, or none
function endingName(endings) {
	const kinds = new Set(endings.filter(Boolean));
	if (!kinds.size) return "none";
	if (kinds.size > 1) return "mixed";
	return kinds.has("\r\n") ? "CRLF" : "LF";
}

const shown = (ending) => (ending === "\r\n" ? "CRLF" : ending === "\n" ? "LF" : "no line ending");

// The lines whose text both versions keep and whose ending changed, as
// [old line, new line, old ending, new ending], 0-based; whether that is the
// whole change; and each version's line ending
function endingChanges(before, after) {
	const a = linesOf(before);
	const b = linesOf(after);
	const pairs = pairLines(a.lines, b.lines);
	const lines = [];
	pairs.forEach((pair, j) => {
		const i = pair - 1;
		if (i < 0 || a.endings[i] === b.endings[j]) return;
		lines.push([i, j, shown(a.endings[i]), shown(b.endings[j])]);
	});
	const only = lines.length > 0 && a.lines.length === b.lines.length && pairs.every((pair, j) => pair === j + 1);
	return { lines, only, from: endingName(a.endings), to: endingName(b.endings) };
}

// A change of line endings in words: short for the file's row, long for its
// page
function endingWords({ lines, from, to }) {
	const [[, , was, now] = []] = lines;
	const none = "no line ending";
	if (lines.length === 1 && (was === none || now === none)) {
		const gone = now === none;
		return {
			short: gone ? "no newline at end" : "newline added at end",
			long: `Only the end of the file changed: its last line ${gone ? "no longer" : "now"} ends in a newline.`,
		};
	}
	return {
		short: `line endings only · ${from} → ${to}`,
		long: `Only line endings changed: ${from} → ${to} on ${lines.length.toLocaleString("en")} line${lines.length === 1 ? "" : "s"}.`,
	};
}

module.exports = { linesOf, endingName, endingChanges, endingWords };
