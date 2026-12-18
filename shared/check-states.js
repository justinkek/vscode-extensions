// How a check went, marked and worded the same on every page that shows
// checks: the pull request list, the overview, the Actions page and Better
// Git's commits. Each page's own name for a state reads through stateKey.
const CHECK_STATES = {
	pass: { mark: "✓", word: "Passed", checks: "Checks passed" },
	fail: { mark: "✗", word: "Failed", checks: "Checks failed" },
	pending: { mark: "●", word: "Running", checks: "Checks running" },
	skipped: { mark: "–", word: "Skipped", checks: "Checks skipped" },
};

// pass, fail, pending or skipped, from the names the pages and GitHub give
const ALIASES = {
	pass: "pass",
	passed: "pass",
	success: "pass",
	fail: "fail",
	failing: "fail",
	failure: "fail",
	error: "fail",
	pending: "pending",
	running: "pending",
	expected: "pending",
	skipped: "skipped",
	muted: "skipped",
	neutral: "skipped",
	cancelled: "fail",
	timed_out: "fail",
	startup_failure: "fail",
	action_required: "fail",
};
const stateKey = (name) => ALIASES[String(name || "").toLowerCase()];
const checkState = (name) => CHECK_STATES[stateKey(name)];

// Each state's colour, as a variable the pages' styles read: --check-pass,
// --check-fail, --check-pending and --check-skipped
const CHECK_STATE_CSS = `:root { --check-pass: var(--vscode-testing-iconPassed, #2da44e); --check-fail: var(--vscode-testing-iconFailed, #cf222e); --check-pending: var(--vscode-editorWarning-foreground, #bf8700); --check-skipped: var(--vscode-descriptionForeground); }
body.vscode-light { --check-pending: #9a6700; }`;

module.exports = { CHECK_STATES, CHECK_STATE_CSS, stateKey, checkState };
