const fs = require("fs");
const path = require("path");
const vscode = require("vscode");
const { codiconRoots } = require("./codicons");
const { colourLines } = require("./colour");
const { search, oldText, OLD_SCHEME } = require("./search");
const { isMarkdown, pageFor } = require("./markdown-preview");
const { inOverlay, useOverlayStore } = require("../shared/overlay");
const { isMarkdownFile } = require("../shared/markdown-file");

const SCHEME = "better-search";
// Files whose outline lists headings or keys rather than code; Cmd+click
// there keeps VS Code's default.
const NO_LINKS = new Set(["markdown", "json", "jsonc", "yaml", "plaintext"]);
// Same as the betterSearch.testFiles default in package.json.
const TEST_FILES = ["**/test/**", "**/tests/**", "**/__tests__/**", "*Test.*", "*Tests.*", "*Spec.*", "*.test.*", "*.spec.*", "test_*.py", "*_test.py", "*_test.go"];
// Same as the betterSearch.importPattern default in package.json.
const IMPORT_PATTERN = "^\\s*(import\\b|from\\s+\\S+\\s+import\\b|using\\s|#\\s*include\\b|use\\s|require\\s*\\()";
// Lines of code shown above and below each reference.
const CONTEXT = 2;
// Files Markdown Diff may open as a rendered page
const renderable = (file) => isMarkdownFile(file) || /\.html?$/i.test(file);

// The results are written in VS Code's search results format ("path:" headers,
// "  12: code" lines), so the built-in Search Editor support colours them and
// makes Cmd+click on a line open it.
function activate(context) {
	useOverlayStore(context).catch(() => {});
	const contents = new Map();
	const matches = new Map();
	const changed = new vscode.EventEmitter();
	const highlight = vscode.window.createTextEditorDecorationType({
		backgroundColor: new vscode.ThemeColor("editor.findMatchHighlightBackground"),
	});

	const decorate = (editor) => {
		const ranges = editor && matches.get(editor.document.uri.toString());
		if (ranges) editor.setDecorations(highlight, ranges);
	};

	// Find in Files, given the helpers it shares with the references view.
	const searchWith = (opts) =>
		search(
			{
				openView,
				previewer,
				previewPane,
				loadIconTheme,
				iconHtml,
				rowsHtml,
				rowText,
				listCss,
				escapeHtml,
				pathHtml,
				isTest,
				languageOf,
				colourLines,
				previewHtml,
			},
			opts,
		);

	context.subscriptions.push(
		highlight,
		vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
			onDidChange: changed.event,
			provideTextDocumentContent: (uri) => contents.get(uri.toString()) || "",
		}),
		vscode.workspace.registerTextDocumentContentProvider(OLD_SCHEME, { provideTextDocumentContent: oldText }),
		vscode.window.onDidChangeVisibleTextEditors((editors) => editors.forEach(decorate)),
		vscode.commands.registerCommand("betterSearch.split", () => split()),
		vscode.commands.registerCommand("betterSearch.search", (args) => searchWith({ copySelection: !!(args && args.copySelection) })),
		vscode.commands.registerCommand("betterSearch.replace", (args) =>
			searchWith({ replace: true, copySelection: !!(args && args.copySelection) }),
		),
		vscode.commands.registerCommand("betterSearch.definitionOrReferences", definitionOrReferences),
		// Cmd+click on a declaration's name: VS Code's own Go to Definition
		// fallback only accepts its built-in commands, so each declaration name
		// is a link that opens the references instead.
		vscode.commands.registerCommand("betterSearch.splitAt", (line, character) => splitAt(line, character)),
		vscode.languages.registerDocumentLinkProvider({ scheme: "file" }, { provideDocumentLinks: declarationLinks }),
		vscode.commands.registerCommand("betterSearch.find", async () => {
			const found = await findReferences();
			if (!found) return;
			const { word, locations } = found;
			const { text, ranges } = await render(word, locations);
			const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${word} references` });
			contents.set(uri.toString(), text);
			matches.set(uri.toString(), ranges);
			changed.fire(uri);
			const doc = await vscode.workspace.openTextDocument(uri);
			await vscode.languages.setTextDocumentLanguage(doc, "search-result");
			decorate(await vscode.window.showTextDocument(doc, { preview: false }));
		}),
	);
}

// A file's lines and language, without opening it in VS Code: opening tells
// the language extensions the file is open, and they may start checking it.
// A file already open in an editor is read from there, so unsaved changes
// show; one that isn't on disk (a class inside a JAR) is opened after all.
// Results are kept for a few seconds, so one search reads each file once, and
// all of them are let go 5 seconds after the last read.
const lineCache = new Map();
let lineCacheTimer;
function clearLineCacheLater() {
	clearTimeout(lineCacheTimer);
	lineCacheTimer = setTimeout(() => lineCache.clear(), 5000);
	if (lineCacheTimer && lineCacheTimer.unref) lineCacheTimer.unref();
}
async function readLines(uri) {
	const key = uri.toString();
	clearLineCacheLater();
	const cached = lineCache.get(key);
	if (cached && Date.now() - cached.at < 5000) return cached.file;
	const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
	let file;
	if (open) file = { lines: open.getText().split(/\r?\n/), languageId: open.languageId };
	else {
		try {
			const text = new TextDecoder("utf-8").decode(await vscode.workspace.fs.readFile(uri));
			file = { lines: text.split(/\r?\n/), languageId: languageOf(uri.path) };
		} catch {
			const doc = await vscode.workspace.openTextDocument(uri);
			file = { lines: doc.getText().split(/\r?\n/), languageId: doc.languageId };
		}
	}
	const now = Date.now();
	for (const [k, v] of lineCache) if (now - v.at >= 5000) lineCache.delete(k);
	lineCache.set(key, { at: now, file });
	return file;
}

// A file's language from its name, using the languages installed extensions
// declare (file names, then the longest matching extension).
let languageMap;
function languageOf(filePath) {
	if (!languageMap) {
		languageMap = { names: new Map(), exts: new Map() };
		for (const ext of vscode.extensions.all) {
			for (const lang of (ext.packageJSON.contributes || {}).languages || []) {
				for (const n of lang.filenames || []) languageMap.names.set(n.toLowerCase(), lang.id);
				for (const e of lang.extensions || []) languageMap.exts.set(e.toLowerCase(), lang.id);
			}
		}
	}
	const name = filePath.split("/").pop().toLowerCase();
	if (languageMap.names.has(name)) return languageMap.names.get(name);
	const parts = name.split(".");
	for (let i = 1; i < parts.length; i++) {
		const id = languageMap.exts.get("." + parts.slice(i).join("."));
		if (id) return id;
	}
	return "plaintext";
}

// References to the word under the cursor (or at `at`, a position in the
// active editor), from whichever extension handles the file's language.
async function findReferences(at) {
	const editor = vscode.window.activeTextEditor;
	if (!editor) return;
	const position = at || editor.selection.active;
	const wordRange = editor.document.getWordRangeAtPosition(position);
	const word = wordRange ? editor.document.getText(wordRange) : "";
	const locations = await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Window, title: `Finding references to ${word}` },
		() => vscode.commands.executeCommand("vscode.executeReferenceProvider", editor.document.uri, position),
	);
	if (!locations || !locations.length) {
		vscode.window.showInformationMessage(`No references to ${word}.`);
		return;
	}
	return { editor, word, locations };
}

// Cmd+G, like IntelliJ's Go to Declaration or Usages: on a usage, go to its
// definition; on the definition itself, show its references.
async function definitionOrReferences() {
	const editor = vscode.window.activeTextEditor;
	if (!editor) return;
	const { document, selection } = editor;
	const found =
		(await vscode.commands.executeCommand("vscode.executeDefinitionProvider", document.uri, selection.active)) || [];
	const onDefinition = found.some((d) => {
		const uri = d.targetUri || d.uri;
		const range = d.targetSelectionRange || d.targetRange || d.range;
		return uri.toString() === document.uri.toString() && range.contains(selection.active);
	});
	if (!found.length || onDefinition) return split();
	return vscode.commands.executeCommand("editor.action.revealDefinition");
}

// A link on every declared name in the file (classes, methods, fields...), as
// reported by the language extension's outline, opening its references.
async function declarationLinks(document) {
	if (NO_LINKS.has(document.languageId)) return [];
	const symbols = (await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", document.uri)) || [];
	const links = [];
	const walk = (list) => {
		for (const s of list) {
			const range = nameRange(document, s);
			if (range) {
				const args = encodeURIComponent(JSON.stringify([range.start.line, range.start.character]));
				const link = new vscode.DocumentLink(range, vscode.Uri.parse(`command:betterSearch.splitAt?${args}`));
				link.tooltip = "Show references";
				links.push(link);
			}
			if (s.children) walk(s.children);
		}
	};
	walk(symbols);
	return links;
}

// Where a symbol's name is written. Some outlines (Code Groovy's) only give
// whole lines and names like "Foo extends Bar", so the first word of the name
// is looked up on the symbol's first line.
function nameRange(document, symbol) {
	const range = symbol.selectionRange || (symbol.location && symbol.location.range);
	if (!range) return;
	if (range.isSingleLine && !range.isEmpty && document.getText(range) === symbol.name) return range;
	const name = (symbol.name.match(/^[A-Za-z_$][\w$]*/) || [])[0];
	if (!name) return;
	const text = document.lineAt(range.start.line).text;
	const match = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).exec(text);
	if (!match) return;
	return new vscode.Range(range.start.line, match.index, range.start.line, match.index + name.length);
}

// Lines shown above and below a location in the preview.
const PREVIEW_AROUND = 200;

// The list and its preview open in VS Code's floating editor overlay (see
// shared/overlay.js). Only one such view at a time; a new one replaces the old.
let openPanel;

async function openView(title, icons) {
	if (openPanel) {
		openPanel.replaced = true;
		openPanel.dispose();
	}
	const originTab = vscode.window.tabGroups.activeTabGroup.activeTab;
	const panel = await inOverlay("betterSearch.split", () =>
		vscode.window.createWebviewPanel(
			"betterSearch.split",
			title,
			{ viewColumn: vscode.ViewColumn.Active },
			{ enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [...(icons ? [vscode.Uri.file(icons.dir)] : []), ...codiconRoots()] },
		),
	);
	panel.originTab = originTab;
	openPanel = panel;
	panel.onDidDispose(() => {
		if (openPanel === panel) openPanel = undefined;
	});
	return panel;
}

// The lines around a location as HTML for the view's preview, coloured like
// the list, with the location's line shaded and the match marked.
async function previewHtml(loc) {
	const file = await readLines(loc.uri);
	const at = loc.range.start.line;
	const from = Math.max(0, at - PREVIEW_AROUND);
	const lines = file.lines.slice(from, at + PREVIEW_AROUND + 1).map((text, k) => {
		if (from + k !== at) return clipLine(text, -1, -1);
		const end = loc.range.end.line === at ? loc.range.end.character : text.length;
		return clipLine(text, loc.range.start.character, end);
	});
	const colour = (vscode.workspace.getConfiguration("betterSearch").get("codeColour") || "grammar") !== "off";
	const tokens = colour
		? await colourLines(
				file.languageId,
				lines.map((l) => l.text),
			).catch(() => undefined)
		: undefined;
	return lines
		.map(({ text, from: start, to }, k) => {
			const n = from + k;
			const hit = n === at;
			const code = codeHtml(text, start, to, tokens && tokens[k]);
			return `<div class="pl${hit ? " hit" : ""}"><span class="pn">${n + 1}</span><span class="pc">${code}</span></div>`;
		})
		.join("");
}

// A Markdown file's preview: Markdown Diff's rendered page of the whole file,
// named by page so the view reuses the one it has, with the match's line
// (counted from 0) to scroll to and the text it matched to mark. The page's
// HTML is left out when the view was last sent that page. Undefined for any
// other file, or without Markdown Diff
async function markdownPreview(loc, sentPage) {
	const file = await readLines(loc.uri);
	if (!isMarkdown(loc.uri.path, file.languageId)) return undefined;
	const page = pageFor(loc.uri.toString(), file.lines.join("\n"), () => vscode.commands.executeCommand("markdownDiff.previewPage", loc.uri));
	const html = await page.html.catch(() => undefined);
	if (typeof html !== "string") return undefined;
	const at = loc.range.start.line;
	const text = file.lines[at] || "";
	const match = loc.range.end.line === at ? text.slice(loc.range.start.character, loc.range.end.character) : "";
	return { markdown: { page: page.id, line: at, match }, ...(page.id === sentPage ? {} : { html }) };
}

// Shows the list's locations in the view's own preview. Enter opens a
// location in the editor behind the overlay and closes the overlay; Escape
// just closes it.
function previewer(panel, origin) {
	let locations = [];
	let leaving = false;
	let shown = 0;
	// The Markdown page the view holds, which it keeps while showing other files
	let sentPage;
	const showWith = async (make, label) => {
		const id = ++shown;
		const message = await make(sentPage);
		if (id !== shown || leaving) return;
		if (message.markdown) sentPage = message.markdown.page;
		panel.webview.postMessage({ type: "preview", ...message, path: label });
	};
	const show = async (i, preview) => {
		const loc = locations[i];
		if (!loc) return;
		if (preview)
			return showWith(async (sent) => (await markdownPreview(loc, sent)) || { html: await previewHtml(loc) }, vscode.workspace.asRelativePath(loc.uri));
		// A page Markdown Diff can render opens as the File Explorer opens it,
		// at the match's line; without Markdown Diff, as text
		if (renderable(loc.uri.path)) {
			const opened = await Promise.resolve(
				vscode.commands.executeCommand("markdownDiff.openAt", loc.uri, loc.range.start.line + 1, vscode.ViewColumn.Active),
			).then(
				() => true,
				() => false,
			);
			if (opened) return;
		}
		await vscode.window.showTextDocument(loc.uri, { selection: loc.range, viewColumn: vscode.ViewColumn.Active, preview: false });
	};
	const leave = async (then) => {
		if (leaving) return;
		leaving = true;
		panel.dispose();
		await then();
	};
	const goBack = () => leave(async () => origin && returnTo(origin, panel.originTab));
	// Closing the overlay (Cmd+W, its x) is the same as Escape.
	panel.onDidDispose(() => (leaving = true));
	return {
		setLocations: (list) => (locations = list),
		show,
		leave,
		showWith,
		goBack,
		leaving: () => leaving,
		handle(msg) {
			if (msg.type === "preview") show(msg.index, true);
			// Enter on a row of the search before, while the next one runs, has
			// nothing to open yet
			if (msg.type === "open" && locations[msg.index]) leave(() => show(msg.index, false));
			if (msg.type === "close") goBack();
		},
	};
}

async function returnTo(origin, tab) {
	const { document, selection, viewColumn } = origin;
	const top = (origin.visibleRanges || [])[0];
	const diff = tab && tab.input instanceof vscode.TabInputTextDiff && tab.input;
	let editor;
	if (diff) {
		await vscode.commands.executeCommand("vscode.diff", diff.original, diff.modified, tab.label, { viewColumn: tab.group.viewColumn, preview: tab.isPreview });
		const left = document.uri.toString() === diff.original.toString();
		await vscode.commands.executeCommand(left ? "workbench.action.compareEditor.focusSecondarySide" : "workbench.action.compareEditor.focusPrimarySide");
		editor = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === document.uri.toString() && e.viewColumn === tab.group.viewColumn);
		if (editor) editor.selection = selection;
	} else editor = await vscode.window.showTextDocument(document, { selection, viewColumn });
	if (editor && top) editor.revealRange(top, vscode.TextEditorRevealType.AtTop);
}

// The usages of the name at `position`, read and sorted. `stop` says to give
// up once the references are in, as when the view was closed meanwhile.
async function usagesOf(origin, position, word, config, stop = () => false) {
	const found = await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Window, title: `Finding references to ${word}` },
		() => vscode.commands.executeCommand("vscode.executeReferenceProvider", origin.document.uri, position),
	);
	if (stop()) return { stopped: true };
	// The reference you started from (usually the declaration) is left out,
	// like IntelliJ's usages, unless betterSearch.includeDeclaration is on.
	const here = origin.document.uri.toString();
	const locations = config.get("includeDeclaration")
		? found || []
		: (found || []).filter((loc) => !(loc.uri.toString() === here && loc.range.contains(position)));
	if (!locations.length) return { none: true };
	const all = [...locations].sort(
		(a, b) =>
			vscode.workspace.asRelativePath(a.uri).localeCompare(vscode.workspace.asRelativePath(b.uri)) ||
			a.range.start.line - b.range.start.line ||
			a.range.start.character - b.range.start.character,
	);

	// Each file is read once, several at a time: betterSearch.parallelReads
	// files at once, or all of them when it's 0.
	const uris = [...new Map(all.map((loc) => [loc.uri.toString(), loc.uri])).values()];
	// A file that can't be read, such as one deleted since the language
	// extension indexed it, has its references left out
	const read = await mapLimit(uris, config.get("parallelReads") || 0, (uri) => readLines(uri).catch(() => undefined));
	const files = new Map(uris.map((uri, i) => [uri.toString(), read[i]]));
	if (stop()) return { stopped: true };
	const readable = all.filter((loc) => files.get(loc.uri.toString()));
	if (!readable.length) return { unreadable: true };
	const lineOf = (loc) => files.get(loc.uri.toString()).lines[loc.range.start.line] || "";

	// Import lines are left out unless betterSearch.showImports is on. VS Code
	// reads an extension's setting defaults only when it starts, so a missing
	// setting falls back to the same pattern here instead of to an empty one,
	// which would match every line.
	const importLine = new RegExp(config.get("importPattern") || IMPORT_PATTERN);
	let sorted = config.get("showImports") ? readable : readable.filter((loc) => !importLine.test(lineOf(loc)));
	let imports = readable.length - sorted.length;
	// When every reference is an import, list them rather than nothing.
	if (!sorted.length) {
		sorted = readable;
		imports = 0;
	}
	return { sorted, imports, files, lineOf };
}

// Opens one usage in the editor you started from. The overlay's column is
// never used, so the file can't open inside an overlay that is closing.
async function openUsage(origin, loc) {
	const column = origin.viewColumn || vscode.ViewColumn.Active;
	if (renderable(loc.uri.path)) {
		const opened = await Promise.resolve(vscode.commands.executeCommand("markdownDiff.openAt", loc.uri, loc.range.start.line + 1, column)).then(
			() => true,
			() => false,
		);
		if (opened) return;
	}
	await vscode.window.showTextDocument(loc.uri, { selection: loc.range, viewColumn: column, preview: false });
}

// Cmd+click on a declaration's name. VS Code runs its own Go to Definition
// for the same click, which reveals the declaration and focuses its editor,
// closing an overlay opened before it. So the usages are found first: one
// opens straight away, none says so, and the view opens only to list several.
async function splitAt(line, character) {
	const origin = vscode.window.activeTextEditor;
	if (!origin) return;
	const position = new vscode.Position(line, character);
	const wordRange = origin.document.getWordRangeAtPosition(position);
	const word = wordRange ? origin.document.getText(wordRange) : "";
	const found = await usagesOf(origin, position, word, vscode.workspace.getConfiguration("betterSearch"));
	if (found.none) return void vscode.window.showInformationMessage(`No usages of ${word}.`);
	if (found.unreadable) return void vscode.window.showErrorMessage(`The files with references to ${word} couldn't be read.`);
	if (found.sorted.length === 1) return openUsage(origin, found.sorted[0]);
	return split(position, found);
}

async function split(at, ready) {
	const origin = vscode.window.activeTextEditor;
	if (!origin) return;
	const position = at || origin.selection.active;
	const wordRange = origin.document.getWordRangeAtPosition(position);
	const word = wordRange ? origin.document.getText(wordRange) : "";
	const config = vscode.workspace.getConfiguration("betterSearch");

	// The view opens straight away, saying it's searching, and fills in once
	// the language extension has answered and the lines are read.
	const icons = loadIconTheme();
	const panel = await openView(`References: ${word}`, icons);
	if (!ready) panel.webview.html = loadingHtml(word);
	const view = previewer(panel, origin);
	panel.webview.onDidReceiveMessage((msg) => view.handle(msg));

	const found = ready || (await usagesOf(origin, position, word, config, () => view.leaving()));
	if (found.stopped || view.leaving()) return;
	if (found.none) {
		view.goBack();
		vscode.window.showInformationMessage(`No usages of ${word}.`);
		return;
	}
	if (found.unreadable) {
		view.goBack();
		vscode.window.showErrorMessage(`The files with references to ${word} couldn't be read.`);
		return;
	}
	const { sorted, imports, files, lineOf } = found;
	// Only one: straight to it, in the editor you started from, as IntelliJ does
	if (sorted.length === 1) return view.leave(() => openUsage(origin, sorted[0]));
	const rows = sorted.map((loc) => {
		const text = lineOf(loc);
		const end = loc.range.end.line === loc.range.start.line ? loc.range.end.character : text.length;
		const path = vscode.workspace.asRelativePath(loc.uri);
		return {
			path,
			line: loc.range.start.line + 1,
			...rowText(text, loc.range.start.character, end),
			test: isTest(path),
			languageId: files.get(loc.uri.toString()).languageId,
		};
	});
	// Code coloured like the editor's grammar colouring, unless
	// betterSearch.codeColour is "off".
	if ((config.get("codeColour") || "grammar") !== "off") {
		const byLanguage = new Map();
		for (const r of rows) {
			if (!byLanguage.has(r.languageId)) byLanguage.set(r.languageId, []);
			byLanguage.get(r.languageId).push(r);
		}
		for (const [languageId, list] of byLanguage) {
			const tokens = await colourLines(
				languageId,
				list.map((r) => r.text),
			).catch(() => undefined);
			if (tokens) list.forEach((r, i) => (r.tokens = tokens[i]));
		}
		if (view.leaving()) return;
	}
	view.setLocations(sorted);
	panel.webview.html = splitHtml(word, rows, icons && iconHtml(icons, panel.webview), imports);
	view.show(0, true);
}

// Runs fn on every item, at most `limit` at once (all at once when 0), and
// returns the results in the items' order.
async function mapLimit(items, limit, fn) {
	const results = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			results[i] = await fn(items[i]);
		}
	};
	const workers = Math.min(limit > 0 ? limit : items.length, items.length);
	await Promise.all(Array.from({ length: workers }, worker));
	return results;
}

function loadingHtml(word) {
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body { margin: 0; padding: 6px 12px; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-descriptionForeground); }
</style></head><body>Finding references to <b>${escapeHtml(word)}</b>…
<script>
const vscode = acquireVsCodeApi();
document.addEventListener("keydown", (e) => { if (e.key === "Escape") vscode.postMessage({ type: "close" }); });
</script></body></html>`;
}

// A row's code as HTML: each coloured token in its theme colour and style,
// and the reference itself marked. Without tokens the code stays plain.
function codeHtml(text, from, to, tokens, replacement) {
	const spans = tokens || [{ start: 0, end: text.length }];
	const cuts = new Set([0, text.length, from, to]);
	for (const s of spans) cuts.add(s.start).add(s.end);
	const points = [...cuts].filter((n) => n >= 0 && n <= text.length).sort((a, b) => a - b);
	let html = "";
	let next = 0;
	for (let i = 0; i < points.length - 1; i++) {
		const [start, end] = [points[i], points[i + 1]];
		if (start === end) continue;
		while (next < spans.length && spans[next].end <= start) next++;
		const s = next < spans.length && spans[next].start <= start ? spans[next] : {};
		const style = [
			s.color ? `color: ${s.color}` : "",
			s.bold ? "font-weight: bold" : "",
			s.italic ? "font-style: italic" : "",
			s.underline ? "text-decoration: underline" : "",
		]
			.filter(Boolean)
			.join("; ");
		const piece = escapeHtml(text.slice(start, end));
		const span = style ? `<span style="${style}">${piece}</span>` : piece;
		const inMatch = start >= from && end <= to;
		html += inMatch ? `<mark>${replacement === undefined ? span : `<del>${span}</del>`}</mark>` : span;
		// A replacement shows right after the text it replaces.
		if (replacement !== undefined && end === to) html += `<ins>${escapeHtml(replacement)}</ins>`;
	}
	return html;
}

const LONGEST_LINE = 400;
const BEFORE_MATCH = 100;

function clipLine(text, from, to) {
	if (text.length <= LONGEST_LINE) return { text, from, to };
	const start = Math.max(0, Math.min(Math.max(from, 0) - BEFORE_MATCH, text.length - LONGEST_LINE));
	const end = start + LONGEST_LINE;
	const head = start > 0 ? "…" : "";
	const tail = end < text.length ? "…" : "";
	const shift = start - head.length;
	const at = (n) => (n < 0 ? n : Math.min(Math.max(n - shift, head.length), head.length + LONGEST_LINE));
	return { text: head + text.slice(start, end) + tail, from: at(from), to: at(to) };
}

function rowText(text, from, to) {
	const clipped = clipLine(text, from, to);
	const indent = clipped.text.length - clipped.text.trimStart().length;
	return { text: clipped.text.trim(), from: clipped.from - indent, to: clipped.to - indent };
}

function escapeHtml(s) {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Whether a workspace-relative path is a test file, by the betterSearch.testFiles
// patterns: "**" spans folders, "*" and "?" stay within one name, and a
// pattern without "/" is matched against the file name only.
function isTest(relativePath) {
	const patterns = vscode.workspace.getConfiguration("betterSearch").get("testFiles") || TEST_FILES;
	const name = relativePath.split("/").pop();
	return patterns.some((pattern) => globToRegExp(pattern).test(pattern.includes("/") ? relativePath : name));
}

function globToRegExp(glob) {
	let re = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*" && glob[i + 1] === "*") {
			re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
			i += glob[i + 2] === "/" ? 2 : 1;
		} else if (c === "*") re += "[^/]*";
		else if (c === "?") re += "[^/]";
		else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${re}$`);
}

// The file icon theme you use (workbench.iconTheme), read from the extension
// that provides it, so rows show the same icons as the Explorer. Extension
// panels can't ask VS Code for a file's icon. Kept until the theme changes.
let iconCache;
function loadIconTheme() {
	const id = vscode.workspace.getConfiguration("workbench").get("iconTheme");
	const kind = vscode.window.activeColorTheme.kind;
	if (iconCache && iconCache.id === id && iconCache.kind === kind) return iconCache.theme;
	let theme;
	for (const ext of vscode.extensions.all) {
		const entry = ((ext.packageJSON.contributes || {}).iconThemes || []).find((t) => t.id === id);
		if (!entry) continue;
		try {
			const file = path.join(ext.extensionPath, entry.path);
			// Theme files may contain comments and trailing commas.
			const json = fs
				.readFileSync(file, "utf8")
				.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "")
				.replace(/,(\s*[}\]])/g, "$1");
			const data = JSON.parse(json);
			const light = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
			const pick = (key) => ({ ...data[key], ...(light && data.light ? data.light[key] : {}) });
			theme = {
				dir: path.dirname(file),
				defs: data.iconDefinitions || {},
				fonts: data.fonts || [],
				file: (light && data.light && data.light.file) || data.file,
				fileNames: pick("fileNames"),
				fileExtensions: pick("fileExtensions"),
				languageIds: pick("languageIds"),
			};
		} catch {
			theme = undefined;
		}
		break;
	}
	iconCache = { id, kind, theme };
	return theme;
}

// VS Code's order: the full file name, then each extension from the longest
// ("spec.ts") to the shortest ("ts"), then the language, then the default.
function iconFor(theme, relativePath, languageId) {
	const name = relativePath.split("/").pop().toLowerCase();
	if (theme.fileNames[name]) return theme.fileNames[name];
	const parts = name.split(".");
	for (let i = 1; i < parts.length; i++) {
		const id = theme.fileExtensions[parts.slice(i).join(".")];
		if (id) return id;
	}
	return theme.languageIds[languageId] || theme.file;
}

// The theme's fonts as CSS, and a function giving a row's icon as HTML: a
// font character in its colour, or an image.
function iconHtml(theme, webview) {
	const uri = (p) => webview.asWebviewUri(vscode.Uri.file(path.join(theme.dir, p)));
	const css = theme.fonts
		.map(
			(f) =>
				`@font-face { font-family: "icon-${f.id}"; src: ${f.src.map((s) => `url("${uri(s.path)}") format("${s.format}")`).join(", ")}; font-weight: ${f.weight || "normal"}; font-style: ${f.style || "normal"}; }\n.font-${f.id} { font-family: "icon-${f.id}"; font-size: ${f.size || "100%"}; line-height: 1; }`,
		)
		.join("\n");
	const defaultFont = theme.fonts[0] && theme.fonts[0].id;
	const icon = (relativePath, languageId) => {
		const def = theme.defs[iconFor(theme, relativePath, languageId)];
		if (!def) return `<span class="icon"></span>`;
		if (def.iconPath) return `<img class="icon" src="${uri(def.iconPath)}">`;
		const code = parseInt(String(def.fontCharacter || "").replace(/^\\/, ""), 16);
		if (!code) return `<span class="icon"></span>`;
		const color = def.fontColor ? ` style="color: ${def.fontColor}"` : "";
		return `<span class="icon font-${def.fontId || defaultFont}"${color}>&#x${code.toString(16)};</span>`;
	};
	return { css, icon };
}

// "src/main/groovy/shop/File.groovy" -> "src/.../File.groovy", so every row's
// file column stays short; the preview's breadcrumbs show the full path.
function shortPath(p) {
	const parts = p.split("/");
	return parts.length > 2 ? `${parts[0]}/.../${parts[parts.length - 1]}` : p;
}

// A file cell's path, in full and shortened: the page shows the short one
// only when the full one would take more than 40% of the list's width.
function pathHtml(p) {
	const short = shortPath(p);
	return short === p
		? escapeHtml(p)
		: `<span class="path-full">${escapeHtml(p)}</span><span class="path-short">${escapeHtml(short)}</span>`;
}

// One table row per reference: file, line, code. Rows stay in file order, and
// the first row of each file has a line above it. Rows added under others
// number on from base, and a file the rows above end in gets no second line.
function rowsHtml(rows, icons, base = 0, after, kind) {
	let file = after;
	return rows
		.map((r, i) => {
			const first = r.path !== file;
			file = r.path;
			const code = codeHtml(r.text, r.from, r.to, r.tokens, r.replacement);
			return `<tr class="row${kind ? ` ${kind}` : ""}${first ? " first" : ""}${r.test ? " test" : ""}" data-i="${base + i}" data-search="${escapeHtml((r.path + " " + r.text).toLowerCase()).replace(/"/g, "&quot;")}"><td class="file">${icons ? icons.icon(r.path, r.languageId) : ""}${pathHtml(r.path)}</td><td class="num">${r.line}</td><td class="code">${code}</td></tr>`;
		})
		.join("");
}

// The preview below the list: the selected location's file path, then its
// lines with the location's line scrolled to the middle. Cmd+clicking the
// preview opens the location, like Enter; double and triple clicks select a
// word or line, and a Cmd+click that ends a selection keeps it. A Markdown
// file shows instead in a frame holding Markdown Diff's rendered page of it
// (see markdown-preview.js), kept while other files show, so moving back to
// the same page only scrolls it.
function previewPane() {
	return `<section id="preview"><div id="previewPath"></div><div id="previewBody"></div><iframe id="previewPage" title="Rendered preview" hidden></iframe></section>
<script>
(() => {
	const api = window.betterSearchApi;
	const body = document.getElementById("previewBody");
	const frame = document.getElementById("previewPage");
	window.addEventListener("message", ({ data }) => {
		if (data.type !== "preview") return;
		document.getElementById("previewPath").textContent = data.path;
		if (data.markdown) return showMarkdown(data.html, data.markdown);
		frame.hidden = true;
		body.hidden = false;
		body.innerHTML = data.html;
		const hit = body.querySelector(".hit");
		if (hit) body.scrollTop = hit.offsetTop - body.clientHeight / 2;
	});
	// The page the frame holds, whether it has loaded, and the match to show
	// once it has
	let framePage;
	let frameReady = false;
	let wanted;
	const reveal = () =>
		frameReady && wanted && frame.contentWindow.postMessage({ type: "reveal", line: wanted.line + 1, side: wanted.side || "right", match: wanted.match }, "*");
	// The page as this view's own page is styled: its theme's colours, VS
	// Code's own rules for a webview page and the theme's class, which a frame
	// doesn't take from the page around it
	function framed(html) {
		const vars = (document.documentElement.getAttribute("style") || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;");
		const defaults = document.getElementById("_defaultStyles");
		return html
			.replace('<html style="', '<html style="' + vars + "; ")
			.replace("<head>", "<head>" + (defaults ? "<style>" + defaults.textContent + "</style>" : ""))
			.replace('<body class="vscode-body', '<body class="' + document.body.className + " vscode-body");
	}
	function showMarkdown(html, { page, line, match, side }) {
		body.hidden = true;
		body.innerHTML = "";
		frame.hidden = false;
		wanted = { line, match, side };
		if (html !== undefined && page !== framePage) {
			framePage = page;
			frameReady = false;
			frame.srcdoc = framed(html);
			return;
		}
		reveal();
	}
	frame.addEventListener("load", () => {
		frameReady = true;
		const doc = frame.contentDocument;
		// Cmd+click opens the match, as on the lines; keys the page leaves
		// alone go to the list, so the arrows still move through it
		doc.addEventListener("click", (e) => {
			if (!e.metaKey || !doc.getSelection().isCollapsed) return;
			api.postMessage({ type: "open", index: api.active() });
		});
		frame.contentWindow.addEventListener("keydown", (e) => {
			if (e.defaultPrevented || (e.target.closest && e.target.closest("input, textarea"))) return;
			const copy = new KeyboardEvent("keydown", e);
			copy.preventDefault = () => e.preventDefault();
			document.dispatchEvent(copy);
		});
		reveal();
	});
	body.addEventListener("click", (e) => {
		if (!e.metaKey || !document.getSelection().isCollapsed) return;
		api.postMessage({ type: "open", index: api.active() });
	});
	const fitPaths = () => {
		const cells = [...document.querySelectorAll("td.file")].filter((c) => c.querySelector(".path-full"));
		cells.forEach((c) => c.classList.remove("narrow"));
		const room = document.body.clientWidth * 0.4;
		cells.filter((c) => c.querySelector(".path-full").offsetWidth > room).forEach((c) => c.classList.add("narrow"));
	};
	new MutationObserver(fitPaths).observe(document.querySelector("main"), { childList: true, subtree: true });
	window.addEventListener("resize", fitPaths);
	fitPaths();
})();
</script>`;
}

// Styles shared by the references and search views.
function listCss(icons) {
	return `html, body { height: 100%; }
body { margin: 0; display: flex; flex-direction: column; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); }
main { flex: 0 0 35%; }
#preview { flex: 1; display: flex; flex-direction: column; min-height: 0; border-top: 1px solid var(--vscode-panel-border); }
#previewPath { padding: 3px 12px; color: var(--vscode-descriptionForeground); border-bottom: 1px solid var(--vscode-panel-border); }
#previewBody { flex: 1; overflow: auto; position: relative; background: var(--vscode-editor-background); font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); line-height: 1.5; tab-size: 4; }
#previewPage { flex: 1; display: block; width: 100%; min-height: 0; border: 0; background: var(--vscode-editor-background); }
#previewPage[hidden], #previewBody[hidden] { display: none; }
.pl { white-space: pre; }
.pl.hit { background: var(--vscode-editor-rangeHighlightBackground); }
.pn { display: inline-block; min-width: 5ch; padding-right: 2ch; text-align: right; color: var(--vscode-editorLineNumber-foreground); user-select: none; }
header { display: flex; gap: 12px; align-items: center; padding: 6px 12px; border-bottom: 1px solid var(--vscode-panel-border); }
header b { white-space: nowrap; }
input { flex: 1; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); padding: 3px 6px; outline: none; }
input:focus { border-color: var(--vscode-focusBorder); }
main { overflow: auto; }
table { border-collapse: collapse; width: 100%; }
td { padding: 1px 12px 1px 0; white-space: pre; }
td:first-child { padding-left: 12px; }
.row { cursor: pointer; }
.row.first td { border-top: 1px solid var(--vscode-panel-border); }
.row.test, .row.test .num { color: var(--vscode-list-deemphasizedForeground); }
.row:hover { background: var(--vscode-list-hoverBackground); }
.row.active { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); outline: 1px solid var(--vscode-list-focusOutline, transparent); outline-offset: -1px; }
body.unfocused .row.active { background: var(--vscode-list-inactiveSelectionBackground); color: var(--vscode-list-inactiveSelectionForeground, inherit); outline: none; }
.file { width: 1px; }
.path-short, .file.narrow .path-full { display: none; }
.file.narrow .path-short { display: inline; }
.num { width: 1px; text-align: right; color: var(--vscode-editorLineNumber-foreground); }
.row.active .num, .row.active.test { color: inherit; }
.code { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
mark { background: var(--vscode-editor-findMatchHighlightBackground); color: inherit; font-weight: 600; outline: 1px solid var(--vscode-editor-findMatchHighlightBorder, transparent); }
.hidden { display: none; }
${icons ? icons.css : ""}
.icon { display: inline-block; width: 16px; margin-right: 6px; text-align: center; vertical-align: middle; }
img.icon { height: 16px; }
del { text-decoration: line-through; background: var(--vscode-diffEditor-removedTextBackground); }
ins { text-decoration: none; background: var(--vscode-diffEditor-insertedTextBackground); }
`;
}

// The references view.
function splitHtml(word, rows, icons, imports) {
	const items = rowsHtml(rows, icons);
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
${listCss(icons)}
.hidden-count { color: var(--vscode-descriptionForeground); white-space: nowrap; }
</style></head><body>
<header><b>${rows.length} ${rows.length === 1 ? "reference" : "references"} to ${escapeHtml(word)}</b>${imports ? `<span class="hidden-count">${imports} ${imports === 1 ? "import" : "imports"} hidden</span>` : ""}<input id="filter" placeholder="Filter by file or code"></header>
<main><table>${items}</table></main>
<script>
const vscode = acquireVsCodeApi();
window.betterSearchApi = { postMessage: (m) => vscode.postMessage(m), active: () => active };
const rows = [...document.querySelectorAll(".row")];
const filter = document.getElementById("filter");
let active = 0;
const visible = () => rows.filter((r) => !r.classList.contains("hidden"));
function select(row, preview = true) {
	if (!row) return;
	rows.forEach((r) => r.classList.remove("active"));
	row.classList.add("active");
	row.scrollIntoView({ block: "nearest" });
	active = Number(row.dataset.i);
	if (preview) vscode.postMessage({ type: "preview", index: active });
}
rows.forEach((r) => {
	r.addEventListener("click", () => select(r));
	r.addEventListener("dblclick", () => vscode.postMessage({ type: "open", index: Number(r.dataset.i) }));
});
filter.addEventListener("input", () => {
	const q = filter.value.toLowerCase();
	rows.forEach((r) => r.classList.toggle("hidden", !r.dataset.search.includes(q)));
	if (!visible().includes(rows[active])) select(visible()[0]);
});
document.addEventListener("keydown", (e) => {
	const list = visible();
	const at = list.indexOf(rows[active]);
	if (e.key === "ArrowDown") { e.preventDefault(); select(list[Math.min(at + 1, list.length - 1)]); }
	else if (e.key === "ArrowUp") { e.preventDefault(); select(list[Math.max(at - 1, 0)]); }
	else if (e.key === "Enter") { e.preventDefault(); if (at >= 0) vscode.postMessage({ type: "open", index: active }); }
	else if (e.key === "Escape") { e.preventDefault(); vscode.postMessage({ type: "close" }); }
});
// The selection turns to its unfocused colour while the preview has focus.
window.addEventListener("blur", () => document.body.classList.add("unfocused"));
window.addEventListener("focus", () => document.body.classList.remove("unfocused"));
select(rows[0], false);
filter.focus();
</script>${previewPane()}</body></html>`;
}

// Groups references by file, in path order, and prints each with CONTEXT
// lines around it. Nearby references share one block. Also returns where each
// reference sits in the printed text, for highlighting.
async function render(word, locations) {
	const byFile = new Map();
	for (const loc of locations) {
		const key = loc.uri.toString();
		if (!byFile.has(key)) byFile.set(key, { uri: loc.uri, ranges: [] });
		byFile.get(key).ranges.push(loc.range);
	}
	const files = [...byFile.values()].sort((a, b) =>
		vscode.workspace.asRelativePath(a.uri).localeCompare(vscode.workspace.asRelativePath(b.uri)),
	);

	const lines = [`# Query: ${word}`, "", `${locations.length} references - ${files.length} files`, ""];
	const ranges = [];
	for (const { uri, ranges: refs } of files) {
		const file = await readLines(uri);
		refs.sort((a, b) => a.start.line - b.start.line || a.start.character - b.start.character);
		const onLine = new Map();
		for (const r of refs) onLine.set(r.start.line, [...(onLine.get(r.start.line) || []), r]);

		// Blocks of line numbers to print, merged where their context overlaps.
		const blocks = [];
		for (const line of onLine.keys()) {
			const from = Math.max(0, line - CONTEXT);
			const to = Math.min(file.lines.length - 1, line + CONTEXT);
			const last = blocks[blocks.length - 1];
			if (last && from <= last.to + 1) last.to = Math.max(last.to, to);
			else blocks.push({ from, to });
		}

		lines.push(`${vscode.workspace.asRelativePath(uri, false)}:`);
		const width = String(blocks[blocks.length - 1].to + 1).length;
		blocks.forEach((block, i) => {
			if (i > 0) lines.push("");
			for (let n = block.from; n <= block.to; n++) {
				const hits = onLine.get(n);
				const prefix = `  ${String(n + 1).padStart(width)}${hits ? ": " : "  "}`;
				for (const r of hits || []) {
					const end = r.end.line === n ? r.end.character : file.lines[n].length;
					ranges.push(
						new vscode.Range(lines.length, prefix.length + r.start.character, lines.length, prefix.length + end),
					);
				}
				lines.push(prefix + file.lines[n]);
			}
		});
		lines.push("");
	}
	return { text: lines.join("\n"), ranges };
}

module.exports = { activate, readLines, lineCache };
