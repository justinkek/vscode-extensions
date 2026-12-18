// Colours lines of code the way the editor's grammar colouring does, using the
// engine VS Code itself ships (vscode-textmate and vscode-oniguruma, loaded
// from the app), the grammars installed extensions declare, and the active
// colour theme's token colours. Semantic colours from language servers are
// not included: they need the file opened.
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

let engine;
let themeKey;
// Where vscode-textmate packs a token's font style and colour index into its
// number (EncodedTokenAttributes; the package doesn't export them).
const FONT_STYLE_MASK = 0x7800;
const FOREGROUND_MASK = 0xff8000;
const LINE_TIME_LIMIT_MS = 50;
const SLICE_MS = 20;
const BUDGET_MS = 1500;

// Theme and grammar files may contain comments and trailing commas.
function readJson(file) {
	return JSON.parse(
		fs
			.readFileSync(file, "utf8")
			.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "")
			.replace(/,(\s*[}\]])/g, "$1"),
	);
}

async function loadEngine() {
	const modules = path.join(vscode.env.appRoot, "node_modules");
	const oniguruma = require(path.join(modules, "vscode-oniguruma", "release", "main.js"));
	const textmate = require(path.join(modules, "vscode-textmate", "release", "main.js"));
	const wasm = fs.readFileSync(path.join(modules, "vscode-oniguruma", "release", "onig.wasm"));
	await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));

	// Every grammar installed extensions declare: language -> scope, scope ->
	// file, and which grammars inject themselves into which scopes.
	const scopeOfLanguage = new Map();
	const fileOfScope = new Map();
	const injections = new Map();
	for (const ext of vscode.extensions.all) {
		for (const g of (ext.packageJSON.contributes || {}).grammars || []) {
			if (!g.scopeName || !g.path) continue;
			fileOfScope.set(g.scopeName, path.join(ext.extensionPath, g.path));
			if (g.language && !scopeOfLanguage.has(g.language)) scopeOfLanguage.set(g.language, g.scopeName);
			for (const target of g.injectTo || []) injections.set(target, [...(injections.get(target) || []), g.scopeName]);
		}
	}
	const registry = new textmate.Registry({
		onigLib: Promise.resolve({
			createOnigScanner: (sources) => new oniguruma.OnigScanner(sources),
			createOnigString: (s) => new oniguruma.OnigString(s),
		}),
		loadGrammar: async (scope) => {
			const file = fileOfScope.get(scope);
			if (!file) return null;
			return textmate.parseRawGrammar(fs.readFileSync(file, "utf8"), file);
		},
		getInjections: (scope) => injections.get(scope),
	});
	return { textmate, registry, scopeOfLanguage, grammars: new Map() };
}

// The active colour theme's token colours, following "include" chains, plus
// the user's editor.tokenColorCustomizations rules.
function themeSettings() {
	const name = vscode.workspace.getConfiguration("workbench").get("colorTheme");
	let file;
	for (const ext of vscode.extensions.all) {
		const theme = ((ext.packageJSON.contributes || {}).themes || []).find((t) => t.id === name || t.label === name);
		if (theme) {
			file = path.join(ext.extensionPath, theme.path);
			break;
		}
	}
	const rules = [];
	const load = (f) => {
		if (/\.tmTheme$/i.test(f)) {
			const raw = engine.textmate.parseRawGrammar(fs.readFileSync(f, "utf8"), f);
			rules.push(...(raw.settings || []));
			return;
		}
		const data = readJson(f);
		if (data.include) load(path.join(path.dirname(f), data.include));
		if (typeof data.tokenColors === "string") load(path.join(path.dirname(f), data.tokenColors));
		else rules.push(...(data.tokenColors || []));
	};
	if (file) {
		try {
			load(file);
		} catch {
			// An unreadable theme leaves the code uncoloured.
		}
	}
	const custom = vscode.workspace.getConfiguration("editor").get("tokenColorCustomizations") || {};
	rules.push(...(custom.textMateRules || []));
	return { key: `${name}|${JSON.stringify(custom)}`, rules };
}

// Each line's tokens as [{ start, end, color, bold, italic, underline }], or
// undefined for a language without an installed grammar. The lines are
// coloured a few at a time, letting other work run in between, and those left
// once BUDGET_MS has passed are left uncoloured.
async function colourLines(languageId, lines) {
	if (!engine) engine = await loadEngine();
	const theme = themeSettings();
	if (theme.key !== themeKey) {
		const fg = vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.Light ? "#000000" : "#cccccc";
		engine.registry.setTheme({ settings: [{ settings: { foreground: fg } }, ...theme.rules] });
		themeKey = theme.key;
	}
	const scope = engine.scopeOfLanguage.get(languageId);
	if (!scope) return;
	if (!engine.grammars.has(scope)) engine.grammars.set(scope, engine.registry.loadGrammar(scope).catch(() => null));
	const grammar = await engine.grammars.get(scope);
	if (!grammar) return;
	const colours = engine.registry.getColorMap();
	const started = Date.now();
	let slice = started;
	const all = [];
	for (const line of lines) {
		if (Date.now() - started > BUDGET_MS) {
			all.push(undefined);
			continue;
		}
		const { tokens } = grammar.tokenizeLine2(line, engine.textmate.INITIAL, LINE_TIME_LIMIT_MS);
		const out = [];
		for (let i = 0; i < tokens.length; i += 2) {
			const meta = tokens[i + 1];
			const fontStyle = (meta & FONT_STYLE_MASK) >>> 11;
			out.push({
				start: tokens[i],
				end: i + 2 < tokens.length ? tokens[i + 2] : line.length,
				color: colours[(meta & FOREGROUND_MASK) >>> 15],
				italic: !!(fontStyle & 1),
				bold: !!(fontStyle & 2),
				underline: !!(fontStyle & 4),
			});
		}
		all.push(out);
		if (Date.now() - slice > SLICE_MS) {
			await new Promise((resolve) => setImmediate(resolve));
			slice = Date.now();
		}
	}
	return all;
}

module.exports = { colourLines };
