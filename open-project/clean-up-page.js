// The Clean Up Worktrees page's HTML; media/clean-up.js draws its rows
const { TIP_CSS, TIP_SCRIPT } = require("../shared/tooltip");

// A filter's button and the menu it opens
const pick = (key, label) =>
	`<div id="${key}Pick" class="pick"><button id="${key}Filter" class="menu" disabled aria-haspopup="menu" aria-expanded="false" aria-controls="${key}Choices">${label}</button><div id="${key}Choices" class="popup" role="menu" aria-label="${label}" hidden></div></div>`;

function pageHtml({ cspSource, nonce, script, style, font }) {
	const csp = `default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; font-src ${cspSource}; script-src 'nonce-${nonce}'`;
	const icons = font ? `@font-face { font-family: "codicon"; src: url("${font}") format("truetype"); }` : ".codicon { display: none !important; }";
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${style}">
<style nonce="${nonce}">${icons}
${TIP_CSS}</style>
</head>
<body>
<header>
<input id="filter" type="text" placeholder="Filter worktrees" aria-label="Filter worktrees" spellcheck="false">
<button id="merged" disabled>Select merged</button>
<button id="clear" disabled>Clear</button>
<button id="remove" disabled>Remove 0 worktrees</button>
<div id="filters" role="group" aria-label="Filters">
${pick("pr", "Pull request")}
${pick("safety", "Safety")}
${pick("used", "Last used")}
${pick("author", "Author")}
<button id="clearFilters" hidden>Clear filters</button>
</div>
</header>
<div id="list" role="listbox" aria-label="Worktrees" aria-multiselectable="true" tabindex="0"></div>
<p id="message" hidden></p>
<script nonce="${nonce}">${TIP_SCRIPT}</script>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}

module.exports = { pageHtml };
