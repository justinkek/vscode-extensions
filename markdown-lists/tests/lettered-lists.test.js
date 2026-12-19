// Checks that a lettered list item's marker, as A. or b), takes a numbered
// one's colour in a Markdown editor, tokenized by VS Code's own engine and
// Markdown grammar with this extension's injection added
const fs = require("fs");
const path = require("path");
const { APP } = require("../../markdown-diff/tests/page-window");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();
const app = path.join(APP, "Contents/Resources/app");
const textmate = require(path.join(app, "node_modules/vscode-textmate"));
const oniguruma = require(path.join(app, "node_modules/vscode-oniguruma"));
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
const injection = (manifest.contributes.grammars || []).find((g) => (g.injectTo || []).includes("text.html.markdown"));

const MARK = "punctuation.definition.list.begin.markdown";
const TEXT = ["A. author", "B. coauthor", "  c) indented", "AB. two letters", "A.no gap", "a sentence with A. inside", "1. numbered", "# A. heading", "> A. quote", "", "```", "A. code", "```", "", "b. after the code"];

(async () => {
	check("the extension injects a grammar into Markdown", !!injection, true);
	if (!injection) return check.done();
	await oniguruma.loadWASM(fs.readFileSync(path.join(app, "node_modules/vscode-oniguruma/release/onig.wasm")).buffer);
	const read = (file) => textmate.parseRawGrammar(fs.readFileSync(file, "utf8"), file);
	const registry = new textmate.Registry({
		onigLib: Promise.resolve({ createOnigScanner: (p) => new oniguruma.OnigScanner(p), createOnigString: (s) => new oniguruma.OnigString(s) }),
		loadGrammar: async (scope) =>
			scope === "text.html.markdown"
				? read(path.join(app, "extensions/markdown-basics/syntaxes/markdown.tmLanguage.json"))
				: scope === injection.scopeName
					? read(path.join(__dirname, "..", injection.path))
					: null,
		getInjections: (scope) => (scope === "text.html.markdown" ? [injection.scopeName] : []),
	});
	const grammar = await registry.loadGrammar("text.html.markdown");
	let stack = textmate.INITIAL;
	const marks = TEXT.map((line) => {
		const result = grammar.tokenizeLine(line, stack);
		stack = result.ruleStack;
		const mark = result.tokens.find((t) => t.scopes.includes(MARK));
		return mark ? line.slice(mark.startIndex, mark.endIndex) : "";
	});
	check(
		"a letter and a dot or bracket starting a line is marked as a numbered item's marker is; two letters, no gap, mid-line, a heading, a quote and a code block are not",
		marks,
		["A.", "B.", "c)", "", "", "", "1.", "", "", "", "", "", "", "", "b."],
	);
	check.done();
})();
