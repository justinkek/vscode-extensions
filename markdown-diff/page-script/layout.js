// Side by side or inline, sideways scrolling, the toolbar's messages and reveal: part of the page's script (see page.js), run in the page in
// order after the parts before it
module.exports = String.raw`// The layout you chose, side by side or inline. A window narrower than
// NARROW shows inline whatever you chose, as two columns would leave a few
// letters a line; wider again, your choice comes back. Only your choice is
// saved.
const NARROW = 700;
let chosen = document.body.classList.contains("inline") ? "inline" : "sides";
const fitted = () => (innerWidth < NARROW ? "inline" : chosen);
const setLayout = (value) => {
	document.body.classList.toggle("sides", value === "sides");
	document.body.classList.toggle("inline", value === "inline");
};
// The first block starting on the screen and how far down it starts,
// found again in the other layout so the same text stays where you were
// reading. At the very top, the page stays at the top
function readingPlace() {
	if (scrollY <= 0) return { top: true };
	for (const part of shown().querySelectorAll(".part[data-row]:not(.empty)")) {
		const box = part.getBoundingClientRect();
		if (box.height && box.top >= 0) return { row: part.dataset.row, offset: box.top };
	}
	return undefined;
}
function backTo(place) {
	if (!place) return;
	if (place.top) return scrollTo(0, 0);
	const part = shown().querySelector('.part[data-row="' + place.row + '"]:not(.empty)');
	if (part) scrollBy(0, part.getBoundingClientRect().top - place.offset);
}
const showLayout = () => {
	const place = readingPlace();
	setLayout(fitted());
	drawRuler();
	drawSticky();
	backTo(place);
	if (!findBox.hidden) search(false);
};
// Scrolling a table or code block sideways scrolls its copy on the other side
// too. The copy's own scroll that this sets off, in the next moment, is left
// alone, so the two don't keep setting each other.
let echo = { el: null, until: 0 };
document.addEventListener(
	"scroll",
	(e) => {
		const el = e.target;
		if (!(el instanceof Element) || !el.matches("table, pre")) return;
		if (el === echo.el && performance.now() < echo.until) return;
		const part = el.closest("#sides .part");
		if (!part) return;
		const otherSide = part.dataset.side === "left" ? "right" : "left";
		const other = document.querySelector('#sides .part[data-row="' + part.dataset.row + '"][data-side="' + otherSide + '"]');
		const twin = other && other.querySelectorAll("table, pre")[[...part.querySelectorAll("table, pre")].indexOf(el)];
		if (!twin || twin.scrollLeft === el.scrollLeft) return;
		echo = { el: twin, until: performance.now() + 100 };
		twin.scrollLeft = el.scrollLeft;
	},
	true,
);

const layout = (value) => {
	chosen = value;
	vscode.postMessage({ type: "layout", value });
	showLayout();
};
setLayout(fitted());
// The tab's toolbar buttons (see package.json) arrive as messages
addEventListener("message", ({ data }) => {
	if (data.type === "next") go(current + 1);
	else if (data.type === "previous") go(current - 1);
	else if (data.type === "toggleLayout" && !document.body.classList.contains("single"))
		layout(chosen === "inline" ? "sides" : "inline");
	else if (data.type === "setLayout") {
		chosen = data.value;
		showLayout();
		if (!keptStep) (current = 0), tellChange(false, stops().length);
		if (returned && !openedAt.line) scrollTo(0, (placeBack = keptAt.scrollY || 0));
	} else if (data.type === "find") findCommand(data);
});

// A line of one side, the new unless said, in the middle of the screen: its
// comments if it has any, else the line in its block. revealing is kept
// until the threads are drawn, which pushes the line down
function reveal(line) {
	let part;
	for (const p of shown().querySelectorAll('.part[data-line][data-comment-side="' + revealingSide + '"]'))
		if (Number(p.dataset.line) <= line) part = p;
	// No block holds the line: as far down the page as the last one was
	if (!part) {
		if (revealingFraction !== null) scrollTo(0, revealingFraction * (document.documentElement.scrollHeight - innerHeight));
		return;
	}
	if (part.dataset.fold !== undefined) unfold(part.dataset.fold);
	const el = lineElement(part, line) || part;
	const inCode = part.querySelector(":scope > .ln") && codeThreads(part, line, false);
	const threads = inCode
		? inCode
		: el.tagName === "TR" && el.nextElementSibling && el.nextElementSibling.matches(".line-threads")
			? el.nextElementSibling
			: el.tagName === "LI"
				? el.querySelector(":scope > .threads")
				: part.querySelector(":scope > .threads");
	const target = threads && threads.querySelector(".thread, .skeleton") ? threads : el;
	target.scrollIntoView({ block: "center", behavior: "instant" });
	return el;
}
// A search match revealed in a preview: the line or block holding it shaded
// and the text it matched marked, the last match's marks taken off first.
// Matched without case when it isn't found as typed, as rendering may have
// changed it
function markMatch(el, text) {
	for (const old of document.querySelectorAll(".preview-hit")) old.classList.remove("preview-hit");
	for (const old of document.querySelectorAll("mark.preview-match")) {
		const parent = old.parentNode;
		old.replaceWith(...old.childNodes);
		parent.normalize();
	}
	if (!el) return;
	el.classList.add("preview-hit");
	if (!text) return;
	for (const fold of [false, true]) {
		const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const value = fold ? node.nodeValue.toLowerCase() : node.nodeValue;
			const i = value.indexOf(fold ? text.toLowerCase() : text);
			if (i < 0) continue;
			const range = document.createRange();
			range.setStart(node, i);
			range.setEnd(node, i + text.length);
			const mark = document.createElement("mark");
			mark.className = "preview-match";
			range.surroundContents(mark);
			return;
		}
	}
}
addEventListener("message", ({ data }) => {
	if (data.type !== "reveal") return;
	revealingSide = data.side === "left" ? "left" : "right";
	const el = reveal((openedAt.line = revealing = data.line));
	if (typeof data.match === "string") markMatch(el, data.match);
});

`;
