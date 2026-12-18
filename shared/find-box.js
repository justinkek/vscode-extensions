// A page's find box, as the editor's: top right, with match case, whole word
// and regular expression toggles, the match count, and previous, next and
// close; Cmd+F, Cmd+G, Shift+Cmd+G and Option+Cmd+C, W or R arrive from the
// extension's keybindings as a "find" message, Enter and Shift+Enter step
// and Escape closes. The rendered Markdown page, the pull request overview
// and the Actions page all use it.
const { findPattern, matchesIn } = require("./find");

const FIND_CSS = `#find { position: fixed; top: 0; right: 28px; z-index: 8; display: flex; align-items: center; gap: 2px; padding: 4px 6px; background: var(--vscode-editorWidget-background); color: var(--vscode-editorWidget-foreground); box-shadow: 0 0 8px 2px var(--vscode-widget-shadow); border-radius: 0 0 4px 4px; font-family: var(--vscode-font-family); font-size: 12px; }
#find[hidden] { display: none; }
#find input { width: 220px; padding: 3px 6px; font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); outline: none; }
#find input:focus { border-color: var(--vscode-focusBorder); }
#find input.error { border-color: var(--vscode-inputValidation-errorBorder); }
#find button { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 22px; padding: 0 3px; border: 1px solid transparent; border-radius: 3px; background: none; color: inherit; font: inherit; cursor: pointer; }
#find button:hover { background: var(--vscode-toolbar-hoverBackground); }
#find button.on { background: var(--vscode-inputOption-activeBackground); border-color: var(--vscode-inputOption-activeBorder); color: var(--vscode-inputOption-activeForeground); }
#find .count { min-width: 64px; padding: 0 6px; white-space: nowrap; }
#find .count.none { color: var(--vscode-errorForeground); }
::highlight(find-match) { background-color: var(--vscode-editor-findMatchHighlightBackground); }
::highlight(find-current) { background-color: var(--vscode-editor-findMatchBackground); }`;

// The box's HTML; icon(name, text) draws a button's VS Code icon, or its text
// on a page without the icon font
const findBoxHtml = (icon = (name, text) => text) =>
	`<div id="find" hidden><input placeholder="Find" spellcheck="false"><button data-option="matchCase" title="Match Case (⌥⌘C)" aria-label="Match Case">${icon("case-sensitive", "Aa")}</button><button data-option="wholeWord" title="Match Whole Word (⌥⌘W)" aria-label="Match Whole Word">${icon("whole-word", "<u>ab</u>")}</button><button data-option="regex" title="Use Regular Expression (⌥⌘R)" aria-label="Use Regular Expression">${icon("regex", ".*")}</button><span class="count"></span><button class="previous" title="Previous Match (⇧Enter)" aria-label="Previous Match">${icon("arrow-up", "↑")}</button><button class="next" title="Next Match (Enter)" aria-label="Next Match">${icon("arrow-down", "↓")}</button><button class="close" title="Close (Escape)" aria-label="Close">${icon("close", "×")}</button></div>`;

// The box's script, run in the page after `vscode` (the page's VS Code API)
// and `findHooks` are defined: root() is what's searched, pinned() how far
// down headings pinned at the top reach, unfold() shows folded text before a
// search, and opens, when set, is the closed elements (such as "details")
// whose text is found too, each opened when its match is gone to. listen
// adds the page's own listener for the "find" message.
const findScript = ({ listen = false } = {}) => String.raw`${findPattern}
${matchesIn}
// Find: the matches of what's typed in the find box in the text on screen,
// each block's text searched on its own, outside line numbers and buttons.
// Matches are highlighted in place, the current one brighter, without
// changing the page's HTML.
const findBox = document.getElementById("find");
const findInput = findBox.querySelector("input");
const findCount = findBox.querySelector(".count");
let findOptions = { matchCase: false, wholeWord: false, regex: false };
let found = [];
let at = -1;
const BLOCK = "p, li, h1, h2, h3, h4, h5, h6, td, th, pre, summary, .dl, .body, .resolved-line, .part, .text";
// Text the page hides, but whose match opens what hides it
const closedOpener = (el) => findHooks.opens && el.closest(findHooks.opens + ":not([open])");
// The text on screen in runs, one per block: its text and the text nodes in it
function textRuns() {
	const runs = [];
	const walker = document.createTreeWalker(findHooks.root(), NodeFilter.SHOW_TEXT, {
		acceptNode: (n) =>
			n.parentElement.closest(".lines, .ln, button, textarea, #find") || (!n.parentElement.getClientRects().length && !closedOpener(n.parentElement))
				? NodeFilter.FILTER_REJECT
				: NodeFilter.FILTER_ACCEPT,
	});
	let run;
	for (let n; (n = walker.nextNode()); ) {
		const block = n.parentElement.closest(BLOCK);
		if (!run || run.block !== block) runs.push((run = { block, text: "", nodes: [] }));
		run.nodes.push({ node: n, start: run.text.length });
		run.text += n.data;
	}
	return runs;
}
// A match's start and end in a run, over its text nodes. Kept as a range the
// browser doesn't keep up to date as the page changes: thousands of those
// slow every change to the page, such as threads being drawn.
function rangeOf(run, [start, end]) {
	const point = (offset, isEnd) => {
		for (let i = run.nodes.length - 1; i >= 0; i--) {
			const n = run.nodes[i];
			if (isEnd ? n.start < offset : n.start <= offset) return [n.node, offset - n.start];
		}
	};
	const [startContainer, startOffset] = point(start, false);
	const [endContainer, endOffset] = point(end, true);
	return new StaticRange({ startContainer, startOffset, endContainer, endOffset });
}
// Where a match is on screen, measured through a range made for the moment;
// a match whose text has gone since is nowhere
function boxOf(match) {
	try {
		const range = document.createRange();
		range.setStart(match.startContainer, match.startOffset);
		range.setEnd(match.endContainer, match.endOffset);
		return range.getBoundingClientRect();
	} catch {
		return { top: -Infinity, bottom: -Infinity, height: 0 };
	}
}
function drawFound() {
	if (window.CSS && CSS.highlights) {
		// Added one by one: as arguments, tens of thousands overflow the stack
		const all = new Highlight();
		for (const range of found) all.add(range);
		CSS.highlights.set("find-match", all);
		if (found[at]) CSS.highlights.set("find-current", new Highlight(found[at]));
		else CSS.highlights.delete("find-current");
	}
	findCount.textContent = !findInput.value ? "" : found.length ? at + 1 + " of " + found.length : "No results";
	findCount.classList.toggle("none", !!findInput.value && !found.length);
}
// Opens what hides the current match, scrolls it to the middle of each box
// with its own scroll bar it's hidden in, such as a step's log, then to the
// middle of the screen when it's off it or under the pinned headings
function showCurrent() {
	if (!found[at]) return;
	const el = found[at].startContainer.parentElement;
	for (let closed = el && closedOpener(el); closed; closed = closedOpener(closed.parentElement)) closed.open = true;
	for (let scroller = el; scroller && scroller !== document.body && scroller !== document.documentElement; scroller = scroller.parentElement) {
		if (scroller.scrollHeight <= scroller.clientHeight || !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) continue;
		const match = boxOf(found[at]);
		const view = scroller.getBoundingClientRect();
		if (match.top < view.top || match.bottom > view.bottom) scroller.scrollTop += match.top - (view.top + view.height / 2);
	}
	const box = boxOf(found[at]);
	if (box.top < findHooks.pinned() + 4 || box.bottom > innerHeight) scrollBy({ top: box.top - innerHeight / 2 });
}
// Searches again. With jump, goes to the first match from the top of the
// screen down; else stays on the match nearest the current one.
function search(jump = true) {
	const pattern = findPattern(findInput.value, findOptions);
	findInput.classList.toggle("error", !!(pattern && pattern.error));
	findInput.title = (pattern && pattern.error) || "";
	const before = found[at];
	found = [];
	for (const run of textRuns()) for (const match of matchesIn(run.text, pattern)) found.push(rangeOf(run, match));
	if (jump) {
		at = found.findIndex((r) => boxOf(r).bottom > findHooks.pinned());
		if (at < 0) at = found.length ? 0 : -1;
	} else {
		const top = before ? boxOf(before).top : 0;
		at = found.length ? Math.max(0, found.findIndex((r) => boxOf(r).top >= top)) : -1;
	}
	drawFound();
	if (jump) showCurrent();
	keepFind();
}
function step(by) {
	if (!found.length) return;
	at = (at + by + found.length) % found.length;
	drawFound();
	showCurrent();
}
// Kept for when the page is drawn again
const keepFind = () =>
	vscode.setState({ ...vscode.getState(), find: { open: !findBox.hidden, query: findInput.value, options: findOptions } });
function drawOptions() {
	for (const b of findBox.querySelectorAll("[data-option]")) b.classList.toggle("on", findOptions[b.dataset.option]);
}
function openFind() {
	// The selected text, when it's on one line, as the editor does
	const selected = String(getSelection());
	if (selected && !selected.includes("\n")) findInput.value = selected;
	findHooks.unfold();
	findBox.hidden = false;
	findInput.focus();
	findInput.select();
	search();
}
function closeFind() {
	findBox.hidden = true;
	found = [];
	at = -1;
	if (window.CSS && CSS.highlights) CSS.highlights.clear();
	keepFind();
}
function toggleOption(option) {
	findOptions = { ...findOptions, [option]: !findOptions[option] };
	drawOptions();
	if (!findBox.hidden) search();
}
// The page's text drawn again: the matches found again where they now are
function findRedraw() {
	if (!findBox.hidden) search(false);
}
// The box as it was kept, once the page is drawn anew
function restoreFind(kept) {
	if (!kept) return;
	findInput.value = kept.query;
	findOptions = kept.options;
	drawOptions();
	if (kept.open) {
		findHooks.unfold();
		findBox.hidden = false;
		search(false);
	}
}
function findCommand({ action, option }) {
	if (action === "open") openFind();
	else if (findBox.hidden) return;
	else if (action === "next") step(1);
	else if (action === "previous") step(-1);
	else if (action === "toggle") toggleOption(option);
}
findInput.addEventListener("input", () => search());
findInput.addEventListener("keydown", (e) => {
	if (e.key === "Enter") {
		e.preventDefault();
		step(e.shiftKey ? -1 : 1);
	}
});
// Escape closes it from its buttons too, as a click on one leaves it there
findBox.addEventListener("keydown", (e) => {
	if (e.key === "Escape") closeFind();
});
findBox.addEventListener("click", (e) => {
	const b = e.target.closest("button");
	if (!b) return;
	if (b.dataset.option) toggleOption(b.dataset.option);
	else if (b.matches(".next")) step(1);
	else if (b.matches(".previous")) step(-1);
	else if (b.matches(".close")) closeFind();
});
${listen ? `addEventListener("message", ({ data }) => data && data.type === "find" && findCommand(data));` : ""}
`;

// What the extension sends the page for each find command
const FIND_COMMANDS = [
	["find", { action: "open" }],
	["findNext", { action: "next" }],
	["findPrevious", { action: "previous" }],
	["toggleMatchCase", { action: "toggle", option: "matchCase" }],
	["toggleWholeWord", { action: "toggle", option: "wholeWord" }],
	["toggleRegex", { action: "toggle", option: "regex" }],
];

module.exports = { FIND_CSS, findBoxHtml, findScript, FIND_COMMANDS };
