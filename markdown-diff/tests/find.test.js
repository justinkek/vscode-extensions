// Checks the page's find: match case, whole word and regular expressions, as
// the editor's find reads them, and that the page's script still parses
const { findPattern, matchesIn } = require("../../shared/find");
const { pageHtml } = require("../page");

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	ok ? pass++ : fail++;
	console.log(
		`  ${ok ? "OK" : "KO"}  ${name}${ok ? "" : ` - got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`}`,
	);
}
const find = (text, query, options) => matchesIn(text, findPattern(query, options));

check("finds every match, ignoring case", find("Foo foo FOO", "foo"), [[0, 3], [4, 7], [8, 11]]);
check("match case finds only the same case", find("Foo foo FOO", "foo", { matchCase: true }), [[4, 7]]);
check("finds text with regular expression characters as typed", find("a.b axb (c)", "a.b"), [[0, 3]]);
check("and brackets", find("f(x) fx", "(x)"), [[1, 4]]);
check("whole word skips matches inside words", find("cat concat cat_s cat", "cat", { wholeWord: true }), [[0, 3], [17, 20]]);
check("and counts accented letters as letters", find("café cafés", "café", { wholeWord: true }), [[0, 4]]);
check("a regular expression", find("v1 v22 vx", "v\\d+", { regex: true }), [[0, 2], [3, 6]]);
check("with whole word", find("ab abc", "ab|abc", { regex: true, wholeWord: true }), [[0, 2], [3, 6]]);
check("skips matches of no length", find("abc", "x*", { regex: true }), []);
check("an empty query finds nothing", find("abc", ""), []);
check("a regular expression that doesn't parse is an error", !!findPattern("(", { regex: true }).error, true);
check("and finds nothing", find("(", "(", { regex: true }), []);
check("but the same text as plain text is found", find("(", "("), [[0, 1]]);

// Each of the page's scripts: its own and the shared tooltip's
const scripts = (html) => [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
let parses = true;
try {
	scripts(pageHtml({ css: (f) => f, title: "t", rows: [], layout: "sides" })).forEach((script) => new Function(script));
} catch (e) {
	parses = e.message;
}
check("the page's script parses, with the find functions in it", parses, true);

// The find box's buttons: text without VS Code's icon font, its icons with it
const findBox = (html) => html.match(/<div id="find" hidden>([\s\S]*?)<\/div>/)[1];
const plain = pageHtml({ css: (f) => f, title: "t", rows: [], layout: "sides" });
check("without the font, the find box's buttons are text", [...findBox(plain).matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]), ["Aa", "<u>ab</u>", ".*", "↑", "↓", "×"]);
const glyphs = { css: "/* font */", icon: (name) => `<span class="codicon" aria-hidden="true">${name}</span>` };
const iconPage = pageHtml({ css: (f) => f, title: "t", rows: [], layout: "sides", glyphs });
check(
	"with it, they are VS Code's icons, each named for screen readers",
	[...findBox(iconPage).matchAll(/<button[^>]*aria-label="([^"]+)"><span class="codicon" aria-hidden="true">([\w-]+)<\/span><\/button>/g)].map((m) => [m[1], m[2]]),
	[
		["Match Case", "case-sensitive"],
		["Match Whole Word", "whole-word"],
		["Use Regular Expression", "regex"],
		["Previous Match", "arrow-up"],
		["Next Match", "arrow-down"],
		["Close", "close"],
	],
);
check("and the page loads the font", iconPage.includes("/* font */"), true);
let iconParses = true;
try {
	scripts(iconPage).forEach((script) => new Function(script));
} catch (e) {
	iconParses = e.message;
}
check("the page's script still parses, with the close icon in it", iconParses, true);

// Whether a keybinding's `when` holds with these context keys set, read as
// VS Code reads `==`, `!`, `&&` and `||`
const holds = (when, keys) =>
	new Function("keys", `return ${when.replace(/==/g, "===").replace(/[A-Za-z][\w.]*(?=(?:[^']*'[^']*')*[^']*$)/g, (name) => `keys[${JSON.stringify(name)}]`)};`)(keys);
const findKeys = require("../package.json").contributes.keybindings.filter((k) => /^markdownDiff\.(find|findNext|findPrevious|toggleMatchCase|toggleWholeWord|toggleRegex)$/.test(k.command));
check(
	"the find keys work on the rendered page",
	findKeys.map((k) => holds(k.when, { activeWebviewPanelId: "markdownDiff.page" })),
	findKeys.map(() => true),
);
check(
	"and leave Cmd+F and the rest to the terminal and side bar views while either has focus",
	findKeys.map((k) => [holds(k.when, { activeWebviewPanelId: "markdownDiff.page", terminalFocus: true }), holds(k.when, { activeCustomEditorId: "markdownDiff.file", focusedView: "workbench.explorer.fileView" })]),
	findKeys.map(() => [false, false]),
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
