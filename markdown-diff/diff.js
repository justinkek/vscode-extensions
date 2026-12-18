// The rendered diff's decisions that don't need VS Code, so the tests can
// check them with plain Node: how a Markdown file splits into blocks, which
// blocks were kept, removed, added or changed, and, inside a changed
// paragraph, which words.
const { steps } = require("../shared/steps");

// A Markdown file's blocks: runs of lines between blank lines, with a fenced
// code block, and a <details> block up to its </details>, kept whole even
// when it has blank lines inside, as the browser nests what a details holds
// only when it renders in one piece. Each block is
// { text, start, end }, start and end being its first and last line numbers.
// Front matter, from a --- first line to its closing --- or ..., is one block
// too.
function blocksWithLines(text) {
	const blocks = [];
	let current = [];
	let start = 0;
	let fence;
	let details = 0;
	let n = 0;
	const flush = () => {
		if (details > 0) return;
		if (current.length) blocks.push({ text: current.join("\n"), start, end: start + current.length - 1 });
		current = [];
	};
	const all = text.replace(/\r\n/g, "\n").split("\n");
	const frontMatterEnd = /^---\s*$/.test(all[0]) ? all.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l)) : -1;
	for (const line of all) {
		n++;
		if (!current.length) start = n;
		if (n - 1 <= frontMatterEnd) {
			current.push(line);
			if (n - 1 === frontMatterEnd) flush();
			continue;
		}
		const mark = (line.match(/^\s*(`{3,}|~{3,})/) || [])[1];
		if (fence) {
			current.push(line);
			if (mark && mark[0] === fence[0] && mark.length >= fence.length) {
				fence = undefined;
				flush();
			}
		} else if (mark) {
			flush();
			fence = mark;
			current.push(line);
		} else if (details) {
			current.push(line);
			details = Math.max(0, details + count(line, /<details\b/gi) - count(line, /<\/details\s*>/gi));
			if (!details) flush();
		} else if (!line.trim()) flush();
		else {
			if (!current.length && /^\s*<details\b/i.test(line)) details = Math.max(0, count(line, /<details\b/gi) - count(line, /<\/details\s*>/gi));
			current.push(line);
		}
	}
	details = 0;
	flush();
	return joinLists(blocks);
}
const count = (line, tag) => (line.match(tag) || []).length;

// A list stays one block, as VS Code's preview renders it: a block that
// starts with a list item takes the blocks after it that are further items or
// are indented under one (paragraphs, code), up to the next block that isn't.
// Its text keeps the lines between them, blank ones included.
const LIST_ITEM = /^ {0,3}(\d+[.)]|[-*+])\s/;
function joinLists(blocks) {
	const out = [];
	for (const block of blocks) {
		const last = out[out.length - 1];
		const continues = LIST_ITEM.test(block.text) || /^ {2,}\S/.test(block.text);
		if (last && last.list && continues) {
			last.text += "\n".repeat(block.start - last.end) + block.text;
			last.end = block.end;
		} else out.push({ ...block, list: LIST_ITEM.test(block.text) });
	}
	return out.map(({ text, start, end }) => ({ text, start, end }));
}

function splitBlocks(text) {
	return blocksWithLines(text).map((b) => b.text);
}

// The lines of each side GitHub takes a new comment on: the lines the diff
// changes and the unchanged lines within context of them, as git's diff
// shows them in its hunks. { left, right }, each a list of [start, end],
// 1-based and in order. Undefined when the changed middle of the two texts
// is too long to compare, so nothing is held back.
function commentableLines(before, after, context = 3, most = 4e6) {
	let head = 0;
	while (head < before.length && head < after.length && before[head] === after[head]) head++;
	let tail = 0;
	while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
	const a = before.slice(head, before.length - tail);
	const b = after.slice(head, after.length - tail);
	if (a.length * b.length > most) return undefined;
	const entries = [];
	for (let i = 0; i < head; i++) entries.push({ kind: "same", a: i, b: i });
	for (const step of steps(a, b))
		entries.push({ kind: step.kind, a: step.a === undefined ? undefined : step.a + head, b: step.b === undefined ? undefined : step.b + head });
	for (let i = tail; i > 0; i--) entries.push({ kind: "same", a: before.length - i, b: after.length - i });
	// How far each entry is from the nearest change, in entries
	const far = entries.map(() => Infinity);
	let last = -Infinity;
	entries.forEach((e, i) => {
		if (e.kind !== "same") last = i;
		far[i] = i - last;
	});
	last = Infinity;
	for (let i = entries.length - 1; i >= 0; i--) {
		if (entries[i].kind !== "same") last = i;
		far[i] = Math.min(far[i], last - i);
	}
	const ranges = { left: [], right: [] };
	const add = (list, line) => {
		const prev = list[list.length - 1];
		if (prev && prev[1] === line - 1) prev[1] = line;
		else list.push([line, line]);
	};
	entries.forEach((e, i) => {
		if (far[i] > context) return;
		if (e.a !== undefined) add(ranges.left, e.a + 1);
		if (e.b !== undefined) add(ranges.right, e.b + 1);
	});
	return ranges;
}

// What a block is: a fenced code block, a table, HTML, or prose. Prose is
// compared word by word, code blocks and tables line by line, HTML not at all.
// A <details> block holds Markdown, so it is prose.
const kindOf = (block) =>
	/^\s*(`{3,}|~{3,})/.test(block) ? "code" : /^\s*\|/.test(block) ? "table" : /^\s*<(?!details\b)/i.test(block) ? "html" : "prose";
// A fenced code block of Mermaid, which the page draws as its diagram
const isMermaid = (block) => /^\s*(`{3,}|~{3,})\s*mermaid\s*(\n|$)/i.test(block);

// A changed paragraph as Markdown, with removed words in <del> and added ones
// in <ins>. Marks never run across a line, and a list marker, heading marker
// or quote mark starting a line stays outside them, so lists and headings
// keep their shape. Lines are matched first: a line only on one side is
// marked whole, on its own line, and a removed line paired with an added
// one is marked word by word.
function wordDiff(before, after) {
	return inlineDiff(before, after).text;
}

// wordDiff's text, and for each of its lines the line of the new text it
// shows (from 0), or null for a line only the old text has
// A table in the paragraph, as under a list item, stays a table: its rows
// are marked cell by cell, its |---| line is never marked, and a table whose
// number of columns changed shows as the old table, removed, then the new one,
// added
function inlineDiff(before, after) {
	if (!before.includes("\n") && !after.includes("\n")) return { text: lineWords(before, after), lines: [0] };
	const items = pairLines(lineDiff(before, after, ruleKey), linesPair);
	const out = [];
	let n = 0;
	for (let i = 0; i < items.length;) {
		if (!isRow(newText(items[i]))) {
			const item = items[i++];
			if (item.kind === "removed") out.push({ text: wholeLine(item.text, "del"), at: null });
			else out.push({ text: item.kind === "same" ? item.text : item.kind === "changed" ? lineWords(item.before, item.after) : wholeLine(item.text, "ins"), at: n++ });
			continue;
		}
		let j = i;
		while (j < items.length && isRow(newText(items[j]))) j++;
		const run = items.slice(i, j);
		out.push(...tableRun(run, n));
		n += run.filter((x) => x.kind !== "removed").length;
		i = j;
	}
	return { text: out.map((l) => l.text).join("\n"), lines: out.map((l) => l.at) };
}

// A line diff item's text as the new side has it, or the old one's when removed
const newText = (item) => (item.kind === "changed" ? item.after : item.text);
const oldText = (item) => (item.kind === "changed" ? item.before : item.text);

// One table's rows in a changed paragraph, from its line diff, as lines of
// Markdown with the new line each shows from n on
function tableRun(run, n) {
	const olds = run.filter((x) => x.kind !== "added");
	const news = run.filter((x) => x.kind !== "removed");
	const columns = (items, text) => (items.length ? cellsOf(text(items[0])).length : 0);
	let at = n;
	if (olds.length && news.length && columns(olds, oldText) !== columns(news, newText))
		return [
			...olds.map((x) => ({ text: x.kind === "same" ? x.text : wholeRow(oldText(x), "del"), at: null })),
			{ text: "", at: null },
			...news.map((x) => ({ text: x.kind === "same" ? x.text : wholeRow(newText(x), "ins"), at: at++ })),
		];
	let lines = run.map((x) =>
		x.kind === "removed"
			? { text: wholeRow(x.text, "del"), at: null, rule: isRule(x.text) }
			: { text: x.kind === "same" ? x.text : x.kind === "changed" ? rowWords(x.before, x.after) : wholeRow(x.text, "ins"), at: at++, rule: isRule(x.text || x.after) },
	);
	// One |---| line: the old one goes when the new table has its own
	if (lines.some((l) => l.rule && l.at !== null)) lines = lines.filter((l) => !(l.rule && l.at === null));
	// The header straight above its |---| line, a removed header going under it
	const rule = lines.findIndex((l) => l.rule);
	if (rule > 1) {
		const head = lines.slice(0, rule);
		const header = head.filter((l) => l.at !== null).pop() || head[head.length - 1];
		lines = [header, lines[rule], ...head.filter((l) => l !== header), ...lines.slice(rule + 1)];
	}
	return lines;
}

// A line of a table: a row, or the |---| line under its header
const isRow = (line) => typeof line === "string" && /^\s*\|/.test(line);
const isRule = (line) => isRow(line) && cellsOf(line).every((cell) => /^\s*:?-+:?\s*$/.test(cell));
// What a line is compared by: a |---| line by its columns' alignment, so a
// longer row of dashes, as a wider column pads it, is the same line
const ruleKey = (line) => (isRule(line) ? line.match(/^\s*/)[0] + rowSpacesOff(line) : line);
// Whether a removed line and an added one are one line changed: two table
// rows with as many cells, the same first cell or a third of their words in
// common, or two lines of prose sharing a third of theirs
const linesPair = (r, a) =>
	isRow(r) || isRow(a) ? isRow(r) && isRow(a) && !isRule(r) && !isRule(a) && rowsPair(r, a) : similar(r, a, "prose");
const rowsPair = (r, a) => {
	const [olds, news] = [cellsOf(r), cellsOf(a)];
	if (olds.length !== news.length) return false;
	if (olds.length > 1 && olds[0].trim() && olds[0].trim() === news[0].trim()) return true;
	return similar(olds.join(" "), news.join(" "), "prose");
};
const indentOf = (line) => line.match(/^\s*/)[0];
// A table row changed into another, each cell with only its changed words marked
function rowWords(before, after) {
	const olds = cellsOf(before);
	const cells = cellsOf(after).map((cell, k) => (olds[k].trim() === cell.trim() ? cell : ` ${lineWords(olds[k].trim(), cell.trim())} `));
	return `${indentOf(after)}|${cells.join("|")}|`;
}
// A table row on one side only, each cell's text marked; a |---| line as it is
function wholeRow(line, tag) {
	if (isRule(line)) return line;
	const cells = cellsOf(line).map((cell) => (cell.trim() ? ` <${tag}>${cell.trim()}</${tag}> ` : cell));
	return `${indentOf(line)}|${cells.join("|")}|`;
}
// A table row changed into another, each side on its own with its cells'
// changed words marked
function rowSides(before, after) {
	const [olds, news] = [cellsOf(before), cellsOf(after)];
	const pairs = news.map((cell, k) => (olds[k].trim() === cell.trim() ? { before: olds[k], after: cell } : lineSides(olds[k].trim(), cell.trim())));
	const pad = (cell, same) => (same ? cell : ` ${cell} `);
	return {
		before: `${indentOf(before)}|${pairs.map((p, k) => pad(p.before, olds[k].trim() === news[k].trim())).join("|")}|`,
		after: `${indentOf(after)}|${pairs.map((p, k) => pad(p.after, olds[k].trim() === news[k].trim())).join("|")}|`,
	};
}

// A line only on one side, marked whole, its list, heading or quote markers
// and indent left outside the mark
function wholeLine(line, tag) {
	const [, lead, rest] = line.match(/^(\s*(?:(?:\d+[.)]|[-*+]|#{1,6}|>)\s+)*)([\s\S]*)$/);
	return rest ? `${lead}<${tag}>${rest}</${tag}>` : line;
}

// A line's words and runs of spaces, with an inline code span kept whole, so a
// mark never lands inside one: inside backticks <ins> and <del> show as text
const TOKENS = /(?<!`)(`+)(?!`)[^]*?(?<!`)\1(?!`)|\s+|[^\s`]+|`+/g;
const tokens = (text) => text.match(TOKENS) || [];

// One line changed into another, word by word
function lineWords(before, after) {
	let out = "";
	let open;
	// Spaces wait until the next word says whether they sit inside a mark
	let spaces = [];
	const close = () => {
		if (open) out += `</${open}>`;
		open = undefined;
	};
	const flushSpaces = (inside) => {
		for (const sp of spaces) if (sp.kind === "same" || sp.kind === inside) out += sp.text;
		spaces = [];
	};
	let lineStart = true;
	for (const step of steps(tokens(before), tokens(after))) {
		if (/^\s+$/.test(step.text)) {
			if (step.text.includes("\n")) {
				close();
				flushSpaces("added");
				if (step.kind !== "removed") out += step.text;
				lineStart = true;
			} else spaces.push(step);
			continue;
		}
		const marker = lineStart && /^(\d+[.)]|[-*+]|#{1,6}|>)$/.test(step.text);
		lineStart = false;
		if (marker && step.kind !== "removed") {
			close();
			flushSpaces("added");
			out += step.text;
			continue;
		}
		const tag = step.kind === "same" ? undefined : step.kind === "added" ? "ins" : "del";
		if (tag && tag === open) flushSpaces(step.kind);
		else {
			close();
			flushSpaces("added");
			if (tag) {
				out += `<${tag}>`;
				open = tag;
			}
		}
		out += step.text;
	}
	close();
	flushSpaces("added");
	return out;
}

// Whether two blocks share at least a third of their words (prose) or lines
// (code and tables), in order
function similar(a, b, kind) {
	const pieces = (text) => (kind === "prose" ? text.split(/\s+/).filter(Boolean) : text.split("\n"));
	const [x, y] = [pieces(a), pieces(b)];
	const kept = steps(x, y).filter((st) => st.kind === "same").length;
	return kept * 3 >= Math.max(x.length, y.length);
}

// A changed code block or table, line by line: each line of either side with
// whether it is in both, only the old or only the new, and its place in each
// side it is on (a in the old, b in the new, from 0)
// key: what two lines are compared by, a line the same by it shown as the new
// file has it
function lineDiff(before, after, key) {
	const now = after.split("\n");
	return steps(before.split("\n"), now, key).map(({ kind, text, a, b }) => ({ kind, text: kind === "same" ? now[b] : text, a, b }));
}

// A table row's cells, without the outer pipes; a pipe after a backslash
// stays in its cell
function cellsOf(row) {
	return row
		.trim()
		.replace(/^\|/, "")
		.replace(/(?<!\\)\|$/, "")
		.split(/(?<!\\)\|/);
}

// A line diff with each removed line paired, where it can, with an added line
// in the same run of changes: match says whether two lines pair, and a pair
// becomes { kind: "changed", before, after } placed where the added line is.
// Other lines stay as they are, removed ones first.
function pairLines(diffLines, match) {
	const out = [];
	const partner = partnersIn(diffLines, match);
	const from = new Map([...partner].map(([r, a]) => [a, r]));
	for (let i = 0; i < diffLines.length;) {
		if (diffLines[i].kind === "same") {
			out.push(diffLines[i++]);
			continue;
		}
		const removed = [];
		const added = [];
		while (i < diffLines.length && diffLines[i].kind !== "same")
			(diffLines[i].kind === "removed" ? removed : added).push(diffLines[i++]);
		// Removed lines that have no partner go out just before the added line
		// that follows them, in the old order
		let next = 0;
		const removedUpTo = (end) => {
			for (; next < end; next++) if (!partner.has(removed[next])) out.push(removed[next]);
		};
		for (const a of added) {
			const r = from.get(a);
			if (!r) {
				const nextPaired = removed.findIndex((x, k) => k >= next && partner.has(x));
				removedUpTo(nextPaired < 0 ? removed.length : nextPaired);
				out.push(a);
				continue;
			}
			removedUpTo(removed.indexOf(r));
			next = removed.indexOf(r) + 1;
			out.push({ kind: "changed", before: r.text, after: a.text, a: r.a, b: a.b });
		}
		removedUpTo(removed.length);
	}
	return out;
}

// Each removed line of a line diff paired with the added line it pairs with,
// in the same run of changes, as pairLines pairs them
function partnersIn(diffLines, match) {
	const partner = new Map();
	for (let i = 0; i < diffLines.length;) {
		if (diffLines[i].kind === "same") {
			i++;
			continue;
		}
		const removed = [];
		const added = [];
		while (i < diffLines.length && diffLines[i].kind !== "same")
			(diffLines[i].kind === "removed" ? removed : added).push(diffLines[i++]);
		const taken = new Set();
		for (const r of removed) {
			const a = added.find((x) => !taken.has(x) && match(r.text, x.text));
			if (a) partner.set(r, a), taken.add(a);
		}
	}
	return partner;
}

// A changed paragraph's two sides for side by side, each with exactly the
// lines its file has, in their order: the old side with its removed words
// marked, the new side with its added ones. The page numbers a block's lines
// from its first, so a blank line the other side lost, or a line it gained,
// would move every number below it.
function wordSides(before, after) {
	if (!before.includes("\n") && !after.includes("\n")) return lineSides(before, after);
	const diffLines = lineDiff(before, after, ruleKey);
	const partner = partnersIn(diffLines, linesPair);
	const from = new Map([...partner].map(([r, a]) => [a, r]));
	const old = [];
	const now = [];
	// A table row is marked cell by cell, so it stays a row
	const changed = (r, a) => (isRow(a) ? rowSides(r, a) : lineSides(r, a));
	const whole = (line, tag) => (isRow(line) ? wholeRow(line, tag) : wholeLine(line, tag));
	const was = before.split("\n");
	for (const line of diffLines) {
		if (line.kind === "same") {
			old.push(was[line.a]);
			now.push(line.text);
		} else if (line.kind === "removed") {
			const a = partner.get(line);
			old.push(a ? changed(line.text, a.text).before : whole(line.text, "del"));
		} else {
			const r = from.get(line);
			now.push(r ? changed(r.text, line.text).after : whole(line.text, "ins"));
		}
	}
	return { before: old.join("\n"), after: now.join("\n") };
}

// One line changed into another, each side on its own: its words and spaces
// as they are, with the words only it has marked (<del> on the old side,
// <ins> on the new) and a list, heading or quote marker starting it left
// outside the mark
function lineSides(before, after) {
	const changes = steps(tokens(before), tokens(after));
	const side = (own, tag) => {
		let out = "";
		let open = false;
		let spaces = "";
		let lineStart = true;
		for (const step of changes) {
			if (step.kind !== "same" && step.kind !== own) continue;
			if (/^\s+$/.test(step.text)) {
				if (open) spaces += step.text;
				else out += step.text;
				continue;
			}
			const marker = lineStart && /^(\d+[.)]|[-*+]|#{1,6}|>)$/.test(step.text);
			lineStart = false;
			if (step.kind === own && !marker) {
				out += open ? spaces : `<${tag}>`;
				open = true;
			} else {
				if (open) out += `</${tag}>`;
				out += spaces;
				open = false;
			}
			spaces = "";
			out += step.text;
		}
		return out + (open ? `</${tag}>` : "") + spaces;
	};
	return { before: side("removed", "del"), after: side("added", "ins") };
}

// A changed table's rows, from its line diff. A removed row and an added row
// with as many cells that share a third of their words become one changed
// row, each cell with only its changed words marked, placed where the new
// row is; one whose cells only gained or lost padding is the same row, as the
// new side has it. Other rows stay as they are, removed ones first. Each row
// keeps its place in each side it is on (a and b, as lineDiff gives them).
function tableRows(diffLines) {
	return pairLines(diffLines, (r, a) => !isRule(r) && !isRule(a) && rowsPair(r, a)).map((row) => {
		if (row.kind !== "changed") return row;
		const [olds, news] = [cellsOf(row.before), cellsOf(row.after)];
		if (news.every((cell, k) => olds[k].trim() === cell.trim())) return { kind: "same", text: row.after, a: row.a, b: row.b };
		const cells = news.map((cell, k) =>
			olds[k].trim() === cell.trim() ? cell : ` ${wordDiff(olds[k].trim(), cell.trim())} `,
		);
		return { kind: "changed", text: `|${cells.join("|")}|`, a: row.a, b: row.b };
	});
}

// A changed code block's lines, from its line diff. A removed line and an
// added line that share a third of their words become one changed line with
// its pieces (words, runs of spaces and single symbols), each in both lines,
// only the old or only the new.
function codeLines(diffLines) {
	const pieces = (text) => text.match(/\w+|\s+|[^\w\s]/g) || [];
	return pairLines(diffLines, (r, a) => similar(r, a, "prose")).map((line) =>
		line.kind !== "changed"
			? line
			: { ...line, pieces: steps(pieces(line.before), pieces(line.after)).map(({ kind, text }) => ({ kind, text })) },
	);
}

// The diff of two Markdown files, block by block. A removed block and a
// similar added one of the same kind show as one changed block, prose with
// its words marked (inlineLines the new line each of its lines shows, see
// inlineDiff), code blocks and tables with their lines marked (block is
// "code" or "table", lines the line diff); other removed and added blocks
// show whole. In a run of them with no changed block, the first removed sits
// beside the first added and so on, as one replaced block (text the new one,
// was the old one), as a text diff lines them up.
// ignoreWhitespace: blocks that differ only in their spaces, tabs and line
// breaks are the same, shown as the new file has them
const spacesOff = (text) => text.replace(/\s+/g, " ").trim();
// A table row with its cells' spaces left out, and a separator row as each
// column's alignment, so cells padded to line up and a longer row of dashes
// are the same row
function rowSpacesOff(row) {
	const cells = cellsOf(row).map(spacesOff);
	const rule = cells.length && cells.every((cell) => /^:?-+:?$/.test(cell));
	const shown = rule ? cells.map((cell) => `${cell.startsWith(":") ? ":" : ""}-${cell.endsWith(":") ? ":" : ""}`) : cells;
	return `|${shown.join("|")}|`;
}
const tableSpacesOff = (text) =>
	text
		.split("\n")
		.filter((line) => line.trim())
		.map(rowSpacesOff)
		.join("\n");
const blockSpacesOff = (text) => (kindOf(text) === "table" ? tableSpacesOff(text) : spacesOff(text));
// Whether a removed table and an added one are one table changed: as many
// columns, and a third of their rows the same or a third of their words, so a
// table whose columns were padded wider for a longer cell shows row by row
// rows: compare rows with their cells' spaces left out
function tablesAlike(before, after, rows) {
	const columns = (text) => cellsOf(text.split("\n")[0]).length;
	if (columns(before) !== columns(after)) return false;
	const keyed = (text) => (rows ? tableSpacesOff(text) : text.split("\n").map(ruleKey).join("\n"));
	const words = (text) => text.replace(/[|:-]+/g, " ");
	return similar(keyed(before), keyed(after), "table") || similar(words(before), words(after), "prose");
}
function diffMarkdown(before, after, { ignoreWhitespace = false } = {}) {
	const old = blocksWithLines(before);
	const now = blocksWithLines(after);
	const lines = (block) => ({ start: block.start, end: block.end });
	const raw = steps(
		old.map((b) => b.text),
		now.map((b) => b.text),
		ignoreWhitespace ? blockSpacesOff : undefined,
	);
	const parts = [];
	for (let k = 0; k < raw.length;) {
		if (raw[k].kind === "same") {
			const { a, b } = raw[k++];
			parts.push({ kind: "same", text: now[b].text, before: lines(old[a]), after: lines(now[b]) });
			continue;
		}
		const removed = [];
		const added = [];
		const start = parts.length;
		while (k < raw.length && raw[k].kind !== "same") {
			const step = raw[k++];
			if (step.kind === "removed") removed.push(old[step.a]);
			else added.push(now[step.b]);
		}
		// A removed block pairs with the first added one of the same kind that
		// still shares a third of its words or lines, as one changed block: prose
		// with its words marked, code and tables with their lines. The rest show
		// whole, removed first.
		const paired = new Set();
		for (const a of removed) {
			const kind = kindOf(a.text);
			if (kind === "html") continue;
			const rows = ignoreWhitespace && kind === "table";
			const alike = (x) => (kind === "table" ? tablesAlike(a.text, x.text, rows) : similar(a.text, x.text, kind));
			const b = added.find((x) => kindOf(x.text) === kind && !paired.has(x) && alike(x));
			if (!b) continue;
			paired.add(a).add(b);
			const where = { before: lines(a), after: lines(b) };
			if (kind === "prose") {
				const inline = inlineDiff(a.text, b.text);
				const both = wordSides(a.text, b.text);
				const sides = { before: fencedMarksOff(both.before), after: fencedMarksOff(both.after) };
				parts.push({ kind: "changed", text: fencedMarksOff(inline.text), inlineLines: inline.lines, sides, ...where });
			} else if (kind === "code" && (isMermaid(a.text) || isMermaid(b.text))) {
				// A changed diagram shows as the old diagram beside the new one, as
				// GitHub's rich diff shows it, rather than its code line by line
				parts.push({ kind: "replaced", was: a.text, ...where, text: b.text });
			} else parts.push({ kind: "changed", block: kind, text: b.text, lines: lineDiff(a.text, b.text, rows ? rowSpacesOff : kind === "table" ? ruleKey : undefined), ...where });
		}
		const run = parts.splice(start);
		const gone = removed.filter((a) => !paired.has(a));
		const come = added.filter((b) => !paired.has(b));
		const pairs = paired.size ? 0 : Math.min(gone.length, come.length);
		for (let i = 0; i < pairs; i++)
			run.push({ kind: "replaced", was: gone[i].text, text: come[i].text, before: lines(gone[i]), after: lines(come[i]) });
		for (const a of gone.slice(pairs)) run.push({ kind: "removed", text: a.text, before: lines(a) });
		for (const b of come.slice(pairs)) run.push({ kind: "added", text: b.text, after: lines(b) });
		// In the order the new file has them, so a section added above a changed
		// list shows above it; a block removed whole goes just after the changed
		// or replaced block before it in the old file, or first
		const changed = run.filter((p) => p.kind === "changed" || p.kind === "replaced");
		const at = (p) => {
			if (p.after) return p.after.start;
			const before = changed.filter((c) => c.before.start < p.before.start).pop();
			return before ? before.after.start + 0.5 : -Infinity;
		};
		parts.push(...run.map((p, i) => ({ p, i })).sort((x, y) => at(x.p) - at(y.p) || x.i - y.i).map((x) => x.p));
	}
	return parts;
}

// A changed block's two sides for side by side: the old one with only its
// removed words marked, the new one with only its added words marked. A line
// left with only its list or heading marker was added (or removed) whole, so
// it goes too.
function sides(changed) {
	const only = (text, mark) =>
		text
			.split("\n")
			.filter((line) => {
				const left = line.replace(mark, "");
				return left === line || !/^\s*((\d+[.)]|[-*+]|#{1,6}|>)\s*)*$/.test(left);
			})
			.join("\n")
			.replace(mark, "");
	return {
		before: only(changed, /<ins>[\s\S]*?<\/ins>|[\s\S]*?/g),
		after: only(changed, /<del>[\s\S]*?<\/del>|[\s\S]*?/g),
	};
}

// A fenced code block under a list item is part of the list's prose block, and
// rendered code shows <ins> and <del> as text. So inside a fence each mark
// becomes a character no file has, and marksBack turns those into the tags
// once the block is rendered. A fence line itself keeps no mark, so it stays a
// fence.
const FENCED_MARKS = { "<ins>": "", "</ins>": "", "<del>": "", "</del>": "" };
const MARK_TAGS = /<\/?(ins|del)>/g;
function fencedMarksOff(text) {
	let fence;
	return text
		.split("\n")
		.map((line) => {
			const plain = line.replace(MARK_TAGS, "");
			const mark = (plain.match(/^\s*(`{3,}|~{3,})/) || [])[1];
			if (fence) {
				if (mark && mark[0] === fence[0] && mark.length >= fence.length) {
					fence = undefined;
					return plain;
				}
				return line.replace(MARK_TAGS, (tag) => FENCED_MARKS[tag]);
			}
			if (mark) {
				fence = mark;
				return plain;
			}
			return line;
		})
		.join("\n");
}

// Rendered HTML with fencedMarksOff's characters turned back into <ins> and
// <del>. A mark that a highlighting tag cuts through is closed before the tag
// and opened again after it, so the tags still nest.
const FENCED_TAGS = { "": "ins", "": "/ins", "": "del", "": "/del" };
function marksBack(html) {
	let open = null;
	return html.replace(/<[^>]*>|[-]/g, (piece) => {
		const tag = FENCED_TAGS[piece];
		if (tag) {
			open = tag.startsWith("/") ? null : tag;
			return `<${tag}>`;
		}
		return open ? `</${open}>${piece}<${open}>` : piece;
	});
}

// A block with the indent its lines share taken off, and how many spaces
// that was. A paragraph or code block under a list item is indented in the
// file; rendered on its own, four spaces would make it a code block.
function dedent(text) {
	const lines = text.split("\n");
	const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
	if (!Number.isFinite(indent) || indent === 0) return { text, indent: 0 };
	return { text: lines.map((l) => l.slice(indent)).join("\n"), indent };
}

module.exports = { isMermaid, commentableLines, splitBlocks, wordDiff, inlineDiff, wordSides, diffMarkdown, sides, lineDiff, tableRows, codeLines, dedent, isRule, marksBack };
