// A page's find: what you type, as the editor's find reads it with its
// match case, whole word and regular expression options. The page runs these
// same functions (see find-box.js).

// The pattern to search with, or { error } for a regular expression that
// doesn't parse. An empty query finds nothing.
function findPattern(query, { matchCase = false, wholeWord = false, regex = false } = {}) {
	if (!query) return null;
	let source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	if (wholeWord) source = "(?<![\\p{L}\\p{N}_])(?:" + source + ")(?![\\p{L}\\p{N}_])";
	try {
		return new RegExp(source, "gu" + (matchCase ? "" : "i"));
	} catch (e) {
		return { error: e.message };
	}
}

// Each match's start and end in text, skipping matches of no length
function matchesIn(text, pattern) {
	const found = [];
	if (!pattern || pattern.error) return found;
	pattern.lastIndex = 0;
	for (let m; (m = pattern.exec(text)); ) {
		if (m[0].length === 0) {
			pattern.lastIndex++;
			continue;
		}
		found.push([m.index, m.index + m[0].length]);
	}
	return found;
}

module.exports = { findPattern, matchesIn };
