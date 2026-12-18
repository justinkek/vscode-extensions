// Each line's number beside its block, the numbers' width, and folds opening: part of the page's script (see page.js), run in the page in
// order after the parts before it
module.exports = String.raw`// Where a line number's baseline goes for each [element, part], from the top
// of part: the baseline of the element's first line of text, found with an
// empty inline box put just before the text for a moment, raised for larger
// text so the number's middle is level with the middle of the text's
// capitals. Every box goes in before any is measured, as measuring lays the
// whole page out again after each change to it
function baselinesOf(items) {
	const texts = items.map(([el]) => {
		const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
			acceptNode: (n) => (n.data.trim() && !n.parentElement.closest(".lines, .ln, .add, .threads, .blame, .mermaid-diagram, .mermaid-tools, .mermaid-block > pre[hidden]") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP),
		});
		return walker.nextNode();
	});
	// A list inside an item is its first element until a box goes in before
	// it, and the preview's styles space a first one differently: each keeps
	// its own margins, so the items under it stay where they are
	const lists = [...new Set(texts.map((text) => text && text.parentElement.firstElementChild).filter((el) => el && el.matches("ul, ol")))].map((list) => {
		const { marginTop, marginBottom } = getComputedStyle(list);
		return { list, was: [list.style.marginTop, list.style.marginBottom], marginTop, marginBottom };
	});
	for (const { list, marginTop, marginBottom } of lists) Object.assign(list.style, { marginTop, marginBottom });
	const probes = texts.map((text) => {
		if (!text) return undefined;
		const probe = document.createElement("span");
		probe.style.cssText = "display: inline-block; width: 0; height: 0; vertical-align: baseline";
		text.before(probe);
		return probe;
	});
	const tops = items.map(([el, part], i) => {
		const probe = probes[i];
		const top = part.getBoundingClientRect().top;
		if (!probe) return el.getBoundingClientRect().top - top;
		const size = parseFloat(getComputedStyle(probe.parentElement).fontSize);
		return probe.getBoundingClientRect().top - top - Math.max(0, size - 11) * 0.35;
	});
	probes.forEach((probe) => probe && probe.remove());
	for (const { list, was } of lists) [list.style.marginTop, list.style.marginBottom] = was;
	return tops;
}
const firstBaseline = (el, part) => baselinesOf([[el, part]])[0] + "px";
// The height of one line of an element's text, for placing a number on each
// of its lines in turn
// A code block, marked on its <pre> or, as VS Code's renderer marks a fenced
// one, on the <code> inside it
const codeBlockOf = (el) => (el.tagName === "PRE" ? el : el.tagName === "CODE" && el.parentElement.tagName === "PRE" ? el.parentElement : null);
function lineHeightOf(el, measuredFonts) {
	const pre = codeBlockOf(el);
	const text = pre ? pre.querySelector("code") || pre : el;
	const style = getComputedStyle(text);
	const height = parseFloat(style.lineHeight);
	if (Number.isFinite(height)) return height;
	// A line height of "normal" depends on the font, so measured, once a font
	const font = style.font;
	if (font && measuredFonts.has(font)) return measuredFonts.get(font);
	const probe = document.createElement("span");
	probe.style.cssText = "display: inline-block; width: 0";
	probe.textContent = "X";
	text.append(probe);
	const measured = probe.getBoundingClientRect().height;
	probe.remove();
	measuredFonts.set(font, measured);
	return measured;
}
// Whether a mark the renderer puts before a block of HTML has nothing drawn
// after it, as for an HTML comment: no text and no box up to the next
// element it records
function drawsNothing(el) {
	if (el.tagName !== "DIV" || el.firstChild) return false;
	for (let n = el.nextSibling; n; n = n.nextSibling) {
		if (n.nodeType === Node.TEXT_NODE && n.data.trim()) return false;
		if (n.nodeType !== Node.ELEMENT_NODE) continue;
		if (n.matches(".code-line[data-line], .threads") || n.querySelector(".code-line[data-line]")) return true;
		const box = n.getBoundingClientRect();
		if (box.width || box.height) return false;
	}
	return true;
}
// Whether a block draws nothing at all, as a link's reference or an HTML
// comment on its own
function partDrawsNothing(part) {
	for (const n of part.childNodes) {
		if (n.nodeType === Node.TEXT_NODE && n.data.trim()) return false;
		if (n.nodeType !== Node.ELEMENT_NODE || n.matches(".lines, .add, .threads, .blame, .ln")) continue;
		const box = n.getBoundingClientRect();
		if (box.width && box.height) return false;
	}
	return true;
}
// Each line of Markdown a block covers, numbered as a text editor numbers
// it: every element the renderer records (a paragraph, list item, heading,
// table row or code block) from its first line, and each further line of it
// on the rows below, so a code block numbers each of its lines and a
// paragraph over three lines of Markdown gets three numbers. Blank lines, a
// table's |---| line and HTML that draws nothing show no text, so get no
// number. The elements a block numbers, each with its line and the further
// lines of it
function numberedSpans(part) {
	const base = Number(part.dataset.line);
	const side = part.dataset.commentSide === "left" ? "left" : "right";
	const source = (typeof sourceLines !== "undefined" && sourceLines[side]) || [];
	const textOf = (line) => source[line - 1];
	const [, end = base] = (part.querySelector(":scope > .lines")?.textContent || "").split("-").map(Number);
	const elements = [];
	const seen = new Set();
	for (const mark of part.querySelectorAll(".code-line[data-line]")) {
		if (mark.closest(".threads")) continue;
		const line = base + Number(mark.dataset.line);
		if (seen.has(line)) continue;
		seen.add(line);
		// The mark before a <details> numbers the line its summary is drawn on
		const next = mark.tagName === "DIV" && !mark.firstChild && mark.nextElementSibling;
		const el = (next && next.tagName === "DETAILS" && next.querySelector(":scope > summary")) || mark;
		elements.push({ el, line });
	}
	elements.sort((a, b) => a.line - b.line);
	// The line under each table's header row: its |---| line
	const silent = new Set();
	for (const table of part.querySelectorAll("table.code-line[data-line]")) if (!table.closest(".threads")) silent.add(base + Number(table.dataset.line) + 1);
	// Each element's further lines, up to the next element's first or the
	// block's last, that have text on them
	const spans = elements.map(({ el, line }, i) => {
		// A line in a closed <details> shows nothing until it opens
		if (drawsNothing(el) || el.closest("details:not([open]) > :not(summary)")) return { el, line, more: [], hidden: true };
		// A mermaid diagram is one place: a comment on it is on the block
		// it draws, as GitHub's rich view takes one, so the block keeps its range
		if (el.matches(".mermaid-diagram")) return { el, line, more: [], text: textOf(line) };
		// A changed code block's line is one line: each of its lines has its own number
		const last = el.closest(".diff-code") ? line : i + 1 < elements.length ? elements[i + 1].line - 1 : end;
		const more = [];
		for (let n = line + 1; n <= last; n++) {
			const text = textOf(n);
			if (text === undefined || !text.trim() || silent.has(n)) continue;
			more.push(n);
		}
		return { el, line, more, text: textOf(line) };
	});
	return spans;
}
// Each block's numbered lines, each with the top of its row, from the top of
// the block. What's read from the page is read for every block before
// anything is changed, so the page is laid out again a few times in all
// rather than a few times a block
function numberedRows(parts) {
	const blocks = parts.map((part) => ({ part, spans: numberedSpans(part) }));
	const all = blocks.flatMap(({ part, spans }) => spans.map((span) => Object.assign(span, { part })));
	const roomOf = (span) => codeBlockOf(span.el) || span.el;
	// Room for each further line first, as that moves the elements below:
	// a code block's fences in its padding, any other element as tall as its
	// lines, so no two numbers share a row
	for (const span of all) {
		const room = roomOf(span);
		if (!room.dataset.roomFor) continue;
		room.style.minHeight = room.style.paddingTop = room.style.paddingBottom = "";
		delete room.dataset.roomFor;
	}
	const measuredFonts = new Map();
	for (const span of all) {
		if (!span.more.length) continue;
		span.height = lineHeightOf(span.el, measuredFonts);
		if (span.el.closest(".diff-code")) continue;
		const pre = codeBlockOf(span.el);
		span.fenced = !!pre && /^\s*(\x60{3}|~{3})/.test(span.text || "");
		const room = {};
		if (span.fenced) {
			const pad = getComputedStyle(pre);
			if (parseFloat(pad.paddingTop) < span.height) room.paddingTop = span.height + "px";
			if (parseFloat(pad.paddingBottom) < span.height) room.paddingBottom = span.height + "px";
		} else if (!pre && !span.el.querySelector(".code-line[data-line]")) room.minHeight = (span.more.at(-1) - span.line + 1) * span.height + "px";
		span.room = room;
	}
	for (const span of all) {
		if (!span.room) continue;
		const room = roomOf(span);
		Object.assign(room.style, span.room);
		room.dataset.roomFor = "1";
	}
	const drawn = all.filter((span) => !span.hidden);
	baselinesOf(drawn.map((span) => [span.el, span.part])).forEach((top, i) => (drawn[i].top = top));
	for (const span of drawn) {
		const pre = span.more.length && !span.el.closest(".diff-code") && codeBlockOf(span.el);
		span.boxes = pre ? [...pre.querySelectorAll(".code-threads")].map((row) => ({ line: Number(row.dataset.line), height: row.getBoundingClientRect().height })) : [];
	}
	return blocks.map(({ spans }) => {
		const rows = [];
		for (const { hidden, fenced, line, more, top, height, boxes = [] } of spans) {
			if (hidden) continue;
			// A fenced block's first line of code is the line after its opening fence
			const offset = fenced ? -1 : 0;
			const below = (n) => boxes.reduce((sum, box) => sum + (box.line < n ? box.height : 0), 0);
			const shift = below(line - offset);
			rows.push({ line, top: (fenced ? top - height : top) - (fenced ? shift : 0) });
			for (const n of more) rows.push({ line: n, top: top + (n - line + offset) * height + below(n) - shift });
		}
		return rows;
	});
}
// Each line a block covers gets its own line number, on its own row, in
// place of the block's range
function numberLines() {
	const ranges = [];
	for (const part of shown().querySelectorAll(".part")) {
		const range = part.querySelector(":scope > .lines");
		const first = part.querySelector(":scope > :not(.lines, .add, .threads, .blame)");
		ranges.push({ part, range, first, add: part.querySelector(":scope > .add") });
	}
	const placed = ranges.filter(({ range, first }) => range && first);
	const tops = baselinesOf(placed.map(({ first, part }) => [first, part]));
	placed.forEach(({ range }, i) => (range.style.top = tops[i] + "px"));
	for (const { range, add } of ranges)
		if (add && range) {
			add.style.top = range.style.top;
			delete add.dataset.line;
		}
	const parts = [...shown().querySelectorAll(".part[data-numbered]")];
	for (const part of parts) part.querySelectorAll(":scope > .ln").forEach((el) => el.remove());
	const rows = numberedRows(parts);
	const numbered = parts.map((part, i) => {
		// A changed code block is numbered by its lines even with only one, so
		// the + comments on that line rather than on the block and its fences
		const byLine = rows[i].length > 1 || (rows[i].length === 1 && !!part.querySelector(".diff-code .code-line"));
		return { part, byLine, hideRange: byLine || partDrawsNothing(part) };
	});
	numbered.forEach(({ part, byLine, hideRange }, i) => {
		const range = part.querySelector(":scope > .lines");
		if (range) range.hidden = hideRange;
		if (!byLine) return;
		part.append(
			...rows[i].map(({ line, top }) => {
				const label = document.createElement("div");
				label.className = "ln";
				label.textContent = line;
				label.style.top = top + "px";
				return label;
			}),
		);
	});
	numbersWidth();
	joinBlame();
	changeBars();
}
// A changed block numbered line by line marks only its changed lines in the
// margin: a table's changed rows, a code block's changed lines, and a list
// item or paragraph with words taken out or put in. Side by side, a bar is
// the side's colour; inline, red for words taken out, green for words put in
// and blue for both. A block with no such line keeps its one bar
function changeBars() {
	const REMOVED = "tr.removed, .dl.removed, .item-removed";
	const ADDED = "tr.added, .dl.added, .item-added";
	const BOTH = "tr.row-changed, .dl.changed";
	const parts = [...shown().querySelectorAll(".part")];
	for (const part of parts) {
		part.querySelectorAll(":scope > :is(.change-bar, .change-tint)").forEach((el) => el.remove());
		part.classList.remove("bars-by-line");
	}
	const own = (el) => !el.closest(".threads");
	const marked = (part) => {
		const lines = new Map();
		for (const el of part.querySelectorAll(REMOVED)) if (own(el)) lines.set(el, "removed");
		for (const el of part.querySelectorAll(ADDED)) if (own(el)) lines.set(el, "added");
		for (const el of part.querySelectorAll(BOTH)) if (own(el)) lines.set(el, "modified");
		for (const mark of part.querySelectorAll("del, ins")) {
			if (!own(mark) || mark.closest(".diff-code, tr")) continue;
			const line = mark.closest(".code-line");
			if (!line || !part.contains(line)) continue;
			const kind = mark.tagName === "DEL" ? "removed" : "added";
			const was = lines.get(line);
			lines.set(line, !was || was === kind ? kind : "modified");
		}
		return lines;
	};
	// A side that only lost or only gained words has none of its own marked:
	// its changed line is the one in the other side's place, when both sides
	// have as many lines of that kind
	const mirrored = (part) => {
		const lines = new Map();
		const other = shown().querySelector('.part[data-row="' + part.dataset.row + '"][data-side="' + (part.dataset.side === "left" ? "right" : "left") + '"]');
		if (!other) return lines;
		for (const el of marked(other).keys()) {
			const alike = (root) => [...root.querySelectorAll(el.tagName + ".code-line")].filter(own);
			const there = alike(other);
			const here = alike(part);
			const at = there.indexOf(el);
			if (at >= 0 && there.length === here.length) lines.set(here[at], "modified");
		}
		return lines;
	};
	// Every block measured before any bar is drawn, as above
	const drawn = [];
	for (const part of parts) {
		const block = [...part.classList].find((name) => /^change-/.test(name));
		if (!block || !part.matches(".changed")) continue;
		let lines = marked(part);
		if (!lines.size && block === "change-modified" && part.dataset.side !== "inline") lines = mirrored(part);
		if (!lines.size) continue;
		const top = part.getBoundingClientRect().top;
		const side = part.dataset.side;
		// Side by side, a changed list or paragraph is tinted on its changed
		// lines only, as a text diff tints a changed line, not down its whole height
		const tinted = side !== "inline" && !part.querySelector(".diff-code, table");
		const bars = [...lines].flatMap(([el, kind]) => {
			const box = el.getBoundingClientRect();
			const nested = [...el.querySelectorAll(":scope > ul, :scope > ol")][0];
			const bottom = nested ? nested.getBoundingClientRect().top : box.bottom;
			const place = (name) => {
				const div = document.createElement("div");
				div.className = name;
				div.style.top = box.top - top + "px";
				div.style.height = Math.max(bottom - box.top, 1) + "px";
				return div;
			};
			const bar = place("change-bar " + (side === "inline" ? "change-" + kind : block));
			return tinted ? [bar, place("change-tint " + block)] : [bar];
		});
		drawn.push([part, bars]);
	}
	for (const [part, bars] of drawn) {
		part.classList.add("bars-by-line");
		part.append(...bars);
	}
}
// The numbers' column as wide as the widest number shown, in the editor's
// font, as a text editor sizes it: a block's range, such as 11-13, counts
// whole, so it never runs under the + beside it
function numbersWidth() {
	let widest = "9";
	for (const el of document.querySelectorAll(".part > .lines, .part > .ln"))
		if (!el.hidden && el.textContent.length > widest.length) widest = el.textContent;
	const probe = document.createElement("div");
	probe.className = "ln";
	probe.style.cssText = "visibility: hidden; width: auto";
	probe.textContent = widest.replace(/\d/g, "9");
	document.body.append(probe);
	const width = Math.max(probe.getBoundingClientRect().width, 20);
	probe.remove();
	const value = Math.ceil(width) + "px";
	if (document.body.style.getPropertyValue("--ln-width") !== value) document.body.style.setProperty("--ln-width", value);
}

// A <details> opened or closed shows or hides its lines, so their numbers
// and the bar's marks follow. Its toggle doesn't bubble, so it's caught on
// the way down.
document.addEventListener("toggle", (e) => e.target.matches && e.target.matches(".part details") && drawRuler(), true);

// A fold's blocks shown, or every fold's: from its bar, for a comment in it,
// and for Find
function unfold(k) {
	const which = k === undefined ? "" : '[data-fold="' + k + '"]';
	document.querySelectorAll(".part.folded" + which).forEach((el) => el.classList.remove("folded"));
	document.querySelectorAll(".fold-bar" + which).forEach((el) => el.remove());
	// Kept, so they stay open when the same html loads again
	opened.add(k === undefined ? "all" : String(k));
	vscode.setState({ ...vscode.getState(), opened: { drawn: DRAWN, folds: [...opened] } });
}
const opened = new Set();
if (keptAt.opened && keptAt.opened.drawn === DRAWN) for (const k of keptAt.opened.folds) unfold(k === "all" ? undefined : k);

`;
