// The colours your colour theme gives Markdown in the editor, for a comment
// box to colour what you type the same way: read from the theme's file (and
// the files it includes) and your editor.tokenColorCustomizations.
const fs = require("fs");
const path = require("path");

// What gets coloured, and the editor's name for it
const SCOPES = {
	list: "punctuation.definition.list.begin.markdown",
	heading: "markup.heading.markdown",
	bold: "markup.bold.markdown",
	italic: "markup.italic.markdown",
	code: "markup.inline.raw.string.markdown",
	link: "markup.underline.link.markdown",
	quote: "markup.quote.markdown",
};

// JSON with comments and trailing commas, as theme files are written
function readJsonc(file) {
	const text = fs.readFileSync(file, "utf8");
	let out = "";
	for (let i = 0, quoted = false; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			out += c;
			if (c === "\\") out += text[++i];
			else if (c === '"') quoted = false;
		} else if (c === '"') (quoted = true), (out += c);
		else if (c === "/" && text[i + 1] === "/") while (i < text.length && text[i] !== "\n") i++;
		else if (c === "/" && text[i + 1] === "*") (i = text.indexOf("*/", i + 2) + 1), i || (i = text.length);
		else out += c;
	}
	return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

// A theme file's rules, those it includes first
function rulesOf(file, seen = new Set()) {
	if (seen.has(file) || !fs.existsSync(file)) return [];
	seen.add(file);
	const theme = readJsonc(file);
	const included = theme.include ? rulesOf(path.join(path.dirname(file), theme.include), seen) : [];
	return [...included, ...(Array.isArray(theme.tokenColors) ? theme.tokenColors : [])];
}

// A scope's colour and style: of the rules whose selector is the scope or a
// start of it, the most specific, the later one when two are as specific
function lookUp(rules, scope) {
	let best;
	let bestLength = -1;
	for (const rule of rules) {
		if (!rule.settings) continue;
		const selectors = Array.isArray(rule.scope) ? rule.scope : String(rule.scope || "").split(",");
		for (const selector of selectors.map((s) => s.trim())) {
			if (!selector || selector.includes(" ")) continue;
			const fits = scope === selector || scope.startsWith(selector + ".");
			if (fits && selector.length >= bestLength) (best = rule.settings), (bestLength = selector.length);
		}
	}
	return best && { color: best.foreground, style: best.fontStyle };
}

// { list: { color, style }, heading, ... } for the theme in use, with what
// the theme doesn't say left out
function markdownColours(vscode) {
	const id = vscode.workspace.getConfiguration("workbench").get("colorTheme");
	let rules = [];
	for (const ext of vscode.extensions.all) {
		const themes = (ext.packageJSON.contributes || {}).themes || [];
		const theme = themes.find((t) => (t.id || t.label) === id);
		if (theme) rules = rulesOf(path.join(ext.extensionPath, theme.path));
	}
	const custom = vscode.workspace.getConfiguration("editor").get("tokenColorCustomizations") || {};
	rules = [...rules, ...(custom.textMateRules || []), ...((custom[`[${id}]`] || {}).textMateRules || [])];
	const colours = {};
	for (const [name, scope] of Object.entries(SCOPES)) {
		const found = lookUp(rules, scope);
		if (found && (found.color || found.style)) colours[name] = found;
	}
	return colours;
}

module.exports = { markdownColours, lookUp, readJsonc };
