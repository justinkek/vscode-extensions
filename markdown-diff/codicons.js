// VS Code's own icon font, so a page's buttons are drawn as VS Code draws
// them. The same file is in better-search, better-terminal and markdown-diff.
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

// Each icon's character in the font
const POINTS = {
	add: 0xea60,
	"arrow-down": 0xea9a,
	"arrow-up": 0xeaa1,
	"case-sensitive": 0xeab1,
	check: 0xeab2,
	"chevron-up": 0xeab7,
	close: 0xea76,
	"collapse-all": 0xeac5,
	discard: 0xeae2,
	edit: 0xea73,
	ellipsis: 0xea7c,
	"go-to-file": 0xea94,
	"issue-reopened": 0xeb0b,
	link: 0xeb15,
	"list-filter": 0xeb83,
	pass: 0xeba4,
	reactions: 0xeb35,
	refresh: 0xeb37,
	regex: 0xeb38,
	replace: 0xeb3d,
	trash: 0xea81,
	"whole-word": 0xeb7e,
};

// The font in VS Code's install, or undefined when it isn't there
function codiconFont() {
	const file = path.join(vscode.env.appRoot || "", "out", "media", "codicon.ttf");
	return fs.existsSync(file) ? vscode.Uri.file(file) : undefined;
}

// The folder a webview reads the font from, when there is one
function codiconRoots() {
	const font = codiconFont();
	return font ? [vscode.Uri.file(path.dirname(font.fsPath))] : [];
}

// For one webview: the CSS that loads the font, and a button's content - the
// icon when the font is there, the text otherwise
function codicons(webview) {
	const font = codiconFont();
	if (!font) return { on: false, css: "", icon: (name, text) => text, char: (name, text) => text };
	const char = (name) => String.fromCodePoint(POINTS[name]);
	return {
		on: true,
		css:
			`@font-face { font-family: "codicon"; src: url("${webview.asWebviewUri(font)}") format("truetype"); }\n` +
			".codicon { display: inline-block; width: 16px; height: 16px; font: normal normal normal 16px/1 codicon; text-align: center; vertical-align: middle; -webkit-font-smoothing: antialiased; }",
		icon: (name) => `<span class="codicon" aria-hidden="true">${char(name)}</span>`,
		char,
	};
}

module.exports = { codicons, codiconRoots };
