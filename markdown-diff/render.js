// Each block of a Markdown diff rendered for both layouts, with changed code
// blocks and tables marked line by line and row by row
const { sides, tableRows, codeLines, dedent, isRule, marksBack } = require("./diff");

// Each block rendered for both layouts: inline, and the left (old) and right
// (new) sides, empty where a block is only on one side. Rows keep their line
// ranges.
async function renderRows(parts, renderText) {
	// A block indented under a list item renders without its indent, then sits
	// indented under the item: about 2em for each level of 3 or 4 spaces
	// A block after the first that starts with a --- rule is drawn with ***,
	// the same rule, as the preview takes --- starting what it renders for
	// front matter
	const render = async (text, first) => {
		const { text: plain, indent } = dedent(first ? text : text.replace(/^( {0,3})-{3,}([ \t]*)(?=\n|$)/, "$1***$2"));
		const html = taskLists(marksBack(await renderText(plain)));
		return indent < 2 ? html : `<div style="margin-left: ${2 * Math.max(1, Math.floor(indent / 3))}em">${html}</div>`;
	};
	return Promise.all(
		parts.map(async (p) => {
			const lines = { kind: p.kind, before: p.before, after: p.after };
			const first = (p.before && p.before.start === 1) || (p.after && p.after.start === 1);
			if (p.kind === "same") {
				const html = await render(p.text, first);
				return { ...lines, inline: html, left: html, right: html };
			}
			if (p.kind === "removed") {
				const html = await render(p.text, first);
				return { ...lines, inline: html, left: html };
			}
			if (p.kind === "added") {
				const html = await render(p.text, first);
				return { ...lines, inline: html, right: html };
			}
			// Inline, the old block above the new one, each in its colour
			// The old block has none of the new file's lines, so no numbers
			if (p.kind === "replaced") {
				const [left, right] = await Promise.all([render(p.was, first), render(p.text, first)]);
				return { ...lines, inline: `<div class="removed">${renumber(left, () => null)}</div><div class="added">${right}</div>`, left, right };
			}
			if (p.block === "code") return { ...lines, ...codeSides(p.lines) };
			if (p.block === "table") return { ...lines, ...(await tableSides(p.lines, render)) };
			const { before, after } = p.sides || sides(p.text);
			const [inline, left, right] = await Promise.all([p.text, before, after].map((text) => render(text, first)));
			// Inline, a line of the paragraph is numbered as the new file's line it
			// shows, and a removed line not at all
			return { ...lines, inline: p.inlineLines ? renumber(inline, (n) => p.inlineLines[n]) : inline, left, right };
		}),
	);
}

// The rendered HTML with each element's recorded line (data-line, from the
// top of the text rendered) moved to line(n), or dropped, with the code-line
// class that has the page number it, when line(n) is null. A line line()
// doesn't know (undefined) stays.
function renumber(html, line) {
	return html.replace(/<[a-zA-Z][^>]*\sdata-line="(\d+)"[^>]*>/g, (tag, n) => {
		const to = line(Number(n));
		if (to === undefined) return tag;
		if (to !== null) return tag.replace(/\sdata-line="\d+"/, ` data-line="${to}"`);
		return tag
			.replace(/\sdata-line="\d+"/, "")
			.replace(/\sclass="([^"]*)"/, (attr, names) => {
				const kept = names.split(/\s+/).filter((name) => name && name !== "code-line");
				return kept.length ? ` class="${kept.join(" ")}"` : "";
			});
	});
}

// A tag with a class added to the ones it has
const withClass = (tag, name) => (/\sclass="/.test(tag) ? tag.replace(/\sclass="/, ` class="${name} `) : tag.replace(/^<(\w+)/, `<$1 class="${name}"`));

// Task list items, - [ ] and - [x], as GitHub renders them: the box a
// disabled checkbox, ticked for [x], at the start of an item that shows no
// bullet. VS Code's preview leaves the box as text. A box the diff marked
// taken out or put in keeps its mark.
const BOX = /\[([ xX])\]/g;
function taskLists(html) {
	return html.replace(/(<li\b[^>]*>)(\s*<p\b[^>]*>)?((?:<\/?(?:ins|del)>|\[[ xX]\])+)(?=\s)/g, (all, li, p = "", head) => {
		if (!/\[[ xX]\]/.test(head)) return all;
		const boxes = head.replace(BOX, (box, mark) => `<input type="checkbox" class="task-list-item-checkbox" disabled${mark === " " ? "" : " checked"}>`);
		return withClass(li, "task-list-item") + p + boxes;
	});
}

const escapeHtml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// A changed code block, line by line: the old side with its removed lines
// marked, the new side with its added lines, and inline both. A line that
// only changed in a few words (see codeLines) is tinted, with those words
// marked. The fence lines are left out. Each line is numbered as its own line
// of its side's file (the new file's inline), from the block's first line, so
// the page numbers it and takes a comment on it alone; a removed line inline
// is numbered not at all.
function codeSides(diffLines) {
	const fence = /^\s*(`{3,}|~{3,})/;
	const body = codeLines(diffLines.filter((l, i) => !((i === 0 || i === diffLines.length - 1) && fence.test(l.text))));
	// A line's place in the file of its side: the old one's on the left, the new one's otherwise
	const numbered = (at) => (at === undefined ? "" : ` code-line" data-line="${at}`);
	const words = (l, side, at) => {
		const [skip, tag] = side === "before" ? ["added", "del"] : ["removed", "ins"];
		const html = l.pieces
			.filter((p) => p.kind !== skip)
			.map((p) => (p.kind === "same" ? escapeHtml(p.text) : `<${tag}>${escapeHtml(p.text)}</${tag}>`))
			.join("");
		return `<span class="dl changed ${side}${numbered(at)}">${html || " "}</span>`;
	};
	const line = (l, sides, old) => {
		const at = (side) => (old ? l.a : side === "before" ? undefined : l.b);
		if (l.kind === "changed") return sides.map((side) => words(l, side, at(side))).join("");
		return `<span class="dl ${l.kind}${numbered(at(l.kind === "removed" ? "before" : "after"))}">${escapeHtml(l.text) || " "}</span>`;
	};
	const code = (kinds, sides, old) =>
		`<pre class="diff-code"><code>${body
			.filter((l) => kinds.includes(l.kind))
			.map((l) => line(l, sides, old))
			.join("")}</code></pre>`;
	return {
		inline: code(["same", "removed", "added", "changed"], ["before", "after"]),
		left: code(["same", "removed", "changed"], ["before"], true),
		right: code(["same", "added", "changed"], ["after"]),
	};
}

// A changed table, row by row: each side rendered whole, with its removed or
// added rows marked, and a row that only changed in a few words marked by
// those words (see tableRows): the old side shows its removed words, the new
// side its added ones, and inline one table shows both. A table's second line
// is its header separator, which has no row of its own. Each row is numbered
// as its own line of its side's file (the new file's inline), and a removed
// row inline not at all.
async function tableSides(diffLines, render) {
	const rows = tableRows(diffLines);
	const side = async (skip, words) => {
		let kept = rows.filter((l) => l.kind !== skip);
		// One separator: an old one whose alignment changed goes
		if (kept.some((l) => isRule(l.text) && l.kind !== "removed")) kept = kept.filter((l) => !(isRule(l.text) && l.kind === "removed"));
		// A rewritten header row: the new one stays the header, and the old one
		// goes under the separator as a removed row
		const separator = kept.findIndex((l) => isRule(l.text));
		if (separator > 1) {
			const head = kept.slice(0, separator);
			const header = head.filter((l) => l.kind !== "removed").pop() || head[head.length - 1];
			kept = [header, kept[separator], ...head.filter((l) => l !== header), ...kept.slice(separator + 1)];
		}
		const text = (l) => (l.kind !== "changed" || !words ? l.text : sides(l.text)[words]);
		const html = await render(kept.map(text).join("\n"));
		// The left side numbers by the old file, the others by the new
		const lineOf = (l) => (skip === "added" ? l.a : l.kind === "removed" ? null : l.b);
		let row = 0;
		return html
			.replace(/<(thead|tbody)\b[^>]*>/g, (tag) => renumber(tag, () => null))
			.replace(/<tr\b[^>]*>/g, (tag) => {
				const line = kept[row === 0 ? 0 : row + 1];
				row++;
				if (!line) return tag;
				const at = lineOf(line);
				let out = renumber(tag, () => (at === undefined ? null : at));
				if (line.kind !== "same") out = withClass(out, line.kind === "changed" ? `row-changed ${words || "both"}` : line.kind);
				return out;
			});
	};
	const [inline, left, right] = await Promise.all([side(null), side("added", "before"), side("removed", "after")]);
	return { inline, left, right };
}

module.exports = { renderRows };
