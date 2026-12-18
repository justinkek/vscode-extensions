// The rendered diff's page: side by side or inline, each block with its line
// numbers, the changes' marks on its own scroll bar, the heading you're under
// pinned at the top, and the pull request's comments under the blocks they're
// on. Cmd+clicking a block opens its file at that line; double and triple
// clicks select words and lines as usual. Cmd+F opens its find box.
const { FIND_CSS, findBoxHtml } = require("../shared/find-box");
const { TIP_CSS, TIP_SCRIPT } = require("../shared/tooltip");
const { commentBoxScript, colourRules, COMMENT_BOX_CSS } = require("../shared/comment-box");
const crypto = require("crypto");
const { escapeHtml, threadHtml, age, ATTACH_BUTTON, SUGGEST_BUTTON, WRITE_TABS, PREVIEW } = require("../shared/review/thread-html");
// What a new comment's box is made of, as a code file's comment box has it:
// Refresh, Collapse All and Delete in its title, and Attach File and Suggest
// Change among its buttons
function newBoxParts(glyphs) {
	const tool = (cls, name, title, text) => `<button class="icon ${cls}" title="${title}" aria-label="${title}">${glyphs.icon(name, text)}</button>`;
	return {
		tools: tool("refresh", "refresh", "Refresh", "↻") + tool("collapse-all", "collapse-all", "Collapse All Comments", "⊟") + tool("cancel", "trash", "Delete", "×"),
		attach: ATTACH_BUTTON,
		suggest: SUGGEST_BUTTON,
		tabs: WRITE_TABS,
		preview: PREVIEW,
	};
}

// "235" or "235-238"
const linesLabel = (range) =>
	range ? (range.start === range.end ? `${range.start}` : `${range.start}-${range.end}`) : "";

// Long runs of unchanged blocks in a diff fold behind a bar that shows them:
// each run's blocks but the one next to a change, when that hides two or
// more. Each row's fold number, or undefined when it shows.
function folds(rows) {
	const fold = [];
	let k = 0;
	for (let i = 0; i < rows.length;) {
		if (rows[i].kind !== "same") {
			i++;
			continue;
		}
		let j = i;
		while (j < rows.length && rows[j].kind === "same") j++;
		const from = i === 0 ? 0 : i + 1;
		const to = j === rows.length ? j : j - 1;
		if (to - from >= 2) {
			for (let n = from; n < to; n++) fold[n] = k;
			k++;
		}
		i = j;
	}
	return fold;
}

// The bar a block's side shows in the margin, as the editor's gutter marks a
// changed line: "removed" on a side with words or lines taken out, "added" on
// one with words or lines put in, and inline "modified" for a block with both.
// A block changed in a way no mark shows counts as both. A side with no words
// of its own marked, in a block whose other side has words taken out or put
// in, is "modified": its line changed, as the editor marks a changed line on
// both sides.
const REMOVAL = /<del[\s>]|\sclass="(?:[^"]*\s)?(?:item-)?removed[\s"]/;
const ADDITION = /<ins[\s>]|\sclass="(?:[^"]*\s)?(?:item-)?added[\s"]/;
function changeOf(row, side) {
	if (row.kind === "same" || row.kind === undefined) return "";
	let removes = row.kind === "removed" || row.kind === "replaced";
	let adds = row.kind === "added" || row.kind === "replaced";
	if (row.kind === "changed") {
		removes = REMOVAL.test(row.left || row.inline || "");
		adds = ADDITION.test(row.right || row.inline || "");
		if (!removes && !adds) removes = adds = true;
	}
	const reworded = (html) => row.kind === "changed" && /<(?:del|ins)[\s>]/.test(html || "");
	if (side === "left") return removes ? "removed" : reworded(row.right) ? "modified" : "";
	if (side === "right") return adds ? "added" : reworded(row.left) ? "modified" : "";
	return removes && adds ? "modified" : removes ? "removed" : adds ? "added" : "";
}

// An HTML file's page: the file in a frame on the left, run as a browser
// runs it but kept apart from the page, the marks over it showing which
// element each thread is on, and the threads in a column on the right, each
// at the height of its element. Each row is a place a thread can go, shown
// only once it holds one
function frameHtml(frame, rows) {
	const place = (row, i) =>
		`<div class="part same" data-row="${i}" data-side="inline" data-comment-side="right" data-line="${row.after.start}"><div class="lines">${linesLabel(row.after)}</div><div class="threads"></div></div>`;
	return (
		`<div id="html-view"><div id="frame-box"><iframe id="frame" src="${escapeHtml(frame.url)}" title="The page" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"></iframe>` +
		`<div id="marks"></div><div id="frame-target" hidden></div><button id="frame-add" class="add" hidden title="Comment on this element" aria-label="Comment on this element">+</button></div>` +
		`<div id="column"><div id="column-head"><div class="title">Comments<span class="count"></span></div><div class="hint">Hover an element on the page and click + to comment.</div></div><div id="inline">${rows.map(place).join("\n")}</div><div id="column-scroll" tabindex="-1" aria-hidden="true"><div></div></div></div><svg id="links" aria-hidden="true"></svg><div id="column-resize" role="separator" aria-orientation="vertical" aria-label="Resize the comments column" title="Drag to resize the comments. Double-click to reset" tabindex="0"></div></div><div id="sides"></div>`
	);
}
// The HTML page's own layout: the frame and the column fill the window, and
// only rows holding a thread or a new comment show
const FRAME_CSS = `
body.html-page { margin: 0; padding: 0; overflow: hidden; --column: clamp(220px, var(--column-width, 360px), 60vw); }
#html-view { position: fixed; inset: 0; display: grid; grid-template-columns: minmax(0, 1fr) var(--column); }
#column-resize { position: fixed; top: 0; bottom: 0; right: calc(var(--column) - 3px); width: 6px; z-index: 6; cursor: col-resize; touch-action: none; }
#column-resize:hover, #column-resize:focus-visible, #column-resize.dragging { outline: none; background: var(--vscode-sash-hoverBorder, var(--vscode-focusBorder)); }
body.resizing-column, body.resizing-column * { cursor: col-resize !important; user-select: none; }
body.resizing-column #frame { pointer-events: none; }
body.comments-hidden #html-view { grid-template-columns: minmax(0, 1fr); }
#frame-box { position: relative; min-width: 0; }
#frame { position: absolute; inset: 0; width: 100%; height: 100%; border: none; background: white; }
#marks { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
#marks .outline { position: absolute; box-sizing: border-box; border: 1px solid var(--vscode-editorInfo-foreground, #3794ff); border-radius: 2px; opacity: 0.45; }
#marks .outline.hot { opacity: 1; border-width: 2px; background: color-mix(in srgb, var(--vscode-editorInfo-foreground, #3794ff) 10%, transparent); }
#marks .marker, #column .part > .number { position: absolute; min-width: 18px; height: 18px; padding: 0 4px; box-sizing: border-box; border-radius: 9px; background: var(--vscode-editorInfo-foreground, #3794ff); color: var(--vscode-editor-background, #fff); font: 600 11px/18px var(--vscode-font-family); text-align: center; }
#marks .marker.hot { box-shadow: 0 0 0 2px var(--vscode-focusBorder); }
#marks .marker { pointer-events: auto; cursor: pointer; }
#frame-add.add { display: block; z-index: 3; transform: none; }
#frame-add[hidden] { display: none; }
#frame-target { position: absolute; z-index: 2; box-sizing: border-box; pointer-events: none; border: 1px solid var(--vscode-editorGutter-commentRangeForeground); border-radius: 2px; }
#frame-target[hidden] { display: none; }
#column { position: relative; overflow: hidden; border-left: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, #8884)); background: var(--vscode-editor-background); }
#column #inline { position: absolute; inset: 0; }
#column-scroll { position: absolute; top: 0; right: 0; bottom: 0; width: 10px; overflow-x: hidden; overflow-y: auto; z-index: 3; }
#column-scroll > div { width: 1px; }
#column-scroll::-webkit-scrollbar { display: block; width: 10px; }
#column-scroll::-webkit-scrollbar-track { background: transparent; }
#column-scroll::-webkit-scrollbar-thumb { background: var(--vscode-scrollbarSlider-background, #79797966); }
#column-scroll::-webkit-scrollbar-thumb:hover { background: var(--vscode-scrollbarSlider-hoverBackground, #646464b3); }
#column-scroll::-webkit-scrollbar-thumb:active { background: var(--vscode-scrollbarSlider-activeBackground, #bfbfbf66); }
#column-head { position: fixed; top: 0; right: 0; width: var(--column); z-index: 5; box-sizing: border-box; padding: 5px 10px 5px 12px; border-left: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, #8884)); border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, var(--vscode-panel-border, #8884)); background: var(--vscode-sideBarSectionHeader-background, var(--vscode-editor-background)); color: var(--vscode-sideBarSectionHeader-foreground, var(--vscode-foreground)); font-family: var(--vscode-font-family); }
#column-head .title { font-size: 11px; font-weight: 700; line-height: 18px; text-transform: uppercase; letter-spacing: 0.02em; }
#column-head .count:not(:empty)::before { content: " · "; }
#column-head .hint { font-size: 12px; line-height: 18px; color: var(--vscode-descriptionForeground); }
#column-head .hint[hidden] { display: none; }
#column .part { position: absolute; left: 0; right: 0; padding: 0 10px 0 32px; display: none; }
#column .part:has(.thread, .new-comment, .skeleton) { display: block; }
#column .part.filtered-out { display: none !important; }
#column .part > .lines { display: none; }
#column .part > .number { left: 8px; top: 8px; }
#column .part > .number.above, #column .part > .number.below { left: 4px; padding: 0 3px; cursor: pointer; }
#column .part > .number.above:hover, #column .part > .number.below:hover, #column .part > .number.above:focus-visible, #column .part > .number.below:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--vscode-focusBorder); }
#column .part.hot .thread, #column .part.hot .new-comment { outline: 2px solid var(--vscode-focusBorder); outline-offset: -1px; }
#links { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
#links path { fill: none; stroke: var(--vscode-editorInfo-foreground, #3794ff); stroke-width: 1; opacity: 0.45; }
#links path.hot { opacity: 1; stroke-width: 2; }
body.picking #marks .outline:not(.picked):not(.hot), body.picking #links path:not(.picked):not(.hot) { opacity: 0.12; }
body.picking #marks .marker:not(.picked):not(.hot), body.picking #column .part:not(.picked):not(.hot) { opacity: 0.3; }
body.picking #marks .outline.picked, body.picking #links path.picked { opacity: 1; }
body.html-page #ruler, body.html-page #sticky, body.html-page #inline::before { display: none; }
body.html-page:not(:has(#column .part .thread, #column .part .new-comment, #column .part .skeleton, #file-comments .thread, #file-comments .new-comment)) #html-view { grid-template-columns: minmax(0, 1fr); }
body.html-page:not(:has(#column .part .thread, #column .part .new-comment, #column .part .skeleton, #file-comments .thread, #file-comments .new-comment)) :is(#column, #file-comments, #column-resize) { display: none !important; }
body.html-page #file-comments .file-comment { display: none !important; }
body.html-page #file-comments { position: fixed; top: 0; right: 0; width: var(--column); max-height: 50vh; overflow: auto; z-index: 4; margin: 0; padding: 4px 10px 4px 32px; box-sizing: border-box; border-left: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, #8884)); background: var(--vscode-editor-background); }
`;

// outdated, when given, is the short id of the old commit a pull request's
// file is shown at, for a bar saying it isn't the latest. reveal, when given,
// is the line of the new side the page opens scrolled to. cspSource is the
// webview's own address for the files it loads. revealSide is the side reveal
// is a line of, the new unless "left"; revealFraction, when given, is how far
// down to open instead when no block holds that line. threads, when given, is the threads
// message the page draws before it shows, as GitHub last said; skeleton puts
// grey bars at reveal's line until the threads come. file says the page is
// a file on its own rather than a diff, for its right-click menu. source,
// when given, is each side's lines of Markdown, { left, right }, so a block
// is numbered and blamed on every line it covers.
function pageHtml({
	css,
	title,
	rows,
	layout,
	base,
	font = {},
	colours = {},
	outdated,
	reveal,
	revealSide,
	revealFraction,
	cspSource = "",
	threads,
	skeleton,
	file = false,
	source = { left: [], right: [] },
	// An HTML file drawn whole in a frame, { url, origin }: the rows are only
	// places for its comments, in a column beside it
	frame,
	// The width the comment column beside an HTML file was last dragged to,
	// in pixels, or none for its default
	columnWidth,
	// Draws a button in VS Code's icon font, or as text without it
	glyphs = { css: "", icon: (name, text) => text },
	// Mermaid's script, which draws each mermaid block as its diagram, or
	// none to leave each as its code
	mermaid,
	// The page shown read-only inside another extension's page, as Better
	// Search's preview shows it: no comment buttons, VS Code's API stood in
	// for, a revealed block and its matched text marked, and the preview's
	// stylesheets written in as inlineCss rather than linked
	preview = false,
	inlineCss,
}) {
	// A file the diff adds whole, or a file on its own, shows in one column
	const single = rows.length > 0 && (rows.every((r) => r.kind === "added") || rows.every((r) => r.kind === "same"));
	const fold = single ? [] : folds(rows);
	// The bar before a fold's first row, with how many lines of the new file it hides
	const bar = (i) => {
		if (fold[i] === undefined || fold[i - 1] === fold[i]) return "";
		let end = i;
		while (fold[end + 1] === fold[i]) end++;
		const lines = rows[end].after.end - rows[i].after.start + 1;
		return `<button class="fold-bar" data-fold="${fold[i]}">Show ${lines} unchanged line${lines === 1 ? "" : "s"}</button>`;
	};
	// A replaced block is removed on the left and added on the right, each
	// coloured only as tall as its own text, with the other side's extra
	// height hatched as an empty side is
	const paired = (row, side) => row.kind === "replaced" && side !== "inline";
	const kindOf = (row, side) => (!paired(row, side) ? row.kind : (side === "left" ? "removed" : "added") + " paired");
	const cellClass = (row, side) => {
		const change = changeOf(row, side);
		return kindOf(row, side) + (change ? ` change-${change}` : "");
	};
	// Each cell knows its row, side and lines, so the page can step through
	// changes, open a line and place comments
	const cell = (row, i, side) => {
		const html = side === "left" ? row.left : side === "right" ? row.right : row.inline;
		const range = side === "left" ? row.before : side === "right" ? row.after : row.after || row.before;
		const commentSide = side === "inline" ? (row.after ? "right" : "left") : side;
		if (html === undefined) return `<div class="part empty" data-row="${i}" data-side="${side}"></div>`;
		// Numbered line by line from the lines the renderer records, each side
		// by its own file's lines
		return (
			`<div class="part ${cellClass(row, side)}${fold[i] === undefined ? "" : " folded"}" data-row="${i}" data-side="${side}" data-comment-side="${commentSide}" data-line="${range ? range.start : 1}" data-vscode-context='{"markdownDiffSource": true, "markdownDiffSourceRow": ${i}}' data-numbered${fold[i] === undefined ? "" : ` data-fold="${fold[i]}"`}>` +
			`<div class="lines">${linesLabel(range)}</div><button class="add" title="Comment on these lines">+</button>` +
			`${paired(row, side) ? `<div class="fill">${html}</div>` : html}<div class="threads"></div></div>`
		);
	};
	// Your Markdown preview's font settings, as VS Code's preview applies them,
	// and the editor's, for the line numbers
	const fontVars = [
		font.family && `--markdown-font-family: ${font.family}`,
		font.size && `--markdown-font-size: ${font.size}px`,
		font.lineHeight && `--markdown-line-height: ${font.lineHeight}`,
		font.editorFamily && `--editor-font-family: ${font.editorFamily}`,
		font.editorSize && `--editor-font-size: ${font.editorSize}px`,
	]
		.filter(Boolean)
		.join("; ")
		.replace(/"/g, "&quot;");
	// Only the page's own script runs: none in the file's or a comment's HTML,
	// nor in their event handler attributes
	const nonce = crypto.randomBytes(16).toString("base64");
	const policy = [
		"default-src 'none'",
		`script-src 'nonce-${nonce}'`,
		`style-src ${cspSource} 'unsafe-inline'`,
		`img-src ${cspSource} https: data:`,
		...(frame ? [`frame-src ${frame.origin}`] : []),
		`media-src ${cspSource} https: data:`,
		`font-src ${cspSource} https: data:`,
	].join("; ");
	return `<!DOCTYPE html><html style="${fontVars}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
${base ? `<base href="${base}">` : ""}
${
	inlineCss === undefined
		? `<link rel="stylesheet" href="${css("markdown.css")}">
<link rel="stylesheet" href="${css("highlight.css")}">`
		: `<style>${String(inlineCss).replace(/<\/style/gi, "<\\/style")}</style>`
}
${mermaid ? `<script nonce="${nonce}" src="${escapeHtml(mermaid)}"></script>` : ""}
${preview ? `<script nonce="${nonce}">window.acquireVsCodeApi = () => ({ postMessage() {}, getState() {}, setState() {} });</script>` : ""}
<style>
${glyphs.css}
${TIP_CSS}
/* The preview's own margins (from markdown.css), clear of the scroll bar */
body { padding-top: 8px; padding-bottom: 48px; padding-right: 40px; }
/* The margin as a text editor's gutter lays it out: the line numbers, as wide
   as the file's highest (--ln-width, measured by numberLines), the comment +
   beside them, then, while annotated, the blame column before the text */
body { --ln-width: 28px; }
.part { position: relative; padding: 0 12px 0 calc(var(--ln-width) + 30px); min-width: 0; }
.removed { background: var(--vscode-diffEditor-removedTextBackground); }
.added { background: var(--vscode-diffEditor-insertedTextBackground); }
/* The hatching of VS Code's own diff editor where a side has no lines */
.empty, .part.paired { background-color: transparent; background-image: linear-gradient(-45deg, var(--vscode-diffEditor-diagonalFill) 12.5%, #0000 12.5%, #0000 50%, var(--vscode-diffEditor-diagonalFill) 50%, var(--vscode-diffEditor-diagonalFill) 62.5%, #0000 62.5%, #0000 100%); background-size: 8px 8px; }
/* The diff colours are see-through, so laid over the page's own background
   to hide the hatching under the text */
.paired > .fill { display: flow-root; margin: 0 -12px 0 -50px; padding: 0 12px 0 50px; }
.removed.paired > .fill { background: linear-gradient(var(--vscode-diffEditor-removedTextBackground), var(--vscode-diffEditor-removedTextBackground)), var(--vscode-editor-background); }
.added.paired > .fill { background: linear-gradient(var(--vscode-diffEditor-insertedTextBackground), var(--vscode-diffEditor-insertedTextBackground)), var(--vscode-editor-background); }
del { background: var(--vscode-diffEditor-removedTextBackground); text-decoration: line-through; }
ins { background: var(--vscode-diffEditor-insertedTextBackground); text-decoration: none; }
/* Inline code in a change takes its colour over its own grey, and a list
   item added or removed whole has its number or bullet marked too */
ins code { background: var(--vscode-diffEditor-insertedTextBackground); }
del code { background: var(--vscode-diffEditor-removedTextBackground); }
/* A list item added or removed whole, with no list inside it: the whole item
   coloured, its bullet and every line, in one block */
/* The shadow, drawn only outside the item, colours its bullet's 2em */
li.item-added:not(:has(> ul, > ol)) { background: var(--vscode-diffEditor-insertedTextBackground); box-shadow: -2em 0 0 var(--vscode-diffEditor-insertedTextBackground); }
li.item-removed:not(:has(> ul, > ol)) { background: var(--vscode-diffEditor-removedTextBackground); box-shadow: -2em 0 0 var(--vscode-diffEditor-removedTextBackground); }
li.item-added:not(:has(> ul, > ol)) ins, li.item-removed:not(:has(> ul, > ol)) del { background: none; }
li.item-added:not(:has(> ul, > ol)) ins code, li.item-removed:not(:has(> ul, > ol)) del code { background: none; }
/* One with a list inside: its own text keeps its word marks, and its bullet a mark */
li.item-added, li.item-removed { position: relative; }
li:is(.item-added, .item-removed):has(> ul, > ol)::after { content: ""; position: absolute; top: 0; left: -2em; width: 2em; height: 1lh; pointer-events: none; }
li.item-added::after { background: var(--vscode-diffEditor-insertedTextBackground); }
li.item-removed::after { background: var(--vscode-diffEditor-removedTextBackground); }
li.task-list-item { list-style-type: none; }
.task-list-item-checkbox { margin: 0 0.2em 0.25em -1.4em; vertical-align: middle; }
/* A changed code block's or table's lines, marked as a text diff marks them */
.diff-code .dl { display: block; padding: 0 4px; }
.code-threads { display: flow-root; margin: 0; white-space: normal; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); line-height: 1.4; color: var(--vscode-foreground); tab-size: initial; }
.diff-code .dl.removed, tr.removed > * { background: var(--vscode-diffEditor-removedTextBackground); }
.diff-code .dl.added, tr.added > * { background: var(--vscode-diffEditor-insertedTextBackground); }
tr.added, tr.removed { background: none; }
/* A table row or code line that changed in a few words: a lighter tint for it, as the
   text diff tints a changed line, with its changed words in the full colour */
tr.row-changed.before > * { background: var(--vscode-diffEditor-removedLineBackground, transparent); }
tr.row-changed.after > * { background: var(--vscode-diffEditor-insertedLineBackground, transparent); }
.diff-code .dl.changed.before { background: var(--vscode-diffEditor-removedLineBackground, transparent); }
.diff-code .dl.changed.after { background: var(--vscode-diffEditor-insertedLineBackground, transparent); }
/* Line numbers in the margin, in the editor's font, size and colour, on the
   baseline of the first line of text they number (placed by numberLines) */
.lines, .ln { position: absolute; left: 0; top: 0; width: var(--ln-width); transform: translateY(-0.8em); text-align: right; white-space: nowrap; font-family: var(--editor-font-family, var(--vscode-editor-font-family)); font-size: var(--editor-font-size, var(--vscode-editor-font-size)); font-weight: var(--vscode-editor-font-weight); line-height: 1; color: var(--vscode-editorLineNumber-foreground); }
/* The + to comment, shown on hover once the pull request is known: right of
   the line number on the block's first line, over a grey bar down the block
   that marks it as one you can comment on, as the editor's gutter shows them.
   Inline, the bar is on the whole column, as the gaps between blocks are
   their margins, outside them */
body.comments.can-add #sides .part::before, body.comments.can-add #inline::before { content: ""; position: absolute; left: calc(var(--ln-width) + 13px); top: 0; bottom: 0; width: 3px; z-index: 1; background: var(--vscode-editorGutter-commentRangeForeground); }
#inline { position: relative; }
/* A changed block's bar in the margin, between the comment + and the text, in
   the colours the editor's gutter marks added, removed and modified lines */
.part:is(.change-removed, .change-added, .change-modified)::after, .change-bar { content: ""; position: absolute; left: calc(var(--ln-width) + 25px); top: 0; bottom: 0; width: 3px; z-index: 1; pointer-events: none; }
.change-bar { bottom: auto; }
.part.bars-by-line::after { display: none; }
.part.change-removed::after, .change-bar.change-removed { background: var(--vscode-editorGutter-deletedBackground, var(--vscode-diffEditor-removedTextBorder, #f14c4c)); }
.part.change-added::after, .change-bar.change-added { background: var(--vscode-editorGutter-addedBackground, var(--vscode-diffEditor-insertedTextBorder, #2ea043)); }
.part.change-modified::after, .change-bar.change-modified { background: var(--vscode-editorGutter-modifiedBackground, #0078d4); }
body.single .part::after, body.single .change-bar { display: none; }
/* A block changed in a few words is tinted as the text diff tints a changed
   line, under its marked words; a code block or table tints its own lines */
#sides .part.changed.change-removed:not(.bars-by-line, :has(.diff-code, table)), .change-tint.change-removed { background: var(--vscode-diffEditor-removedLineBackground, transparent); }
#sides .part.changed.change-added:not(.bars-by-line, :has(.diff-code, table)), .change-tint.change-added { background: var(--vscode-diffEditor-insertedLineBackground, transparent); }
/* Once its changed lines are known, only they are tinted, behind the text */
.part.bars-by-line { isolation: isolate; }
.change-tint { position: absolute; left: 0; right: 0; z-index: -1; pointer-events: none; }
.add { display: none; position: absolute; z-index: 2; left: calc(var(--ln-width) + 6px); top: 0; transform: translateY(-0.75em); width: 17px; height: 17px; padding: 0; border: none; border-radius: 3px; cursor: pointer; font: 15px/17px var(--vscode-editor-font-family); text-align: center; background: var(--vscode-editorGutter-commentRangeForeground); color: var(--vscode-editorGutter-commentGlyphForeground, var(--vscode-editor-foreground)); }
${COMMENT_BOX_CSS}
${colourRules(colours)}
/* Not while the pointer is on a comment or the box to write one */
body.comments.can-add .part:hover:not(:has(.threads:hover)) > .add { display: block; }
/* Not on a block, or a line of one, outside the lines GitHub takes a comment on */
body.comments.can-add .part.no-add > .add, body.comments.can-add .part > .add.off { display: none !important; }
body.comments.can-add #sides .part.no-add::before { display: none; }
/* Threads as VS Code's comment widget draws them: a band between two
   coloured rules, each comment with its avatar, author and age */
.thread, .new-comment { margin: 8px 0 12px; padding: 0 12px 10px; border-top: 2px solid var(--vscode-editorCommentsWidget-unresolvedBorder, var(--vscode-peekView-border)); border-bottom: 2px solid var(--vscode-editorCommentsWidget-unresolvedBorder, var(--vscode-peekView-border)); background: var(--vscode-editor-background); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); line-height: 1.4; }
/* A new comment as VS Code's comment widget starts one: a title with
   Refresh, Collapse All and Delete, the box, then one row of buttons on the
   right, the main one last. Collapsed, only the title shows */
.new-comment { padding-top: 8px; }
.new-comment .head { display: flex; justify-content: space-between; align-items: center; }
.new-comment.collapsed { cursor: pointer; }
.new-comment.collapsed > :not(.head) { display: none; }
div.new-comment textarea { min-height: 110px; margin-top: 8px; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
.new-comment textarea:focus, .thread textarea:focus { outline: none; border-color: var(--vscode-focusBorder); }
/* The buttons under a comment box at VS Code's size: outlined, the main one
   in the button colour and the others in the secondary one */
.new-comment .buttons, .thread .reply-buttons, .thread .edit-buttons { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 5px; margin: 10px 0 0; }
.new-comment .buttons button, .thread .reply-buttons button, .thread .edit-buttons button { margin: 0; padding: 3px 6px; line-height: 14px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-button-border, transparent); }
.new-comment .buttons button:not(.quiet):hover, .thread .reply-buttons button:not(.quiet):hover, .thread .edit-buttons button:not(.quiet):hover { background: var(--vscode-button-hoverBackground); }
.new-comment .buttons button.quiet:hover, .thread .reply-buttons button.quiet:hover, .thread .edit-buttons button.quiet:hover { background: var(--vscode-button-secondaryHoverBackground); }
/* A button that can't be pressed, as VS Code dims it; one waiting on GitHub
   shows a spinning ring and what it's doing, and its text box can't change */
.thread button:disabled, .new-comment button:disabled { opacity: 0.4; cursor: default; }
.thread button.busy, .new-comment button.busy { opacity: 0.7; }
button.busy::before { content: ""; display: inline-block; width: 0.75em; height: 0.75em; margin-right: 6px; vertical-align: -1px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: busy-spin 0.8s linear infinite; }
button.busy:empty::before { margin-right: 0; }
@keyframes busy-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { button.busy::before { animation: none; border-right-color: currentColor; opacity: 0.6; } }
textarea[readonly] { opacity: 0.7; }
/* GitHub's refusal, under the buttons of what was sent */
.send-error { grid-column: 2; margin-top: 6px; color: var(--vscode-errorForeground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
/* A thread's place while GitHub is asked: its band, an avatar and lines of
   grey, softly pulsing */
.skeleton { display: grid; grid-template-columns: 28px 1fr; column-gap: 12px; margin: 8px 0 12px; padding: 12px 12px 10px; border-top: 2px solid var(--vscode-editorCommentsWidget-unresolvedBorder, var(--vscode-peekView-border)); border-bottom: 2px solid var(--vscode-editorCommentsWidget-unresolvedBorder, var(--vscode-peekView-border)); }
.skeleton .avatar, .skeleton .bar { background: var(--vscode-editorWidget-border, rgba(128, 128, 128, 0.35)); opacity: 0.5; animation: skeleton-pulse 1.4s ease-in-out infinite; }
.skeleton .avatar { width: 28px; height: 28px; border-radius: 50%; }
.skeleton .bar { height: 10px; margin: 4px 0 10px; border-radius: 3px; }
.skeleton .bar.who { width: 30%; }
.skeleton .bar.short { width: 55%; margin-bottom: 0; }
@keyframes skeleton-pulse { 50% { opacity: 0.2; } }
@media (prefers-reduced-motion: reduce) { .skeleton .avatar, .skeleton .bar { animation: none; } }
.thread.resolved { border-color: var(--vscode-editorCommentsWidget-resolvedBorder, var(--vscode-peekView-border)); }
.thread .comment { display: grid; grid-template-columns: 28px 1fr; column-gap: 12px; padding-top: 12px; }
/* A comment Tab or a click lands on, which e, d and c act on */
.thread .comment:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; border-radius: 2px; }
.thread .avatar { width: 28px; height: 28px; border-radius: 50%; }
.thread .who { font-weight: 600; }
.thread .when, .thread .outdated, .thread .edited { color: var(--vscode-descriptionForeground); margin-left: 6px; }
.thread .thread-head .fresh { margin-left: 8px; padding: 1px 6px; border-radius: 10px; font-size: 11px; background: var(--vscode-badge-background, #616161); color: var(--vscode-badge-foreground, #fff); }
.thread .body > :first-child { margin-top: 4px; }
.thread .body > :last-child { margin-bottom: 0; }
/* A suggested change, as GitHub shows one: the commented lines and the lines
   suggested in their place, each with its number */
.suggestion { margin: 8px 0; border: 1px solid var(--vscode-editorWidget-border, var(--vscode-panel-border, rgba(128, 128, 128, 0.35))); border-radius: 6px; overflow: hidden; }
.suggestion-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 22px; padding: 6px 10px; font-size: 0.9em; color: var(--vscode-descriptionForeground); border-bottom: 1px solid var(--vscode-editorWidget-border, var(--vscode-panel-border, rgba(128, 128, 128, 0.35))); }
.thread .suggestion-head button { margin: 0; padding: 2px 10px; }
.suggestion-head .applied { color: var(--vscode-testing-iconPassed, var(--vscode-descriptionForeground)); }
.suggestion table, .part .suggestion table { display: table; width: 100%; max-width: none; margin: 0; border-collapse: collapse; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
.suggestion td { border: none; padding: 0 8px; white-space: pre-wrap; word-break: break-word; vertical-align: top; }
.suggestion td.n { width: 1%; min-width: 2.5em; text-align: right; color: var(--vscode-editorLineNumber-foreground); user-select: none; }
.suggestion td.sign { width: 1em; padding: 0 2px; user-select: none; }
.suggestion tr.removed > * { background: var(--vscode-diffEditor-removedLineBackground, var(--vscode-diffEditor-removedTextBackground)); }
.suggestion tr.added > * { background: var(--vscode-diffEditor-insertedLineBackground, var(--vscode-diffEditor-insertedTextBackground)); }
.suggestion tr.removed .word { background: var(--vscode-diffEditor-removedTextBackground); border-radius: 2px; }
.suggestion tr.added .word { background: var(--vscode-diffEditor-insertedTextBackground); border-radius: 2px; }
.thread textarea, .new-comment textarea { width: 100%; box-sizing: border-box; min-height: 52px; margin-top: 10px; padding: 6px 8px; font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); }
.thread button, .new-comment button { margin-top: 6px; margin-right: 6px; border: none; border-radius: 2px; padding: 4px 12px; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); cursor: pointer; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.thread button.quiet, .new-comment button.quiet { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
/* The header: participants on the left, Refresh and Collapse on the right */
.thread .thread-head { display: flex; justify-content: space-between; align-items: center; padding-top: 6px; }
.thread button.icon, .new-comment button.icon { margin: 0 0 0 4px; padding: 0 4px; font-size: 15px; line-height: 20px; background: none; color: var(--vscode-icon-foreground); border-radius: 5px; }
.thread button.icon:hover, .new-comment button.icon:hover, .thread .menu button:hover, .thread .picker button:hover { background: var(--vscode-toolbar-hoverBackground); }
.thread button .codicon, .new-comment button .codicon { pointer-events: none; }
/* Finish Review, Go to Review and Discard Review only while your review is pending */
.thread .thread-head .submit-review, .thread .thread-head .go-review, .thread .thread-head .discard-review { display: none; }
body.reviewing .thread .thread-head .submit-review, body.reviewing .thread .thread-head .go-review, body.reviewing .thread .thread-head .discard-review { display: inline-block; }
.thread .comment .actions > button.icon { visibility: hidden; }
.thread .comment:hover .actions > button.icon, .thread .comment:focus-within .actions > button.icon, .thread .comment .actions:has(.menu:not([hidden])) > button.icon { visibility: visible; }
.thread.collapsed > :not(.thread-head):not(.resolved-line) { display: none; }
.thread.collapsed .collapse { transform: rotate(180deg); }
/* A comment's "..." menu, with Edit and Delete */
.thread .actions { float: right; position: relative; }
.thread .menu { position: absolute; right: 0; top: 22px; z-index: 5; display: flex; flex-direction: column; min-width: 90px; padding: 4px 0; background: var(--vscode-menu-background); border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, transparent)); border-radius: 4px; }
.thread .menu[hidden], .thread .picker[hidden] { display: none; }
.thread .menu button { margin: 0; text-align: left; background: none; color: var(--vscode-menu-foreground); border-radius: 0; white-space: nowrap; }
.thread .menu .delete { color: var(--vscode-errorForeground); }
.thread .menu .menu-line { width: 100%; margin: 4px 0; border: none; border-top: 1px solid var(--vscode-menu-separatorBackground, var(--vscode-widget-border, rgba(128, 128, 128, 0.4))); }
/* Reactions: a chip each, yours outlined, then the button to add one */
.thread .reactions { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 6px; }
.thread .reactions button { margin: 0; }
.thread .reactions:empty { display: none; }
.thread button.reaction { padding: 0 6px; border-radius: 4px; border: 1px solid var(--vscode-editorWidget-border, var(--vscode-widget-border, rgba(128, 128, 128, 0.4))); background: none; color: var(--vscode-foreground); }
.thread button.reaction:hover { background: var(--vscode-toolbar-hoverBackground); }
.thread button.reaction.mine { border-color: var(--vscode-focusBorder); background: var(--vscode-editorCommentsWidget-rangeActiveBackground, var(--vscode-toolbar-hoverBackground)); }
.thread .picker { position: absolute; left: 0; top: 24px; z-index: 5; display: flex; padding: 2px; background: var(--vscode-menu-background); border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, transparent)); border-radius: 4px; }
.thread .picker button { margin: 0; padding: 2px 4px; background: none; font-size: 16px; }
.thread .pending { color: var(--vscode-descriptionForeground); font-style: italic; margin-left: 6px; }
/* A hidden comment: only why, until it's opened */
.thread details.minimized > summary { margin-top: 4px; cursor: pointer; color: var(--vscode-descriptionForeground); font-style: italic; }
.thread details.minimized > summary .link { color: var(--vscode-textLink-foreground); font-style: normal; }
/* The reply box: one line beside your avatar, growing and showing its
   buttons while it has focus or text */
.thread .reply-box { display: grid; grid-template-columns: 28px 1fr; column-gap: 12px; align-items: start; padding-top: 12px; }
.thread .reply-box textarea { margin-top: 0; min-height: 0; height: 28px; resize: none; }
.thread .reply-box:not(.open) textarea { overflow: hidden; }
.thread .reply-box .md-input { margin-top: 0; }
.thread .reply-box.open textarea { min-height: 80px; resize: vertical; }
/* A comment box grows with what you type, as VS Code's does, up to most of the window */
.thread textarea, .new-comment textarea { max-height: 60vh; }
.thread .reply-box:not(.open) .reply-buttons { display: none; }
/* Write and Preview, as VS Code's panel tabs look: the one shown underlined */
.write-tabs { display: flex; gap: 2px; margin: 0 0 6px; }
.thread .reply-box:not(.open) .write-tabs { display: none; }
.thread .write-tabs button.tab, .new-comment .write-tabs button.tab { margin: 0; padding: 2px 8px; border: none; border-bottom: 1px solid transparent; border-radius: 0; background: none; color: var(--vscode-panelTitle-inactiveForeground, var(--vscode-descriptionForeground)); font-size: 11px; line-height: 16px; text-transform: uppercase; }
.thread .write-tabs button.tab:hover, .new-comment .write-tabs button.tab:hover { color: var(--vscode-panelTitle-activeForeground, var(--vscode-foreground)); }
.thread .write-tabs button.tab.on, .new-comment .write-tabs button.tab.on { color: var(--vscode-panelTitle-activeForeground, var(--vscode-foreground)); border-bottom-color: var(--vscode-panelTitle-activeBorder, var(--vscode-focusBorder)); }
/* The preview in the box's place, as tall as the box opens */
.preview { box-sizing: border-box; min-height: 80px; padding: 6px 0; border: none; background: none; overflow-wrap: anywhere; }
.preview > :first-child { margin-top: 0; }
.preview > :last-child { margin-bottom: 0; }
.preview .nothing { color: var(--vscode-descriptionForeground); }
/* While your review is pending a reply goes into it, so there is none to
   start, and Reply reads Add Review Comment */
body.reviewing .thread .reply-box .start-review, body.reviewing .thread .reply .not-reviewing, body:not(.reviewing) .thread .reply .in-review { display: none; }
/* So does a new comment, as GitHub takes none on its own from you then: Add Comment goes */
body.reviewing .new-comment .post:not([data-review]) { display: none; }
/* Resolve Conversation while the reply box is empty, Reply and Resolve once it has text */
.thread .reply-box.has-text .resolve, .thread .reply-box:not(.has-text) .reply-resolve { display: none; }
/* Threads Filter Comments hides; one holding your pending review's comment always shows */
body.hide-resolved .thread.resolved:not(.has-pending), body.hide-unresolved .thread:not(.resolved):not(.has-pending) { display: none !important; }
/* Hide Comments: the file alone, with no threads, no + and no marks of where comments go */
body.comments-hidden .threads, body.comments-hidden .add, body.comments-hidden #file-comments, body.comments-hidden #sticky .file-comment, body.comments-hidden #column, body.comments-hidden #marks, body.comments-hidden #links, body.comments-hidden #frame-target, body.comments-hidden #column-resize { display: none !important; }
body.comments-hidden #sides .part::before, body.comments-hidden #inline::before { display: none !important; }
/* A resolved thread folds to one line until opened */
.thread.resolved > .comment, .thread.resolved > .reply-box, .thread.resolved > .thread-head { display: none; }
.thread.resolved.open > .comment, .thread.resolved.open > .thread-head { display: grid; }
.thread.resolved.open > .thread-head { display: flex; }
.thread.resolved.open > .reply-box { display: grid; }
.thread .resolved-line { display: none; color: var(--vscode-descriptionForeground); cursor: pointer; }
.thread.resolved .resolved-line { display: flex; align-items: center; gap: 8px; }
.thread .resolved-line .resolved-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.thread .resolved-line .unresolve { flex: none; }
#sides { display: grid; grid-template-columns: 1fr 1fr; column-gap: 24px; }
/* A table wider than its block scrolls sideways inside it */
.part table { display: block; width: max-content; max-width: 100%; overflow-x: auto; }
body.inline #sides, body.sides #inline { display: none; }
/* The heading you're under, pinned at the top, one per side */
/* An old commit of a pull request's file: an amber bar, mixed over the
   editor's background so a see-through theme colour stays even */
/* Comments on the whole file, above its blocks: shown once the pull request's comments are */
#file-comments { display: none; margin: 8px 0 4px; }
body.comments #file-comments { display: block; }
.file-comment { display: none; margin: 4px 0; padding: 2px 6px; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); cursor: pointer; background: none; color: var(--vscode-foreground); border: 1px solid var(--vscode-button-border, var(--vscode-contrastBorder, var(--vscode-widget-border, #8886))); border-radius: 2px; }
.file-comment:hover { background: var(--vscode-toolbar-hoverBackground); }
body.comments.can-add #file-comments .file-comment { display: inline-block; }
/* Once the one above the blocks scrolls away, a copy sits at the right of the pinned headings */
body.comments.can-add #sticky.file-button .file-comment { display: inline-block; }
#sticky.file-button { min-height: 22px; padding-right: 150px; }
#sticky .file-comment { position: absolute; top: 3px; right: var(--file-button-right, 26px); margin: 0; font-weight: normal; line-height: normal; }
body.comments.can-add #file-comments:has(.new-comment) .file-comment { display: none; }
#outdated { position: sticky; top: 0; z-index: 6; margin: 8px 0 12px; padding: 6px 12px; border-left: 3px solid var(--vscode-editorWarning-foreground); border-radius: 2px; background: color-mix(in srgb, var(--vscode-editorWarning-foreground) 14%, var(--vscode-editor-background)); color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
#outdated code { background: none; padding: 0; }
#outdated .latest { margin-left: 6px; border: none; padding: 0; background: none; color: var(--vscode-textLink-foreground); font: inherit; cursor: pointer; }
#outdated .latest:hover { text-decoration: underline; }
#sticky { position: fixed; top: var(--pinned-top, 0px); left: 0; right: 14px; padding: 4px 26px; display: grid; grid-template-columns: 1fr 1fr; column-gap: 24px; background: var(--vscode-editor-background); box-shadow: 0 1px 0 var(--vscode-panel-border); font-weight: bold; z-index: 5; }
#sticky:empty, #sticky.none { display: none; }
body.inline #sticky { grid-template-columns: 1fr; }
body.inline #sticky .right { display: none; }
#sticky .line { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; padding-left: calc(var(--ln-width) + 30px); line-height: 22px; }
/* The page's own scroll bar: the changes' marks, and the part on screen */
::-webkit-scrollbar { display: none; }
html { scrollbar-width: none; }
#ruler { position: fixed; top: 0; right: 0; bottom: 0; width: 14px; cursor: pointer; border-left: 1px solid var(--vscode-editorOverviewRuler-border, transparent); z-index: 6; }
/* Two lanes, as in a text diff: the old side's removals on the left, the
   new side's additions on the right, with the on-screen block over both */
#ruler .mark { position: absolute; min-height: 3px; }
#ruler .mark.left { left: 1px; width: calc(50% - 1px); }
#ruler .mark.right { right: 0; width: calc(50% - 1px); }
#thumb { position: absolute; left: 0; right: 0; min-height: 12px; background: var(--vscode-scrollbarSlider-background); }
#ruler:hover #thumb { background: var(--vscode-scrollbarSlider-hoverBackground); }
#ruler.dragging #thumb { background: var(--vscode-scrollbarSlider-activeBackground); }
/* In the blocks' own red and green */
#ruler .mark.left { background: var(--vscode-diffEditor-removedTextBackground); }
#ruler .mark.right { background: var(--vscode-diffEditor-insertedTextBackground); }
#thumb { z-index: 1; }
/* A folded run of unchanged blocks, and the bar across both sides that shows it */
.part.folded { display: none; }
.part.blamed { padding-left: calc(var(--ln-width) + 30px + 184px); }
.part > .blame { position: absolute; left: calc(var(--ln-width) + 28px); top: 0; bottom: 0; width: 174px; white-space: pre; font-family: var(--vscode-editor-font-family); font-size: 11px; color: var(--vscode-betterGit-blameForeground, var(--vscode-editorLineNumber-activeForeground)); }
/* One entry per numbered line, from just above its row to the next line's, in
   its commit's shade with the line beside the content (placed by joinBlame) */
.part > .blame > .entry { position: absolute; left: 0; right: 0; box-sizing: border-box; border-right: 2px solid transparent; overflow: hidden; }
/* The date and author on the baseline of its line, beside its number */
.part > .blame .who { position: absolute; left: 4px; right: 4px; top: 0; transform: translateY(-10px); line-height: 14px; overflow: hidden; }
.part > .blame .who img { width: 14px; height: 14px; border-radius: 50%; margin-right: 4px; vertical-align: top; }
#blame-hover { position: fixed; z-index: 20; max-width: 500px; padding: 4px 8px; border: 1px solid var(--vscode-editorHoverWidget-border); border-radius: 3px; background: var(--vscode-editorHoverWidget-background); color: var(--vscode-editorHoverWidget-foreground); box-shadow: 0 2px 8px var(--vscode-widget-shadow); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); line-height: 1.4; white-space: pre-wrap; }
#blame-hover[hidden] { display: none; }
#blame-hover .who { font-weight: 600; }
#blame-hover > div + div { margin-top: 6px; }
#blame-hover .sha { font-family: var(--vscode-editor-font-family); color: var(--vscode-textLink-foreground); }
.fold-bar { grid-column: 1 / -1; display: block; width: 100%; margin: 6px 0; padding: 4px 0; border: none; cursor: pointer; text-align: center; font-family: var(--vscode-font-family); font-size: 12px; background: var(--vscode-diffEditor-unchangedRegionBackground, var(--vscode-editorWidget-background)); color: var(--vscode-diffEditor-unchangedRegionForeground, var(--vscode-descriptionForeground)); }
.fold-bar:hover { color: var(--vscode-foreground); }
/* A file alone: one column, without the green */
body.single .added { background: none; }
body.single #ruler .mark { display: none; }
/* The find box (see shared/find-box.js) */
${FIND_CSS}
${MERMAID_CSS}
${frame ? FRAME_CSS : ""}
${preview ? PREVIEW_CSS : ""}
</style></head><body class="vscode-body ${frame ? "inline single html-page" : single ? "inline single" : layout === "inline" ? "inline" : "sides"}${preview ? " preview" : ""}"${frame && Number(columnWidth) > 0 ? ` style="--column-width: ${Math.round(Number(columnWidth))}px"` : ""} data-vscode-context='{"markdownDiffPage": "${file ? "file" : "diff"}"}'>
${outdated ? `<div id="outdated">Outdated - showing commit <code>${escapeHtml(outdated)}</code>, not the latest. <button class="latest">Open latest</button></div>` : ""}
<div id="file-comments"><div class="threads"></div><button class="file-comment" title="Comment on the whole file, not on any of its lines">Comment on file</button></div>
<div id="sticky" class="none"><div class="left"></div><div class="right"></div><button class="file-comment" title="Comment on the whole file, not on any of its lines">Comment on file</button></div>
${frame ? frameHtml(frame, rows) : `<div id="sides">${rows.map((r, i) => bar(i) + cell(r, i, "left") + cell(r, i, "right")).join("\n")}</div>
<div id="inline">${rows.map((r, i) => bar(i) + cell(r, i, "inline")).join("\n")}</div>`}
<div id="ruler"></div>
${findBoxHtml(glyphs.icon)}
<script nonce="${nonce}">const sourceLines = ${JSON.stringify(source).replace(/</g, "\\u003c")}; let revealing = ${Number(reveal) || 0}; let revealingSide = "${revealSide === "left" ? "left" : "right"}"; const revealingFraction = ${Number.isFinite(revealFraction) ? revealFraction : null}; const firstThreads = ${JSON.stringify(threads || null).replace(/</g, "\\u003c")}; const skeleton = ${!!skeleton}; const DRAWN = "${nonce}"; const NEW_BOX = ${JSON.stringify(newBoxParts(glyphs)).replace(/</g, "\\u003c")};${PAGE_SCRIPT}
if (firstThreads) dispatchEvent(new MessageEvent("message", { data: firstThreads }));
else if (skeleton && revealing) showSkeleton(revealing);
vscode.postMessage({ type: "started" });
${TIP_SCRIPT}</script>
</body></html>`;
}

// A preview's page: read-only, with the revealed block shaded and its matched
// text marked as Better Search's list marks a match
const PREVIEW_CSS = `body.preview .file-comment, body.preview #file-comments, body.preview .add { display: none !important; }
.preview-hit { background: var(--vscode-editor-rangeHighlightBackground); }
mark.preview-match { background: var(--vscode-editor-findMatchHighlightBackground); color: inherit; font-weight: 600; outline: 1px solid var(--vscode-editor-findMatchHighlightBorder, transparent); }`;

// A mermaid block drawn as its diagram, centred, with a button in its corner
// to show its code instead; one that fails to parse shows its code with the
// error under it, as GitHub does
const MERMAID_CSS = `.mermaid-block { position: relative; }
.mermaid-diagram { display: flex; justify-content: center; margin-bottom: 16px; padding: 16px 0; overflow-x: auto; }
.mermaid-diagram svg { max-width: 100%; height: auto; }
.mermaid-tools { position: absolute; top: 4px; right: 4px; opacity: 0; }
.mermaid-block:hover .mermaid-tools, .mermaid-tools:focus-within { opacity: 1; }
.mermaid-toggle { padding: 2px 8px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 2px; cursor: pointer; font-family: var(--vscode-font-family); font-size: 12px; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
.mermaid-toggle:hover { background: var(--vscode-button-secondaryHoverBackground); }
.mermaid-error { margin: -8px 0 16px; white-space: pre-wrap; font-family: var(--vscode-editor-font-family); font-size: 12px; color: var(--vscode-errorForeground); }`;

// The page's script, in parts by what each does (see page-script/)
const PAGE_SCRIPT =
	String.raw`
const vscode = acquireVsCodeApi();
// The same html shown before and loaded again, as VS Code does when the page
// comes back into view: it keeps its place, its line revealed already
const keptAt = vscode.getState() || {};
const returned = keptAt.drawn === DRAWN;
if (returned) revealing = 0;
// Messages come from VS Code or the page itself. One from the HTML frame
// goes only to the frame's own handler, and one from a frame inside it to
// none
addEventListener(
	"message",
	(e) => {
		const frame = document.getElementById("frame");
		if (!frame || !e.source) return;
		let from = e.source;
		for (let i = 0; i < 20 && from && from !== frame.contentWindow && from.parent !== from; i++) from = from.parent;
		if (from !== frame.contentWindow) return;
		e.stopImmediatePropagation();
		if (e.source === frame.contentWindow) frameMessage(e.data);
	},
	true,
);
// The selected text, for Better Search to start from
let sentSelection = "";
document.addEventListener("selectionchange", () => {
	const text = String(document.getSelection() || "");
	if (text === sentSelection) return;
	sentSelection = text;
	vscode.postMessage({ type: "selection", text });
});
// The outdated bar's button: the file as it is now
document.querySelector("#outdated .latest")?.addEventListener("click", () => vscode.postMessage({ type: "openLatest" }));
const age = ${age};
` +
	require("./page-script/changes") +
	require("./page-script/line-numbers") +
	require("./page-script/navigation") +
	require("./page-script/comment-actions") +
	require("./page-script/blame") +
	commentBoxScript(".thread textarea, .new-comment textarea", ".thread textarea, .new-comment textarea") +
	require("./page-script/comment-box") +
	require("./page-script/threads") +
	require("./page-script/layout") +
	require("./page-script/find-box") +
	require("./page-script/html-frame") +
	require("./page-script/mermaid");

module.exports = { pageHtml, threadHtml, linesLabel, age };
