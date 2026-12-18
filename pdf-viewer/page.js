// The PDF page's HTML: a bar with the page in view and the zoom, the pages
// below it with their comment column beside them, and the script that draws
// them with PDF.js. The comment boxes are the ones every page shares.
const { TIP_CSS, TIP_SCRIPT } = require("../shared/tooltip");
const { commentBoxScript, COMMENT_BOX_CSS } = require("../shared/comment-box");
const { SEND_GUARD_SCRIPT } = require("../shared/send-guard");
const { at } = require("../shared/ago");

// The page's HTML. `uris` are addresses the page may load: the extension's own
// script and PDF.js's two files, as the panel turns them into its own
function pageHtml({ cspSource, nonce, viewer, pdfjs, worker, title }) {
	const policy = [
		"default-src 'none'",
		`img-src ${cspSource} blob: data:`,
		`style-src ${cspSource} 'unsafe-inline'`,
		`font-src ${cspSource} blob: data:`,
		`script-src 'nonce-${nonce}' ${cspSource}`,
		`connect-src ${cspSource}`,
		"worker-src blob:",
	].join("; ");
	const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<title>${escape(title)}</title>
<style>
html, body { margin: 0; height: 100%; }
body { background: var(--vscode-editor-background); color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: 13px; overflow: hidden; }
#bar { position: absolute; top: 0; left: 0; right: 0; height: 32px; display: flex; align-items: center; gap: 6px; padding: 0 12px; box-sizing: border-box; border-bottom: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-editor-background); z-index: 2; }
#bar button { min-width: 26px; height: 22px; padding: 0 8px; border: 0; border-radius: 4px; background: transparent; color: var(--vscode-foreground); font: inherit; cursor: pointer; }
#bar button:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128, 128, 128, 0.2)); }
#bar .gap { flex: 1; }
#where, #zoom { color: var(--vscode-descriptionForeground); font-variant-numeric: tabular-nums; }
#zoom { min-width: 44px; text-align: center; }
#pages { position: absolute; top: 32px; left: 0; right: 0; bottom: 0; overflow: auto; }
#stage { position: relative; display: flex; min-width: max-content; }
#sheets { flex: 1 0 auto; display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 16px 16px 24px; box-sizing: border-box; }
#column { position: relative; flex: none; width: 300px; border-left: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.35)); }
#column .head { position: sticky; top: 0; z-index: 1; padding: 8px 12px; font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--vscode-descriptionForeground); background: var(--vscode-editor-background); }
#lines { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; z-index: 1; }
#lines path { fill: none; stroke: var(--vscode-focusBorder, #3794ff); stroke-width: 1; opacity: 0.6; }
.anchor { position: absolute; z-index: 2; border: 1px solid var(--vscode-focusBorder, #3794ff); background: rgba(55, 148, 255, 0.12); pointer-events: none; }
.anchor.point { width: 0; height: 0; border: 0; background: none; }
.number { position: absolute; z-index: 3; min-width: 20px; height: 20px; padding: 0 5px; box-sizing: border-box; border: 0; border-radius: 10px; background: var(--vscode-focusBorder, #3794ff); color: #fff; font: 600 11px var(--vscode-font-family); line-height: 20px; text-align: center; cursor: pointer; transform: translate(-50%, -50%); }
.thread { position: absolute; left: 12px; right: 12px; box-sizing: border-box; padding: 8px; border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.35)); border-radius: 6px; background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); }
.thread .top { display: flex; align-items: center; gap: 6px; }
.thread .top .number { position: static; transform: none; flex: none; }
.thread .quote { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--vscode-descriptionForeground); font-style: italic; }
.thread .comment { margin-top: 8px; }
.thread .who { font-weight: 600; }
.thread .when { color: var(--vscode-descriptionForeground); margin-left: 6px; font-size: 11px; }
.thread .body { margin-top: 2px; white-space: pre-wrap; overflow-wrap: anywhere; }
.thread textarea, #draft textarea { width: 100%; min-height: 54px; box-sizing: border-box; resize: vertical; padding: 4px 6px; border: 1px solid var(--vscode-input-border, transparent); background: var(--vscode-input-background); color: var(--vscode-input-foreground); font: inherit; }
.thread .actions, #draft .actions { display: flex; gap: 6px; justify-content: flex-end; margin-top: 6px; }
.thread button.act, #draft button { height: 22px; padding: 0 8px; border: 0; border-radius: 3px; font: inherit; cursor: pointer; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
.thread button.primary, #draft button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.thread.resolved:not(.open) > :not(.top) { display: none; }
.thread.resolved .quote::before { content: "Resolved: "; font-style: normal; }
.thread.folded > :not(.top) { display: none; }
#draft { position: absolute; left: 12px; right: 12px; padding: 8px; border: 1px solid var(--vscode-focusBorder); border-radius: 6px; background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); z-index: 2; }
#draft .quote { color: var(--vscode-descriptionForeground); font-style: italic; margin-bottom: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#addComment { position: absolute; z-index: 4; height: 22px; padding: 0 8px; border: 0; border-radius: 3px; background: var(--vscode-button-background); color: var(--vscode-button-foreground); font: inherit; cursor: pointer; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35); }
body.picked :is(.number, .anchor, .thread, #lines path):not(.chosen) { opacity: 0.3; }
body.picked #lines path:not(.chosen) { opacity: 0.12; }
${COMMENT_BOX_CSS}
#message { padding: 24px; color: var(--vscode-descriptionForeground); }
.page { --user-unit: 1; --total-scale-factor: calc(var(--scale-factor) * var(--user-unit)); --scale-round-x: 1px; --scale-round-y: 1px; position: relative; flex: none; background: #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35); direction: ltr; }
.page canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.textLayer { position: absolute; text-align: initial; inset: 0; overflow: clip; opacity: 1; line-height: 1; letter-spacing: normal; word-spacing: normal; text-size-adjust: none; forced-color-adjust: none; transform-origin: 0 0; caret-color: CanvasText; z-index: 0; --min-font-size: 1; --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size)); --min-font-size-inv: calc(1 / var(--min-font-size)); }
.textLayer :is(span, br) { color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%; user-select: text; }
.textLayer > :not(.markedContent), .textLayer .markedContent span:not(.markedContent) { z-index: 1; --font-height: 0; font-size: calc(var(--text-scale-factor) * var(--font-height)); --scale-x: 1; --rotate: 0deg; transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv)); }
.textLayer .markedContent { display: contents; }
.textLayer span[role="img"] { user-select: none; cursor: default; }
.textLayer ::selection { background: rgba(0, 100, 255, 0.3); color: transparent; }
.textLayer .endOfContent { display: block; position: absolute; inset: 100% 0 0; z-index: 0; cursor: default; user-select: none; }
.textLayer.selecting .endOfContent { top: 0; }
${TIP_CSS}
</style>
</head>
<body data-pdfjs="${escape(pdfjs)}" data-worker="${escape(worker)}">
<div id="bar">
<span id="where">Loading</span>
<span class="gap"></span>
<button id="out" title="Zoom out (Cmd+-)">−</button>
<span id="zoom"></span>
<button id="in" title="Zoom in (Cmd+=)">+</button>
<button id="fit" title="Fit the page to the width">Fit width</button>
</div>
<div id="pages"><div id="stage"><div id="sheets"></div><div id="column"><div class="head">Comments</div></div><svg id="lines"></svg><button id="addComment" hidden title="Comment on the text selected, or on the point clicked">Comment</button></div></div>
<script nonce="${nonce}">var vscode = (window.__vscode = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : { postMessage() {}, getState() {}, setState() {} });
${SEND_GUARD_SCRIPT}
window.at = ${at.toString()};
${TIP_SCRIPT}
${commentBoxScript("#column textarea").replace(/<\/script/gi, "<\\/script")}
// What goes wrong in the page is shown in it and told to the extension
(() => {
	const tell = (text) => {
		window.__problems = (window.__problems || []).concat(text);
		document.getElementById("where").textContent = "Couldn't show the PDF: " + text;
		if (window.__vscode) window.__vscode.postMessage({ type: "problem", message: text });
	};
	// The browser's own note that a resize took two frames is no problem
	addEventListener("error", (e) => /ResizeObserver loop/.test(e.message) || tell(String(e.message)));
	addEventListener("unhandledrejection", (e) => tell(String(e.reason && e.reason.message || e.reason)));
})();</script>
<script type="module" nonce="${nonce}" src="${escape(viewer)}"></script>
</body>
</html>`;
}

module.exports = { pageHtml };
