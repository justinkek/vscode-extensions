// Checks that a comment box takes Markdown's colours from the colour theme in
// use, the files it includes, and your token colour settings
const fs = require("fs");
const os = require("os");
const path = require("path");
const { markdownColours } = require("../../shared/theme");
const { pageHtml } = require("../page");

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	ok ? pass++ : fail++;
	console.log(`  ${ok ? "OK" : "KO"}  ${name}${ok ? "" : ` - got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`}`);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-theme."));
fs.writeFileSync(
	path.join(dir, "base.json"),
	`{ // comments and trailing commas, as theme files have them
	"tokenColors": [{ "scope": "markup.heading", "settings": { "foreground": "#111111", "fontStyle": "bold" } },] }`,
);
fs.writeFileSync(
	path.join(dir, "theme.json"),
	JSON.stringify({
		include: "./base.json",
		tokenColors: [
			{ scope: ["punctuation.definition.list.begin.markdown"], settings: { foreground: "#ffa657" } },
			{ scope: "markup.inline.raw, markup.bold", settings: { foreground: "#222222" } },
			{ scope: "markup.inline.raw.string.markdown", settings: { foreground: "#333333" } },
		],
	}),
);
const vscode = {
	extensions: { all: [{ extensionPath: dir, packageJSON: { contributes: { themes: [{ label: "Mine", path: "theme.json" }] } } }] },
	workspace: {
		getConfiguration: (section) => ({
			get: (key) =>
				section === "workbench"
					? "Mine"
					: { textMateRules: [{ scope: "markup.quote", settings: { foreground: "#444444" } }] },
		}),
	},
};
const colours = markdownColours(vscode);
check("list marks take the theme's colour", colours.list, { color: "#ffa657" });
check("a rule in an included file counts", colours.heading, { color: "#111111", style: "bold" });
check("the most specific rule wins", colours.code, { color: "#333333" });
check("your token colour settings count", colours.quote, { color: "#444444" });
check("what the theme doesn't colour is left out", "link" in colours, false);
check(
	"the page styles each kind of Markdown in a comment box",
	pageHtml({ css: (f) => f, title: "t", rows: [], layout: "sides", colours }).includes(
		".md-input .t-heading { color: #111111; text-shadow: 0.35px 0 0 currentColor, -0.35px 0 0 currentColor }",
	),
	true,
);
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
