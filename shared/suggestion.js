// A comment's suggested changes and its text
const { steps } = require("./steps");

const escapeHtml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// A comment's body cut into its text and its suggested changes, in order:
// { text } or { suggestion }, a suggestion being the lines GitHub would put
// in place of the commented ones, none to delete them
const SUGGESTION = /^[ \t]*```suggestion[^\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm;
function suggestionParts(body) {
	const text = String(body || "").replace(/\r\n/g, "\n");
	const parts = [];
	let at = 0;
	for (const m of text.matchAll(SUGGESTION)) {
		if (m.index > at) parts.push({ text: text.slice(at, m.index) });
		parts.push({ suggestion: m[1] === "" ? [] : m[1].replace(/\n$/, "").split("\n") });
		at = m.index + m[0].length;
	}
	if (at < text.length) parts.push({ text: text.slice(at) });
	return parts.filter((p) => p.suggestion || p.text.trim());
}

// A comment's text with each single line break kept, as GitHub shows a
// comment: two spaces end every line outside a fenced code block, which
// Markdown reads as a line break and ignores at the end of a block
function lineBreaks(text) {
	let fence = null;
	return String(text || "")
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((line, i, all) => {
			const open = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
			if (fence) {
				if (open && open[1][0] === fence[0] && open[1].length >= fence.length && !line.trim().slice(open[1].length).trim()) fence = null;
				return line;
			}
			if (open) {
				fence = open[1];
				return line;
			}
			return i < all.length - 1 && line.trim() && all[i + 1].trim() && !/ {2}$|\\$/.test(line) ? `${line}  ` : line;
		})
		.join("\n");
}

// A suggested change: the commented lines (removed), numbered from start, and
// the lines suggested in their place (added). Without the commented lines,
// as when the file has changed since, only the suggested ones show. apply,
// for a file on disk, gives its Apply suggestion button: { key, applied }.
// Once applied, the file's lines are the suggested ones, which show alone
// A removed line and the added line in its place, escaped, with the words
// only one side has in <span class="word">. Spaces between two such words
// join the mark. Both come back unmarked when the two share less than a
// third of their words, as the whole line changed
function wordMarks(before, after) {
	const tokens = (text) => text.match(/\w+|\s+|[^\w\s]/g) || [];
	const changes = steps(tokens(before), tokens(after));
	const words = (list) => list.filter((step) => !/^\s+$/.test(step.text));
	const kept = words(changes.filter((step) => step.kind === "same")).length;
	const most = Math.max(words(changes.filter((step) => step.kind !== "added")).length, words(changes.filter((step) => step.kind !== "removed")).length);
	if (kept === most || kept * 3 < most) return { before: escapeHtml(before), after: escapeHtml(after) };
	const side = (own) => {
		let out = "";
		let open = false;
		let spaces = "";
		for (const step of changes) {
			if (step.kind !== "same" && step.kind !== own) continue;
			if (/^\s+$/.test(step.text)) {
				spaces += step.text;
				continue;
			}
			if (step.kind === own) {
				out += open ? spaces : spaces + '<span class="word">';
				open = true;
			} else {
				out += (open ? "</span>" : "") + spaces;
				open = false;
			}
			spaces = "";
			out += escapeHtml(step.text);
		}
		return out + (open ? "</span>" : "") + spaces;
	};
	return { before: side("removed"), after: side("added") };
}

function suggestionHtml(removed, start, added, apply) {
	if (apply && apply.applied) removed = [];
	// Each removed line is compared with the added line at its position
	const marks = removed.map((line, i) => (i < added.length ? wordMarks(line, added[i]) : { before: escapeHtml(line) }));
	const row = (kind, n, html) => `<tr class="${kind}"><td class="n">${n}</td><td class="sign">${kind === "removed" ? "-" : "+"}</td><td>${html || " "}</td></tr>`;
	return (
		'<div class="suggestion"><div class="suggestion-head"><span>Suggested change</span>' +
		(!apply
			? ""
			: apply.applied
				? '<span class="applied">Applied</span>'
				: `<button class="apply-suggestion" data-key="${escapeHtml(apply.key)}">Apply suggestion</button>`) +
		"</div><table>" +
		removed.map((line, i) => row("removed", start + i, marks[i].before)).join("") +
		added.map((line, i) => row("added", start + i, i < marks.length ? marks[i].after : escapeHtml(line))).join("") +
		"</table></div>"
	);
}

module.exports = { suggestionParts, lineBreaks, suggestionHtml, wordMarks, escapeHtml };
