// The Show Changes From view, between This Pull Request and Files: which
// commits' changes Files shows, as GitHub's Select commits to view does. All
// commits and Since you viewed each file are rows of their own; every commit
// is a row with a box. Ticking one commit shows that commit, ticking another
// takes in every commit between them, and unticking the last goes back to
// all commits.
const { ago } = require("./ago");

// The commits a range covers, newest first as the list is: { lo, hi }, the
// newer one's place and the older one's, or undefined
function spanOf(commits, range) {
	if (!range) return undefined;
	const a = commits.findIndex((c) => c.oid === range.newer);
	const b = commits.findIndex((c) => c.oid === range.older);
	if (a < 0 || b < 0) return undefined;
	return { lo: Math.min(a, b), hi: Math.max(a, b) };
}

function inRange(commits, range) {
	const span = spanOf(commits, range);
	return new Set(span ? commits.slice(span.lo, span.hi + 1).map((c) => c.oid) : []);
}

// The range after a commit's box is ticked or unticked: { older, newer }, or
// undefined for all commits. Unticking one inside the range keeps the newer
// commits above it.
function nextRange(commits, range, oid, ticked) {
	const at = commits.findIndex((c) => c.oid === oid);
	if (at < 0) return range;
	const span = spanOf(commits, range);
	let lo;
	let hi;
	if (ticked) {
		lo = span ? Math.min(span.lo, at) : at;
		hi = span ? Math.max(span.hi, at) : at;
	} else {
		if (!span || at < span.lo || at > span.hi) return range;
		if (span.lo === span.hi) return undefined;
		if (at === span.lo) [lo, hi] = [span.lo + 1, span.hi];
		else [lo, hi] = [span.lo, at - 1];
	}
	return { newer: commits[lo].oid, older: commits[hi].oid };
}

// The view's rows, as plain data: `mode` is "all", "since" or "range"
function rowsOf({ commits = [], mode = "all", range, now = Date.now() }) {
	const ticked = mode === "range" ? inRange(commits, range) : new Set();
	return [
		{ pick: "all", label: "All commits", description: "the whole change", on: mode === "all" },
		{ pick: "since", label: "Since you viewed each file", description: "", on: mode === "since" },
		...commits.map((c) => ({
			pick: "commit",
			oid: c.oid,
			label: c.subject,
			description: [c.oid.slice(0, 7), c.author && c.at ? `${c.author} committed ${ago(c.at, now)}` : c.at && ago(c.at, now)].filter(Boolean).join(" · "),
			ticked: ticked.has(c.oid),
		})),
	];
}

module.exports = { rowsOf, nextRange, inRange };
