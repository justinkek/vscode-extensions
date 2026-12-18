// A PDF's change as a page: its old and new versions drawn by PDF.js side by
// side, page beside page, so both scroll together; an added PDF its new
// version alone and a deleted one its old. The pull request views open it in
// place of a text diff of the PDF's bytes, and send it both versions' bytes.
const fs = require("fs");
const path = require("path");
const { TIP_CSS, TIP_SCRIPT } = require("../shared/tooltip");

// The page's HTML. `viewer`, `pdfjs` and `worker` are the addresses the page
// loads its script and PDF.js's two files from, as the panel turns them into
// its own
function diffPageHtml({ cspSource, nonce, viewer, pdfjs, worker, title }) {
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
#grid { display: grid; grid-template-columns: repeat(var(--sides, 2), max-content); justify-content: center; gap: 12px 16px; padding: 0 16px 24px; min-width: max-content; }
.head { position: sticky; top: 0; z-index: 1; padding: 8px 0; background: var(--vscode-editor-background); color: var(--vscode-descriptionForeground); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.head .count { font-weight: 400; text-transform: none; letter-spacing: 0; margin-left: 6px; }
.head.old { border-bottom: 2px solid var(--vscode-gitDecoration-deletedResourceForeground, #f85149); }
.head.new { border-bottom: 2px solid var(--vscode-gitDecoration-addedResourceForeground, #3fb950); }
.note { color: var(--vscode-descriptionForeground); padding: 8px 0; }
.page { --user-unit: 1; --total-scale-factor: calc(var(--scale-factor) * var(--user-unit)); --scale-round-x: 1px; --scale-round-y: 1px; position: relative; background: #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35); direction: ltr; }
.page.old { outline: 2px solid var(--vscode-gitDecoration-deletedResourceForeground, #f85149); }
.page.new { outline: 2px solid var(--vscode-gitDecoration-addedResourceForeground, #3fb950); }
.none { box-sizing: border-box; border: 1px dashed var(--vscode-panel-border, rgba(128, 128, 128, 0.5)); display: flex; align-items: center; justify-content: center; color: var(--vscode-descriptionForeground); }
.page canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.textLayer { position: absolute; text-align: initial; inset: 0; overflow: clip; opacity: 1; line-height: 1; letter-spacing: normal; word-spacing: normal; text-size-adjust: none; forced-color-adjust: none; transform-origin: 0 0; caret-color: CanvasText; z-index: 0; --min-font-size: 1; --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size)); --min-font-size-inv: calc(1 / var(--min-font-size)); }
.textLayer :is(span, br) { color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%; user-select: text; }
.textLayer > :not(.markedContent), .textLayer .markedContent span:not(.markedContent) { z-index: 1; --font-height: 0; font-size: calc(var(--text-scale-factor) * var(--font-height)); --scale-x: 1; --rotate: 0deg; transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv)); }
.textLayer .markedContent { display: contents; }
.textLayer ::selection { background: rgba(0, 100, 255, 0.3); color: transparent; }
${TIP_CSS}
</style>
</head>
<body data-pdfjs="${escape(pdfjs)}" data-worker="${escape(worker)}">
<div id="bar">
<span id="where">Loading</span>
<span class="gap"></span>
<button id="out" title="Zoom out">−</button>
<span id="zoom"></span>
<button id="in" title="Zoom in">+</button>
<button id="fit" title="Fit the pages to the width">Fit width</button>
<button id="open" hidden title="Open the new version in the PDF viewer">Open File</button>
</div>
<div id="pages"><div id="grid"></div></div>
<script nonce="${nonce}">var vscode = (window.__vscode = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : { postMessage() {}, getState() {}, setState() {} });
${TIP_SCRIPT}
(() => {
	const tell = (text) => {
		document.getElementById("where").textContent = "Couldn't show the PDF: " + text;
		window.__vscode.postMessage({ type: "problem", message: text });
	};
	addEventListener("error", (e) => /ResizeObserver loop/.test(e.message) || tell(String(e.message)));
	addEventListener("unhandledrejection", (e) => tell(String(e.reason && e.reason.message || e.reason)));
})();</script>
<script type="module" nonce="${nonce}" src="${escape(viewer)}"></script>
</body>
</html>`;
}

const VENDORED_PDFJS = ["vendor", "pdfjs"];
const PDFJS = fs.existsSync(path.join(__dirname, ...VENDORED_PDFJS)) ? VENDORED_PDFJS : ["node_modules", "pdfjs-dist", "legacy", "build"];

module.exports = { diffPageHtml, PDFJS };
