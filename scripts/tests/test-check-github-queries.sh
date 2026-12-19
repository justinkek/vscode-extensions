#!/usr/bin/env bash
#
# Test: check-github-queries finds every query template the extensions
# write, flags one left out of its file's QUERIES export, never takes a
# mutation, sends each declared variable as gh expects it, and reads
# GitHub's answer as PASS or FAIL. Offline: nothing is sent to GitHub.

SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/check-github-queries"
REPOSITORY="$(cd "$(dirname "$0")/../.." && pwd)"
FIXTURES="$(mktemp -d)"
trap 'rm -rf "$FIXTURES"' EXIT

mkdir -p "$FIXTURES/listed" "$FIXTURES/unlisted" "$FIXTURES/listed/tests"
cat > "$FIXTURES/listed/source.js" <<'EOF'
const LIST = `query($owner: String!, $number: Int!, $after: String) { viewer { login } }`;
const CHANGE = `mutation($id: ID!) { closePullRequest(input: { pullRequestId: $id }) { clientMutationId } }`;
const run = (query) => ["api", "graphql", "-f", `query=${query}`];
const QUERIES = { LIST };
module.exports = { QUERIES, run, CHANGE };
EOF
cat > "$FIXTURES/unlisted/source.js" <<'EOF'
const SHOWN = `query { viewer { login } }`;
function ask() { return `query Named($id: ID!) { node(id: $id) { id } }`; }
module.exports = { QUERIES: { SHOWN }, ask };
EOF
cat > "$FIXTURES/listed/tests/ignored.js" <<'EOF'
const UNSEEN = `query { viewer { login } }`;
EOF

exec node - "$SCRIPT" "$REPOSITORY" "$FIXTURES" <<'EOF'
const path = require("path");
const [script, repository, fixtures] = process.argv.slice(2);
const check = require(script);
let pass = 0;
let fail = 0;
const expect = (label, actual, expected) => {
	const same = JSON.stringify(actual) === JSON.stringify(expected);
	if (same) {
		console.log(`  OK  ${label}`);
		pass++;
	} else {
		console.log(`  FAIL ${label}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
		fail++;
	}
};

const found = check.findQueries(fixtures).map((m) => [path.relative(fixtures, m.file), Object.keys(m.queries), m.missing]);
expect("A file's exported queries are found, and its tests folder is skipped", found[0], ["listed/source.js", ["LIST"], []]);
expect("A query written into a call and left out of QUERIES is flagged", found[1], ["unlisted/source.js", ["SHOWN"], [""]]);
expect("Only files that write a query are listed", found.length, 2);
expect("A mutation and gh's query= argument are not taken for queries", check.queryNames("const A = `mutation { x }`; f(`query=${q}`);"), []);
expect("A named query is found", check.queryNames("const B = `query Detail($n: Int!) { x }`;"), ["B"]);

expect("A query's declared variables are read", check.declaredVariables("query Detail($owner: String!, $number: Int!, $after: String) { x }"), [
	{ name: "owner", type: "String!" },
	{ name: "number", type: "Int!" },
	{ name: "after", type: "String" },
]);
expect(
	"Numbers go as -F, strings as -f, and an optional variable with no value is left out",
	check.variableArguments("query($owner: String!, $number: Int!, $after: String) { x }", { owner: "neutral", number: 7 }),
	{ args: ["-f", "owner=neutral", "-F", "number=7"], unknown: [] },
);
expect("A required variable with no value is named", check.variableArguments("query($thread: ID!) { x }", {}).unknown, ["thread"]);

expect(
	"Only a query or a bare selection is sent, after blank space and comments",
	["query { a }", "  # note\n  query Named { a }", "{ viewer { login } }", "mutation { a }", "  # query\nmutation { a }", "subscription { a }", "queryish"].map((q) => typeof check.readOnly === "function" && check.readOnly(q)),
	[true, true, true, false, false, false, false],
);

expect("An answer with no errors passes", check.verdict('{"data":{}}', ""), { pass: true });
expect("An object GitHub can't find still passes", check.verdict('{"data":{"node":null},"errors":[{"type":"NOT_FOUND","message":"gone"}]}', ""), { pass: true });
expect("A refused query fails with GitHub's message", check.verdict('{"errors":[{"message":"Field \'a\' has an argument conflict"}]}', ""), {
	pass: false,
	error: "Field 'a' has an argument conflict",
});
expect("No answer at all fails with gh's own error", check.verdict("", "gh: not signed in\n"), { pass: false, error: "gh: not signed in" });

const real = check.findQueries(repository);
expect("Every query the extensions write is in its file's QUERIES export", real.filter((m) => m.missing.length).map((m) => path.relative(repository, m.file)), []);
expect("The extensions' queries are found", real.reduce((n, m) => n + Object.keys(m.queries).length, 0) > 10, true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
EOF
