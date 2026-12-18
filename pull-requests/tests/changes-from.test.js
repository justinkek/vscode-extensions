// The Show Changes From view's rows, worked out on their own: every commit
// with a box, and how ticking and unticking boxes moves the range
const { checker } = require("../../test-support/fake-vscode");
const { rowsOf, nextRange, inRange } = require("../changes-from");

const check = checker();
const NOW = Date.parse("2026-12-02T16:00:00Z");
const commit = (n, hoursAgo) => ({ oid: String(n).repeat(40), subject: `Step ${n}`, author: "alice", at: new Date(NOW - hoursAgo * 3600 * 1000).toISOString() });
// Newest first, as the pull request's commits are kept
const COMMITS = [commit(4, 1), commit(3, 2), commit(2, 5), commit(1, 30)];
const oid = (n) => String(n).repeat(40);

const shown = (rows) => rows.map((r) => [r.on ? "(on)" : r.ticked ? "[x]" : r.pick === "commit" ? "[ ]" : "(  )", r.label, r.description].filter(Boolean).join(" "));

check(
	"All commits is on by default, then Since you viewed each file, then every commit newest first, with a box, its short id, author and age",
	shown(rowsOf({ commits: COMMITS, now: NOW })),
	[
		"(on) All commits the whole change",
		"(  ) Since you viewed each file",
		"[ ] Step 4 4444444 · alice committed 1 hour ago",
		"[ ] Step 3 3333333 · alice committed 2 hours ago",
		"[ ] Step 2 2222222 · alice committed 5 hours ago",
		"[ ] Step 1 1111111 · alice committed yesterday",
	],
);
check(
	"every commit shows, however many",
	rowsOf({ commits: Array.from({ length: 30 }, (_, i) => ({ ...commit(1, i), oid: `${i}`.padStart(40, "c") })), now: NOW }).filter((r) => r.pick === "commit").length,
	30,
);
check("Since you viewed each file is on while it's on, and no commit is ticked", shown(rowsOf({ commits: COMMITS, mode: "since", now: NOW })).filter((r) => /^\(on\)|^\[x\]/.test(r)), ["(on) Since you viewed each file"]);
check(
	"a range ticks every commit in it, and All commits is off",
	shown(rowsOf({ commits: COMMITS, mode: "range", range: { older: oid(2), newer: oid(3) }, now: NOW }))
		.filter((r) => /^\(on\)|^\[x\]/.test(r))
		.map((r) => r.split(" · ")[0]),
	["[x] Step 3 3333333", "[x] Step 2 2222222"],
);

const ends = (range) => (range ? `${range.older[0]}..${range.newer[0]}` : "all");
check(
	"ticking one commit picks it alone, and ticking another takes in every commit between them, whichever is ticked first",
	[ends(nextRange(COMMITS, undefined, oid(3), true)), ends(nextRange(COMMITS, { older: oid(3), newer: oid(3) }, oid(1), true)), ends(nextRange(COMMITS, { older: oid(1), newer: oid(1) }, oid(4), true))],
	["3..3", "1..3", "1..4"],
);
check(
	"ticking one outside a range widens it to take that one in",
	[ends(nextRange(COMMITS, { older: oid(2), newer: oid(3) }, oid(4), true)), ends(nextRange(COMMITS, { older: oid(2), newer: oid(3) }, oid(1), true))],
	["2..4", "1..3"],
);
check(
	"unticking an end of a range shortens it, one inside keeps the newer commits above it, and the last one goes back to all commits",
	[
		ends(nextRange(COMMITS, { older: oid(1), newer: oid(4) }, oid(4), false)),
		ends(nextRange(COMMITS, { older: oid(1), newer: oid(4) }, oid(1), false)),
		ends(nextRange(COMMITS, { older: oid(1), newer: oid(4) }, oid(2), false)),
		ends(nextRange(COMMITS, { older: oid(3), newer: oid(3) }, oid(3), false)),
	],
	["1..3", "2..4", "3..4", "all"],
);
check("a range's commits are found either way round", [...inRange(COMMITS, { older: oid(4), newer: oid(1) })].length, 4);

check.done();
