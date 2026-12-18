// Mermaid, from the extension's npm packages (see package.json), so the page
// draws each mermaid block as its diagram, as GitHub does
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

const VENDORED = path.join(__dirname, "vendor", "mermaid");
const DIST = fs.existsSync(VENDORED) ? VENDORED : path.join(__dirname, "node_modules", "mermaid", "dist");
const SCRIPT = path.join(DIST, "mermaid.min.js");

// The folder a webview reads Mermaid from, when it is installed
const mermaidRoots = () => (fs.existsSync(SCRIPT) ? [vscode.Uri.file(DIST)] : []);

// Mermaid's script for one webview, or none when it isn't installed, which
// leaves each mermaid block as its code
const mermaidScript = (webview) => (fs.existsSync(SCRIPT) ? String(webview.asWebviewUri(vscode.Uri.file(SCRIPT))) : undefined);

module.exports = { mermaidRoots, mermaidScript, MERMAID_SCRIPT: SCRIPT };
