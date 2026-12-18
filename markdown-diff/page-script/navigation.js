// The scroll bar's marks, the pinned headings, where you are, links and Cmd+click: part of the page's script (see page.js), run in the page in
// order after the parts before it
module.exports = String.raw`function drawRuler() {
	numberLines();
	const height = document.documentElement.scrollHeight;
	ruler.innerHTML = "";
	// One mark per stretch of changed text and lane: marks closer than a line
	// apart join, so see-through marks never overlap, while a list with one
	// changed item far below an added section gets two short marks, not one
	// long one
	const GAP = 24;
	for (const rows of changes) {
		const boxes = {};
		const extend = (el, lane) => {
			const box = el.getBoundingClientRect();
			(boxes[lane] || (boxes[lane] = [])).push({ top: box.top + scrollY, bottom: box.bottom + scrollY });
		};
		for (const el of cellsOf(rows)) {
			if (el.classList.contains("empty")) continue;
			// A side's own lane; inline, both. A changed block marks only its
			// removed (left) and added (right) words, lines or rows.
			const side = el.dataset.side;
			if (el.classList.contains("changed")) {
				if (side !== "right") for (const m of el.querySelectorAll("del, .dl.removed, tr.removed")) extend(m, "left");
				if (side !== "left") for (const m of el.querySelectorAll("ins, .dl.added, tr.added")) extend(m, "right");
				continue;
			}
			if (side !== "right" && !el.classList.contains("added")) extend(el, "left");
			if (side !== "left" && !el.classList.contains("removed")) extend(el, "right");
		}
		for (const [lane, list] of Object.entries(boxes)) {
			const spans = [];
			for (const box of list.sort((a, b) => a.top - b.top)) {
				const last = spans[spans.length - 1];
				if (last && box.top - last.bottom < GAP) last.bottom = Math.max(last.bottom, box.bottom);
				else spans.push({ ...box });
			}
			for (const span of spans) {
				const m = document.createElement("div");
				m.className = "mark " + lane;
				m.style.top = (span.top / height) * 100 + "%";
				m.style.height = ((span.bottom - span.top) / height) * 100 + "%";
				ruler.append(m);
			}
		}
	}
	ruler.append(thumb);
	drawThumb();
}
// Clicking the bar centres the screen there; dragging the thumb scrolls
let drag;
ruler.addEventListener("mousedown", (e) => {
	e.preventDefault();
	const height = document.documentElement.scrollHeight;
	if (e.target !== thumb) scrollTo({ top: (e.clientY / innerHeight) * height - innerHeight / 2 });
	drag = { y: e.clientY, from: scrollY };
	ruler.classList.add("dragging");
});
addEventListener("mousemove", (e) => {
	if (!drag) return;
	scrollTo({ top: drag.from + ((e.clientY - drag.y) / innerHeight) * document.documentElement.scrollHeight });
});
addEventListener("mouseup", () => {
	drag = undefined;
	ruler.classList.remove("dragging");
});

// The headings each side is under, pinned at the top once they scroll away,
// one line per level (#, then ##, then ###), as a text diff's sticky scroll
const sticky = document.getElementById("sticky");
const LINE = 22;
// The Outdated bar stays pinned at the top too, with the headings under it
const outdatedBar = document.getElementById("outdated");
const fileComments = document.getElementById("file-comments");
const pinnedTop = () => (outdatedBar ? Math.max(0, outdatedBar.getBoundingClientRect().bottom) : 0);
// Where the page under everything pinned at the top starts
function pinnedBottom() {
	const headings = sticky.classList.contains("none") ? 0 : sticky.getBoundingClientRect().bottom;
	return Math.max(pinnedTop(), headings);
}
// A heading in a folded run isn't drawn, so it sits where the run's bar is
function headingTop(h) {
	const folded = h.closest(".part.folded");
	const bar = folded && shown().querySelector('.fold-bar[data-fold="' + folded.dataset.fold + '"]');
	return (bar || h).getBoundingClientRect().top;
}
function headingsAbove(side, top) {
	const chain = [];
	for (const h of shown().querySelectorAll('[data-side="' + side + '"] :is(h1, h2, h3, h4, h5, h6)')) {
		if (headingTop(h) > top) break;
		const level = Number(h.tagName[1]);
		while (chain.length && chain[chain.length - 1].level >= level) chain.pop();
		chain.push({ level, text: h.textContent });
	}
	return chain;
}
function drawSticky() {
	const inline = document.body.classList.contains("inline");
	const sides = inline ? ["inline"] : ["left", "right"];
	// Headings count as passed once they're under the pinned lines, which
	// depend on how many there are, so this settles in a few rounds
	const top = pinnedTop();
	document.body.style.setProperty("--pinned-top", top + "px");
	let chains = sides.map(() => []);
	for (let round = 0; round < 4; round++) {
		const lines = Math.max(...chains.map((c) => c.length));
		chains = sides.map((side) => headingsAbove(side, top + lines * LINE + 4));
	}
	const html = (chain) => chain.map((h) => '<div class="line">' + "#".repeat(h.level) + " " + h.text.replace(/&/g, "&amp;").replace(/</g, "&lt;") + "</div>").join("");
	sticky.querySelector(".left").innerHTML = html(chains[0]);
	sticky.querySelector(".right").innerHTML = inline ? "" : html(chains[1]);
	// Comment on file stays at hand: once the button above the blocks is
	// under the pinned lines, a copy shows at their right, left of the find box
	const lines = Math.max(1, ...chains.map((c) => c.length));
	const body = document.body.classList;
	const fileButton = !body.contains("html-page") && body.contains("comments") && body.contains("can-add") && fileComments.getBoundingClientRect().bottom < top + lines * LINE + 8;
	sticky.classList.toggle("file-button", fileButton);
	const find = document.getElementById("find");
	const findBox = find && !find.hidden && find.getBoundingClientRect();
	sticky.style.setProperty("--file-button-right", findBox && findBox.bottom > top + 3 ?innerWidth - findBox.left + 8 + "px" : "26px");
	sticky.classList.toggle("none", chains.every((c) => !c.length) && !fileButton);
	// A heading or link scrolled to the top lands under the pinned lines
	document.documentElement.style.scrollPaddingTop = pinnedBottom() + "px";
}
// The find box opening or closing moves Comment on file's copy beside it
new MutationObserver(() => drawSticky()).observe(document.getElementById("find"), { attributes: true, attributeFilter: ["hidden"] });
addEventListener("scroll", () => {
	drawThumb();
	drawSticky();
	// Kept for when the page is drawn again after the file changes
	vscode.setState({ ...vscode.getState(), scrollY });
	tellPosition();
});
// The block in the middle of the screen, by its first line of the new side,
// and how far down the page is, so a page of the same file opened next, as
// Timeline's next entry, opens at the same place
let positionTimer;
function tellPosition() {
	clearTimeout(positionTimer);
	positionTimer = setTimeout(() => {
		let part;
		for (const p of shown().querySelectorAll('.part[data-line][data-comment-side="right"]'))
			if (p.getBoundingClientRect().top <= innerHeight / 2) part = p;
		const room = document.documentElement.scrollHeight - innerHeight;
		vscode.postMessage({ type: "position", line: part ? Number(part.dataset.line) : 1, fraction: room > 0 ? scrollY / room : 0 });
	}, 150);
}

// Links: one to a heading scrolls to it on the side in view; others go to
// VS Code, which opens web addresses in the browser and files in the editor.
// Caught first and stopped there: VS Code's own link handling in the page
// would otherwise send the link, made absolute against the page's internal
// address, to the browser.
addEventListener("click", (e) => {
	const link = e.target.closest("a[href]");
	if (!link) return;
	e.preventDefault();
	e.stopImmediatePropagation();
	const href = link.getAttribute("href");
	if (href.startsWith("#")) {
		const side = link.closest("[data-side]");
		const scope = side ? shown().querySelectorAll('[data-side="' + side.dataset.side + '"]') : [shown()];
		for (const el of scope) {
			const target = el.querySelector('[id="' + CSS.escape(decodeURIComponent(href.slice(1))) + '"]');
			if (!target) continue;
			const folded = target.closest(".part.folded");
			if (folded) unfold(folded.dataset.fold), drawRuler();
			return target.scrollIntoView({ block: "start" });
		}
		return;
	}
	vscode.postMessage({ type: "link", href });
}, true);

document.addEventListener("click", (e) => {
	const bar = e.target.closest(".fold-bar");
	if (bar) unfold(bar.dataset.fold), drawRuler();
});

// Cmd+clicking a block opens the text diff at its line, unless it's on a
// link or in a comment; double and triple clicks are left to select words
// and lines
document.addEventListener("click", (e) => {
	if (!e.metaKey || e.target.closest("a[href], .thread, .new-comment, textarea, button")) return;
	const part = e.target.closest(".part[data-line]");
	if (!part) return;
	e.preventDefault();
	vscode.postMessage({ type: "open", row: Number(part.dataset.row) });
});

`;
