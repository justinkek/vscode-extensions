// What kind of ordered marker a list item has: "number" for 1, "upper" for
// A, "lower" for a, and undefined for a bullet
function orderOf(mark) {
	if (/^\d+$/.test(mark)) return "number";
	if (/^[A-Z]$/.test(mark)) return "upper";
	if (/^[a-z]$/.test(mark)) return "lower";
	return undefined;
}

// An ordered marker moved on by some steps: 3 from 1 and 2, C from A and 2.
// Undefined for a letter past Z or z. With `by` undefined, the first of its
// kind: 1, A or a
function stepMark(mark, by) {
	const order = orderOf(mark);
	if (order === "number") return by === undefined ? 1 : Number(mark) + by;
	const first = order === "upper" ? 65 : 97;
	if (by === undefined) return String.fromCharCode(first);
	const code = Math.max(first, mark.charCodeAt(0) + by);
	return code > first + 25 ? undefined : String.fromCharCode(code);
}

// What Enter types at the end of a Markdown list item's line, given the line
// up to the cursor: a new line with the next item's marker, or, on an item
// with no text yet, nothing in place of its marker, which ends the list.
// Undefined when the line isn't a list item. The page's comment boxes use it
// too, so it's written to run as it is in the page's script.
function nextListItem(line) {
	const item = line.match(/^(\s*)(\d+|[A-Za-z])([.)])(\s+)(.*)$/) || line.match(/^(\s*)([-*+])()(\s+)(.*)$/);
	if (!item) return undefined;
	const [, indent, mark, dot, gap, text] = item;
	const task = text.match(/^\[[ xX]\](\s+(.*))?$/);
	if (!(task ? task[2] || "" : text).trim()) return { end: true };
	const next = orderOf(mark) ? stepMark(mark, 1) : mark;
	if (next === undefined) return { insert: "\n" + indent };
	return { insert: "\n" + indent + next + dot + gap + (task ? "[ ] " : "") };
}

// Enter with the cursor at a line and column of these lines, in a list: one
// replacement from `from` to `to` (each [line, column]) and where the cursor
// goes after it. A numbered item started or ended part-way through a list
// renumbers the items after it at its indent, up to the first line at that
// indent that isn't one of them; blank and more indented lines between them
// are passed over. A lettered item other than A or a is in a list only under
// another lettered item, so a line such as "I. Introduction" isn't one. A
// letter past Z or z starts a plain line and re-letters nothing. Undefined
// when Enter there isn't in a list.
function enterInList(lines, line, character) {
	const own = lines[line];
	let item = nextListItem(own.slice(0, character));
	if (!item) return undefined;
	const lettered = listItemOf(own);
	if (lettered && /^[B-Zb-z]$/.test(lettered.mark)) {
		let above;
		for (let n = line - 1; n >= 0; n--) {
			const text = lines[n];
			const depth = text.match(/^\s*/)[0].length;
			if (!text.trim() || depth > lettered.indent.length) continue;
			above = depth === lettered.indent.length && listItemOf(text);
			break;
		}
		if (!above || orderOf(above.mark) !== orderOf(lettered.mark) || above.dot !== lettered.dot) return undefined;
	}
	// An empty nested item moves out a level instead of ending the list
	if (item.end && /^\s/.test(own) && !own.slice(character).trim()) {
		const out = tabInList(lines, line, line, true);
		if (out && out.text !== undefined) return { from: out.from, to: out.to, text: out.text, cursor: [line, out.lines[line].length] };
	}
	const following = [];
	const numbered = own.match(/^(\s*)(\d+|[A-Za-z])([.)])/);
	if (numbered) {
		const [, indent, number, dot] = numbered;
		let step = item.end ? 0 : 2;
		const passed = [];
		for (let n = line + 1; n < lines.length; n++) {
			const text = lines[n];
			if (!text.trim() || text.match(/^\s*/)[0].length > indent.length) {
				passed.push(text);
				continue;
			}
			const next = text.match(/^(\s*)(\d+|[A-Za-z])([.)])(\s.*|$)/);
			if (!next || next[1] !== indent || next[3] !== dot || orderOf(next[2]) !== orderOf(number)) break;
			const mark = stepMark(number, step++);
			if (mark === undefined) {
				item = { insert: "\n" + indent };
				following.length = 0;
				break;
			}
			following.push(...passed, indent + mark + dot + next[4]);
			passed.length = 0;
		}
	}
	const from = item.end ? [line, 0] : [line, character];
	const head = item.end ? "" : item.insert;
	const cursor = item.end ? [line, 0] : [line + 1, item.insert.length - 1];
	if (!following.length) return { from, to: [line, character], text: head, cursor };
	const last = line + following.length;
	return { from, to: [last, lines[last].length], text: head + own.slice(character) + "\n" + following.join("\n"), cursor };
}

// A list item's line split up: its indent, its marker ("1", "-"), the dot or
// bracket after a number, the gap before its text, and its text. Undefined
// for a line that isn't an item
function listItemOf(line) {
	const item = line.match(/^(\s*)(\d+|[A-Za-z])([.)])(\s+)/) || line.match(/^(\s*)([-*+])()(\s+)/);
	return item ? { indent: item[1], mark: item[2], dot: item[3], gap: item[4], rest: line.slice(item[0].length) } : undefined;
}

// The marker an ordered item like `mark` takes at this indent at a line: the
// one after the item above it at that indent, passing over blank and more
// indented lines, or the first of its kind (1, A or a) when there's none
function numberAt(lines, line, indent, dot, mark = "1") {
	for (let n = line - 1; n >= 0; n--) {
		const text = lines[n];
		const depth = text.match(/^\s*/)[0].length;
		if (!text.trim() || depth > indent.length) continue;
		const item = listItemOf(text);
		return depth === indent.length && item && orderOf(item.mark) === orderOf(mark) && item.dot === dot ? stepMark(item.mark, 1) || mark : stepMark(mark);
	}
	return stepMark(mark);
}

// Renumbers the numbered items after a line's own item at its indent, up to
// the first line at that indent that isn't one of them
function renumberAfter(lines, line) {
	const own = listItemOf(lines[line] || "");
	if (!own || !orderOf(own.mark)) return;
	let step = 1;
	for (let n = line + 1; n < lines.length; n++) {
		const text = lines[n];
		if (!text.trim() || text.match(/^\s*/)[0].length > own.indent.length) continue;
		const next = listItemOf(text);
		if (!next || next.indent !== own.indent || next.dot !== own.dot || orderOf(next.mark) !== orderOf(own.mark)) return;
		const mark = stepMark(own.mark, step++);
		if (mark === undefined) return;
		lines[n] = next.indent + mark + next.dot + next.gap + next.rest;
	}
}

// Tab, or Shift+Tab with outdent, on the list items from line start to line
// end: each moves in a level, under the text of the item above it, or out to
// its parent's level. A numbered item takes the next number at its new
// level, 1 when it starts one, and the items after it at both levels are
// renumbered. One replacement from `from` to `to` (each [line, column]),
// with `lines` as they are after it and shift(line, column) for where a
// column moves to. Just { lines, shift } when there are items but none can
// move, and undefined when no line there is an item, so Tab does what it
// would anyway
function tabInList(lines, start, end, outdent) {
	const after = lines.slice();
	const moved = {};
	let items = 0;
	const depthOf = (text) => text.match(/^\s*/)[0].length;
	for (let line = start; line <= end; line++) {
		const item = listItemOf(after[line]);
		if (!item) continue;
		items++;
		let indent;
		if (outdent) {
			if (!item.indent) continue;
			indent = "";
			for (let n = line - 1; n >= 0; n--) {
				if (!after[n].trim() || depthOf(after[n]) >= item.indent.length) continue;
				const above = listItemOf(after[n]);
				if (above) indent = above.indent;
				break;
			}
		} else {
			let width = item.mark.length + item.dot.length + item.gap.length;
			for (let n = line - 1; n >= 0; n--) {
				const text = after[n];
				if (!text.trim() || depthOf(text) > item.indent.length) continue;
				const above = listItemOf(text);
				if (depthOf(text) === item.indent.length && above) width = above.mark.length + above.dot.length + above.gap.length;
				break;
			}
			indent = item.indent + " ".repeat(width);
		}
		const mark = orderOf(item.mark) ? numberAt(after, line, indent, item.dot, item.mark) : item.mark;
		const old = after[line];
		after[line] = indent + mark + item.dot + item.gap + item.rest;
		moved[line] = { oldHead: old.length - item.rest.length, newHead: after[line].length - item.rest.length, newIndent: indent.length };
		renumberAfter(after, line);
		// The level it left goes on counting without it
		for (let n = line - 1; n >= 0; n--) {
			if (!after[n].trim() || depthOf(after[n]) > item.indent.length) continue;
			if (depthOf(after[n]) === item.indent.length) renumberAfter(after, n);
			break;
		}
	}
	if (!items) return undefined;
	const shift = (line, column) => {
		const m = moved[line];
		if (!m) return column;
		return column >= m.oldHead ? column + m.newHead - m.oldHead : Math.min(column, m.newIndent);
	};
	let first = 0;
	while (first < lines.length && lines[first] === after[first]) first++;
	if (first === lines.length) return { lines: after, shift };
	let last = lines.length - 1;
	while (lines[last] === after[last]) last--;
	return { from: [first, 0], to: [last, lines[last].length], text: after.slice(first, last + 1).join("\n"), lines: after, shift };
}

// Whether a line sits inside a fenced code block, from the lines above it
function inFence(lines) {
	let fence;
	for (const line of lines) {
		const mark = line.match(/^\s*(`{3,}|~{3,})/);
		if (!mark) continue;
		if (!fence) fence = mark[1];
		else if (mark[1][0] === fence[0] && mark[1].length >= fence.length) fence = undefined;
	}
	return !!fence;
}

module.exports = { orderOf, stepMark, nextListItem, enterInList, inFence, tabInList, listItemOf, numberAt, renumberAfter };
