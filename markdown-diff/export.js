// Export as PDF and Export as Text for a Markdown or HTML file, and Export Changes
// as PDF for a rendered diff. The PDF is the file rendered as the page
// renders it, with the preview's styles in their light colours, printed by
// Google Chrome with no window and a profile of its own. The changes PDF is
// the diff inline, each changed block with a coloured bar beside it, each run
// of unchanged blocks one line saying how many lines it holds, under a header
// naming the file and what it's compared with.
// The text is the file with its Markdown taken out: headings and paragraphs
// as their text, lists with their markers, tables in aligned columns, links
// as "text (url)" and code blocks as they are. An HTML file's PDF is the file
// itself as Chrome draws it, and its text is the text the page shows. Both
// are saved to Downloads, a taken name numbered as a browser numbers it.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { saveExport } = require("../shared/save-export");
const { isMdxFile, mdxAsText, withoutMarkdownExtension } = require("../shared/markdown-file");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CHROME_MS = 60000;

// Each escaped character and code span, held out of the line while its
// Markdown is taken out, by its number between two NULs. A NUL in the file
// becomes U+FFFD first, as CommonMark has it, so only a held one is left
const HOLD = "\u0000";
const REPLACEMENT = "\ufffd";

// HTML's named character references, by name without the ; - from the HTML
// standard's list, as Python's html.entities.html5 gives it
const ENTITIES = require("./html-entities.json");

function entities(text) {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
		if (name[0] === "#") {
			const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
			// NUL, a surrogate or past U+10FFFF is U+FFFD, as HTML has it
			if (!Number.isFinite(code)) return whole;
			return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? REPLACEMENT : String.fromCodePoint(code);
		}
		return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : whole;
	});
}

// A line with each escaped character and code span held out, read left to
// right as CommonMark does: a backslash before a backtick keeps it from
// opening a code span, and a backslash inside a code span is kept as written
function escapesAndCode(text, hold) {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (c === "\\" && /[!-/:-@[-`{-~]/.test(text[i + 1] || "")) {
			out += hold(text[i + 1]);
			i += 2;
		} else if (c === "`") {
			let n = 0;
			while (text[i + n] === "`") n++;
			let close = -1;
			for (let j = i + n; j < text.length; ) {
				if (text[j] !== "`") {
					j++;
					continue;
				}
				let m = 0;
				while (text[j + m] === "`") m++;
				if (m === n) {
					close = j;
					break;
				}
				j += m;
			}
			if (close < 0) {
				out += text.slice(i, i + n);
				i += n;
			} else {
				const code = text.slice(i + n, close);
				out += hold(/^ .* $/.test(code) && code.trim() ? code.slice(1, -1) : code);
				i = close + n;
			}
		} else {
			out += c;
			i++;
		}
	}
	return out;
}

// One line's text with its inline Markdown taken out
function inline(text, refs) {
	const held = [];
	const hold = (value) => `${HOLD}${held.push(value) - 1}${HOLD}`;
	let s = escapesAndCode(text.replaceAll(HOLD, REPLACEMENT), hold);
	const link = (label, url) => {
		const shown = inline(label, refs);
		return !url || url.startsWith("#") || shown === url ? shown || url : shown ? `${shown} (${url})` : url;
	};
	// A footnote with a definition is [n], numbered by first use; one without
	// stays as written
	const notes = refs.footnotes;
	s = s.replace(/\[\^([^\]\s]+)\]/g, (whole, label) => {
		const key = label.toLowerCase();
		if (!notes || !notes.defs.has(key)) return whole;
		if (!notes.order.includes(key)) notes.order.push(key);
		return hold(`[${notes.order.indexOf(key) + 1}]`);
	});
	s = s
		.replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g, (_, alt, url) => link(alt, url))
		.replace(/\[([^\]]+)\]\(\s*<?([^)\s>]*)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g, (_, label, url) => link(label, url))
		.replace(/!?\[([^\]]+)\]\[([^\]]*)\]/g, (whole, label, ref) => {
			const url = refs.get((ref || label).toLowerCase());
			return url === undefined ? whole : link(label, url);
		})
		.replace(/!?\[([^\]]+)\](?![([:])/g, (whole, label) => {
			const url = refs.get(label.toLowerCase());
			return url === undefined ? whole : link(label, url);
		})
		.replace(/<((?:https?|mailto|ftp):[^>\s]+)>/gi, "$1")
		.replace(/<([^@\s<>]+@[^@\s<>]+\.[^@\s<>]+)>/g, "$1")
		.replace(/[ \t]*<br\s*\/?>[ \t]*/gi, "\n")
		.replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi, "")
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
		.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
		.replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?![\w*])/g, "$1$2")
		.replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1$2")
		.replace(/( {2,}|\\)$/, "");
	s = entities(s);
	return s.replace(new RegExp(`${HOLD}(\\d+)${HOLD}`, "g"), (_, n) => held[Number(n)]);
}

// A table row's cells, split at each | that isn't escaped or in code
function cells(line) {
	let row = line.trim();
	if (row.startsWith("|")) row = row.slice(1);
	if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
	const out = [];
	let cell = "";
	let ticks = 0;
	for (let i = 0; i < row.length; i++) {
		const c = row[i];
		if (c === "\\" && row[i + 1] === "|") {
			// Inside code the escape is the table's, not Markdown's, so only the
			// | stays; outside it, the escape is taken out with the others
			cell += ticks ? "|" : "\\|";
			i++;
		} else if (c === "`") {
			ticks = ticks ? 0 : 1;
			cell += c;
		} else if (c === "|" && !ticks) {
			out.push(cell.trim());
			cell = "";
		} else cell += c;
	}
	out.push(cell.trim());
	return out;
}

const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

// A table as columns padded to their widest cell, two spaces apart, a rule
// under its header and right-aligned columns kept right-aligned
function table(rows, separator, refs) {
	const right = cells(separator).map((c) => c.endsWith(":") && !c.startsWith(":"));
	const text = rows.map((r) => r.map((c) => inline(c, refs).replace(/\n/g, " ")));
	const columns = Math.max(...text.map((r) => r.length));
	const widths = Array.from({ length: columns }, (_, i) => Math.max(...text.map((r) => (r[i] || "").length), 3));
	const line = (r) =>
		widths
			.map((w, i) => (right[i] ? (r[i] || "").padStart(w) : (r[i] || "").padEnd(w)))
			.join("  ")
			.trimEnd();
	return [line(text[0]), widths.map((w) => "-".repeat(w)).join("  "), ...text.slice(1).map(line)];
}

const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/;

// The Markdown taken out of a file's text
function markdownToText(markdown) {
	const lines = String(markdown).replace(/\r\n?/g, "\n").split("\n");
	let start = 0;
	// Front matter, between --- lines at the very top
	if (lines[0] === "---") {
		const end = lines.findIndex((l, i) => i > 0 && (l === "---" || l === "..."));
		if (end > 0) start = end + 1;
	}
	// Reference links' targets, by label, their own lines left out, and HTML
	// comments left out, those over several lines too
	const refs = new Map();
	refs.footnotes = { defs: new Map(), order: [] };
	const body = [];
	let fenced = false;
	let comment = false;
	let noting;
	for (let line of lines.slice(start)) {
		if (comment) {
			const end = line.indexOf("-->");
			if (end < 0) continue;
			comment = false;
			line = line.slice(end + 3).trimStart();
			if (!line.trim()) continue;
		}
		if (/^\s*(`{3,}|~{3,})/.test(line)) fenced = !fenced;
		if (!fenced) {
			const stripped = line.replace(/<!--[\s\S]*?-->/g, "");
			const open = stripped.indexOf("<!--");
			if (open >= 0) {
				comment = true;
				line = stripped.slice(0, open).trimEnd();
				if (!line.trim()) continue;
			}
		}
		// A footnote's definition, and the indented lines that carry it on
		const note = !fenced && line.match(/^ {0,3}\[\^([^\]\s]+)\]:\s*(.*)$/);
		if (note) {
			noting = note[1].toLowerCase();
			if (!refs.footnotes.defs.has(noting)) refs.footnotes.defs.set(noting, note[2].trim());
			continue;
		}
		if (noting && !fenced && /^( {4}|\t)\S/.test(line)) {
			const defs = refs.footnotes.defs;
			defs.set(noting, `${defs.get(noting)} ${line.trim()}`.trim());
			continue;
		}
		noting = undefined;
		const ref = !fenced && line.match(/^ {0,3}\[([^\]]+)\]:\s*<?(\S+?)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/);
		if (ref) refs.set(ref[1].toLowerCase(), ref[2]);
		else body.push(line);
	}
	const text = blocks(body, refs);
	// The footnotes used, listed at the end in the order they were first used;
	// a definition never used is left out
	const { order, defs } = refs.footnotes;
	const listed = [];
	for (let n = 0; n < order.length; n++) listed.push(`[${n + 1}] ${inline(defs.get(order[n]), refs)}`);
	if (listed.length) text.push("", ...listed);
	return text
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim()
		.concat("\n");
}

function blocks(lines, refs) {
	const out = [];
	let inList = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const next = lines[i + 1];
		const fence = line.match(/^(\s*)(`{3,}|~{3,})/);
		if (fence) {
			const [, indent, mark] = fence;
			// A code block in a list item stays indented under its item
			const under = inList ? indent : "";
			inList = inList && indent.length > 0;
			const close = new RegExp(`^\\s*${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`);
			for (i++; i < lines.length && !close.test(lines[i]); i++) out.push(under + (lines[i].startsWith(indent) ? lines[i].slice(indent.length) : lines[i].trimStart()));
			continue;
		}
		if (!line.trim()) {
			out.push("");
			continue;
		}
		if (!/^\s/.test(line) && !LIST_ITEM.test(line)) inList = false;
		// Indented code: four spaces after a blank line, outside a list
		if (!inList && /^( {4}|\t)/.test(line) && (i === 0 || !lines[i - 1].trim())) {
			for (; i < lines.length && (/^( {4}|\t)/.test(lines[i]) || !lines[i].trim()); i++) out.push(lines[i].replace(/^( {4}|\t)/, ""));
			i--;
			continue;
		}
		if (line.includes("|") && next !== undefined && SEPARATOR.test(next) && next.includes("-")) {
			const rows = [cells(line)];
			for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
			i--;
			// A table in a list item stays indented under its item
			const under = inList ? line.match(/^\s*/)[0] : "";
			inList = inList && under.length > 0;
			out.push(...table(rows, next, refs).map((row) => under + row));
			continue;
		}
		const heading = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/);
		if (heading) {
			out.push(inline(heading[2] || "", refs));
			inList = false;
			continue;
		}
		if (/^ {0,3}([-*_])([ \t]*\1){2,}[ \t]*$/.test(line)) {
			out.push("-".repeat(20));
			inList = false;
			continue;
		}
		const quote = line.match(/^ {0,3}>/);
		if (quote) {
			const quoted = [];
			for (; i < lines.length && /^ {0,3}>/.test(lines[i]); i++) quoted.push(lines[i].replace(/^ {0,3}> ?/, ""));
			i--;
			inList = false;
			out.push(...blocks(quoted, refs).map((l) => (l ? `> ${l}` : ">")));
			continue;
		}
		const item = line.match(LIST_ITEM);
		if (item) {
			const [, indent, marker, space, task, rest] = item;
			out.push(`${indent}${marker}${space}${task || ""}${inline(rest, refs)}`);
			inList = true;
			continue;
		}
		// A heading underlined with === or ---
		if (next !== undefined && /^ {0,3}(=+|-+)[ \t]*$/.test(next) && !inList) {
			out.push(inline(line.trim(), refs));
			i++;
			continue;
		}
		const text = inline(inList ? line : line.replace(/^ {1,3}/, ""), refs);
		// A line that was only HTML tags says nothing
		if (text.trim() || !/^\s*</.test(line)) out.push(text);
	}
	return out;
}

const PRINT_CSS = `
:root {
	--vscode-textCodeBlock-background: #f6f8fa;
	--vscode-widget-border: #d0d7de;
	--vscode-editor-foreground: #1f2328;
}
html, body { background: #ffffff; color: #1f2328; }
html, body { padding: 0; }
body { margin: 0; }
a { color: #0969da; }
code { background: rgba(175, 184, 193, 0.2); border-radius: 4px; padding: 0.1em 0.3em; }
pre code { background: none; padding: 0; }
pre, pre:not(.hljs) { white-space: pre-wrap; word-break: break-word; }
blockquote { border-left-color: #d0d7de; color: #59636e; }
.vscode-light th, .vscode-light td { border: 1px solid #d0d7de; }
img { max-width: 100%; }
pre, blockquote, table, img, tr { break-inside: avoid; }
h1, h2, h3, h4, h5, h6 { break-after: avoid; }
@page { margin: 18mm 16mm; }
`;

// The changes PDF's marks, in GitHub's light diff colours: the page's own
// marks, and a bar beside each changed block, green for added, red for
// removed and blue for changed, as VS Code's gutter colours them
const CHANGES_CSS = `
ins { background: #abf2bc; text-decoration: none; }
del { background: #ffcecb; color: #82071e; text-decoration: line-through; text-decoration-color: #cf222e; }
ins code { background: #abf2bc; }
del code { background: #ffcecb; }
.added { background: #e6ffec; }
.removed { background: #ffebe9; }
.diff-code .dl { display: block; }
.diff-code .dl.added, tr.added > * { background: #e6ffec; }
.diff-code .dl.removed, tr.removed > * { background: #ffebe9; }
.diff-code .dl.removed { text-decoration: line-through; text-decoration-color: #cf222e; }
.changes-head { border-bottom: 1px solid #d0d7de; margin-bottom: 1.2em; padding-bottom: 0.6em; }
.changes-title { font-size: 1.4em; font-weight: 600; margin: 0 0 0.3em; }
.changes-about { color: #59636e; margin: 0; }
.change { border-left: 3px solid #0969da; padding-left: 12px; margin: 0.4em 0; break-inside: avoid; }
.change.bar-added { border-left-color: #1a7f37; background: #e6ffec; }
.change.bar-removed { border-left-color: #cf222e; background: #ffebe9; color: #82071e; text-decoration: line-through; text-decoration-color: #cf222e; }
.change > :first-child { margin-top: 0; }
.change > :last-child { margin-bottom: 0; }
.unchanged { color: #59636e; font-style: italic; border-top: 1px dashed #d0d7de; border-bottom: 1px dashed #d0d7de; padding: 0.2em 0; margin: 0.6em 0; text-align: center; }
`;

// How many lines a run of unchanged blocks holds, from the first one's first
// line to the last one's last, so the blank lines between them count too
function unchangedLines(run) {
	const first = run[0].after || run[0].before;
	const last = run[run.length - 1].after || run[run.length - 1].before;
	return first && last ? last.end - first.start + 1 : run.length;
}

const BARS = { added: "bar-added", removed: "bar-removed" };

// The changes PDF's body: the header, then each changed block inline with
// its bar, and each run of unchanged blocks as one line saying how many lines
// it holds. rows are renderRows' rows: { kind, before, after, inline }.
function changesBody(rows, { file, comparedWith, pullRequest, date }) {
	const about = [comparedWith && `Compared with ${comparedWith}`, pullRequest && `pull request #${pullRequest}`, date].filter(Boolean).join(" · ");
	const head = `<div class="changes-head"><div class="changes-title">Changes to ${escapeHtml(file)}</div>${about ? `<p class="changes-about">${escapeHtml(about)}</p>` : ""}</div>`;
	const out = [head];
	let run = [];
	const flush = () => {
		if (!run.length) return;
		const n = unchangedLines(run);
		out.push(`<p class="unchanged">${n} unchanged line${n === 1 ? "" : "s"}</p>`);
		run = [];
	};
	for (const row of rows) {
		if (row.kind === "same") {
			run.push(row);
			continue;
		}
		flush();
		out.push(`<div class="change ${BARS[row.kind] || "bar-changed"}">${row.inline || ""}</div>`);
	}
	flush();
	if (!rows.some((r) => r.kind !== "same")) out.push(`<p class="unchanged">No changes</p>`);
	return out.join("\n");
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// The page Chrome prints: the rendered file in the preview's styles, light,
// its relative images and links resolved against the file's folder
function pdfHtml({ body, title, folder, css = "" }) {
	const base = new URL(`file://${folder.split(path.sep).map(encodeURIComponent).join("/")}/`).href;
	return `<!DOCTYPE html><html><head><meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<base href="${escapeHtml(base)}">
<style>
${css}
${PRINT_CSS}
</style></head>
<body class="vscode-body vscode-light">
${body}
</body></html>
`;
}

// What Chrome is run with: no window, a profile of its own, no date or
// address printed in the margins, and passwords kept in the profile rather
// than the macOS keychain, so a home with no keychain shows no dialog
function chromeArgs({ html, pdf, profile }) {
	return [
		"--headless",
		"--disable-gpu",
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-extensions",
		"--use-mock-keychain",
		"--password-store=basic",
		`--user-data-dir=${profile}`,
		"--no-pdf-header-footer",
		`--print-to-pdf=${pdf}`,
		new URL(`file://${html.split(path.sep).map(encodeURIComponent).join("/")}`).href,
	];
}

// The preview's stylesheets, as one, or nothing where VS Code has none
function previewCss(mediaDir) {
	return ["markdown.css", "highlight.css"]
		.map((name) => {
			try {
				return fs.readFileSync(path.join(mediaDir, name), "utf8");
			} catch {
				return "";
			}
		})
		.join("\n");
}

const isHtmlFile = (file) => /\.html?$/i.test(String(file || ""));

// An HTML file as Chrome prints it: the file itself, its relative images,
// styles and scripts read from its own folder
function htmlPage(text, folder) {
	const base = `<base href="${escapeHtml(new URL(`file://${folder.split(path.sep).map(encodeURIComponent).join("/")}/`).href)}">`;
	const head = /<head(\s[^>]*)?>/i.exec(text);
	if (head) return text.slice(0, head.index + head[0].length) + base + text.slice(head.index + head[0].length);
	const html = /<html(\s[^>]*)?>/i.exec(text);
	if (html) return `${text.slice(0, html.index + html[0].length)}<head>${base}</head>${text.slice(html.index + html[0].length)}`;
	return base + text;
}

// Run in the printed page once its own scripts have finished: the page first
// as it opens, its tab row and open tab as they are, then every other tab's
// panel on a page of its own under its tab's label. Panels are those marked
// role="tabpanel", or else siblings of one class of which one shows and the
// rest are hidden, each named by a link or button that points at it. A page
// with neither is left as it is.
const ALL_TABS = `(() => {
	const text = (el) => (el ? el.textContent.replace(/\\s+/g, " ").trim() : "");
	const byId = (id) => (id ? document.getElementById(id) : null);
	const shown = (el) => !el.hidden && getComputedStyle(el).display !== "none";
	const pointing = (id) =>
		id
			? [...document.querySelectorAll("a[href], button, [role=tab], [aria-controls], [data-target], [data-bs-target], [data-tab]")].find((t) =>
					[t.getAttribute("aria-controls"), t.getAttribute("href"), t.getAttribute("data-target"), t.getAttribute("data-bs-target"), t.getAttribute("data-tab")].some((v) => v === id || v === "#" + id),
				) || null
			: null;
	const sets = [];
	const marked = [...document.querySelectorAll("[role=tabpanel]")];
	const parents = new Map();
	for (const panel of marked) parents.set(panel.parentElement, [...(parents.get(panel.parentElement) || []), panel]);
	for (const panels of parents.values()) {
		if (panels.length < 2) continue;
		sets.push(
			panels.map((panel) => {
				const named = (panel.getAttribute("aria-labelledby") || "").split(/\\s+/).map(byId).filter(Boolean);
				const tab = named.find((el) => el.getAttribute("role") === "tab") || pointing(panel.id);
				return { panel, label: named.length ? named.map(text).join(" ") : text(tab), tab };
			}),
		);
	}
	if (!sets.length) {
		const seen = new Set();
		for (const el of document.body ? document.body.querySelectorAll("[class]") : []) {
			const parent = el.parentElement;
			const kind = el.classList[0];
			if (!parent || !kind || seen.has(parent.tagName + "." + kind + "@" + [...parent.children].indexOf(el))) continue;
			const siblings = [...parent.children].filter((s) => s.classList[0] === kind);
			siblings.forEach((s) => seen.add(parent.tagName + "." + kind + "@" + [...parent.children].indexOf(s)));
			if (siblings.length < 2 || siblings.filter(shown).length !== 1) continue;
			const tabs = siblings.map((s) => pointing(s.id));
			if (tabs.some((t) => !t)) continue;
			sets.push(siblings.map((panel, i) => ({ panel, label: text(tabs[i]), tab: tabs[i] })));
		}
	}
	for (const set of sets) {
		const open = set.find((s) => shown(s.panel)) || set[0];
		let after = open.panel;
		for (const { panel, label } of set) {
			if (panel === open.panel) continue;
			panel.hidden = false;
			panel.removeAttribute("aria-hidden");
			panel.style.setProperty("display", "block", "important");
			panel.style.setProperty("visibility", "visible", "important");
			panel.style.setProperty("opacity", "1", "important");
			const start = document.createElement("div");
			start.className = "printed-tab";
			start.style.setProperty("break-before", "page");
			if (label) {
				const heading = document.createElement("h2");
				heading.className = "printed-tab-label";
				heading.textContent = label;
				start.append(heading);
			}
			after.after(start);
			start.after(panel);
			after = panel;
		}
	}
})();`;

// An HTML file's page with every tab panel printed: the script goes last, and
// runs on load after the page's own load handlers
function withAllTabs(page) {
	const script = `<script>addEventListener("load", () => setTimeout(() => {${ALL_TABS}}, 0));</script>`;
	const end = /<\/body\s*>/i.exec(page);
	return end ? page.slice(0, end.index) + script + page.slice(end.index) : page + script;
}

// Elements whose start and end are each a line break, and those that stand
// apart from their neighbours by a blank line
const LINE_BLOCK = new Set(["div", "li", "tr", "dt", "dd", "figcaption", "summary", "caption", "header", "footer", "nav", "main", "article", "aside", "address", "details", "dialog", "form", "fieldset", "legend"]);
const PARAGRAPH_BLOCK = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "dl", "table", "pre", "blockquote", "section", "figure", "body"]);
const SKIPPED = /<(head|script|style|noscript|template|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

// The text an HTML file shows: headings and paragraphs as their text, list
// items with a "- " or their number, table cells two spaces apart, images
// as their alt text and preformatted text as it is; the head, scripts and
// styles left out
function htmlToText(html) {
	const source = String(html).replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "").replace(/<![^>]*>/g, "").replace(SKIPPED, "");
	let out = "";
	let pre = 0;
	let cellInRow = 0;
	const lists = [];
	const breakLine = (n) => {
		out = out.replace(/[ \t]+$/, "");
		const have = (/\n*$/.exec(out) || [""])[0].length;
		if (out && have < n) out += "\n".repeat(n - have);
	};
	const tokens = source.split(/(<\/?[a-zA-Z][^>]*>)/);
	for (const token of tokens) {
		const tag = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>$/.exec(token);
		if (!tag) {
			if (pre) out += entities(token);
			else {
				const text = entities(token.replace(/\s+/g, " "));
				out += /(^|\n)$/.test(out) || /[ \t]$/.test(out) ? text.replace(/^ /, "") : text;
			}
			continue;
		}
		const [, closing, rawName, attributes] = tag;
		const name = rawName.toLowerCase();
		if (name === "br") breakLine(1);
		else if (name === "hr") {
			breakLine(2);
			out += "-".repeat(20);
			breakLine(2);
		} else if (name === "img" && !closing) {
			const alt = /\salt\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attributes);
			if (alt) out += entities(alt[2] ?? alt[3]);
		} else if (name === "pre") {
			breakLine(2);
			pre += closing ? -1 : 1;
			pre = Math.max(0, pre);
		} else if (name === "ul" || name === "ol") {
			if (closing) lists.pop();
			else lists.push(name === "ol" ? { next: Number((/\sstart\s*=\s*"?(\d+)/i.exec(attributes) || [])[1] || 1) } : null);
			breakLine(lists.length && !closing ? 1 : 2);
		} else if (name === "li" && !closing) {
			breakLine(1);
			const list = lists.at(-1);
			out += "  ".repeat(Math.max(0, lists.length - 1)) + (list ? `${list.next++}. ` : "- ");
		} else if (name === "tr") {
			breakLine(1);
			cellInRow = 0;
		} else if ((name === "td" || name === "th") && !closing) {
			if (cellInRow++) out = out.replace(/[ \t]+$/, "") + "  ";
		} else if (PARAGRAPH_BLOCK.has(name)) breakLine(2);
		else if (LINE_BLOCK.has(name)) breakLine(1);
	}
	const text = out
		.split("\n")
		.map((line) => line.replace(/[ \t]+$/, ""))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.replace(/^\n+/, "")
		.trimEnd();
	return text ? `${text}\n` : "";
}

// Prints the file's page with Chrome, in a folder of its own that's removed
// after, and puts the PDF at pdf only once Chrome has made one, so a file
// already there is kept when Chrome fails. page, when given, is the whole
// page to print, as an HTML file is printed as it is
async function printPdf({ body, title, folder, pdf, mediaDir, execFile, chrome = CHROME, css = "", page }) {
	const work = fs.mkdtempSync(path.join(os.tmpdir(), "markdown-export-"));
	try {
		const html = path.join(work, "page.html");
		const printed = path.join(work, "page.pdf");
		fs.writeFileSync(html, page !== undefined ? page : pdfHtml({ body, title, folder, css: previewCss(mediaDir) + css }));
		const args = chromeArgs({ html, pdf: printed, profile: path.join(work, "profile") });
		await new Promise((resolve, reject) =>
			execFile(chrome, args, { timeout: CHROME_MS }, (error, stdout, stderr) => {
				let size = 0;
				try {
					size = fs.statSync(printed).size;
				} catch {}
				if (size > 0) resolve();
				else reject(new Error(String(stderr || (error && error.message) || "Chrome made no PDF").trim().split("\n").pop()));
			}),
		);
		fs.copyFileSync(printed, pdf);
	} finally {
		fs.rmSync(work, { recursive: true, force: true });
	}
}

const FORMATS = {
	pdf: { extension: ".pdf", filters: { PDF: ["pdf"] }, title: "Export as PDF" },
	text: { extension: ".txt", filters: { Text: ["txt"] }, title: "Export as Text" },
	changes: { extension: ".pdf", filters: { PDF: ["pdf"] }, title: "Export Changes as PDF" },
};

// The Markdown file a command was run on: the one it was given, else the
// tab in front
function targetOf(vscode, arg) {
	const uri = arg && arg.scheme ? arg : arg && arg.resourceUri && arg.resourceUri.scheme === "file" ? arg.resourceUri : undefined;
	if (uri) return uri;
	const tab = vscode.window.tabGroups && vscode.window.tabGroups.activeTabGroup.activeTab;
	if (tab && tab.input && tab.input.uri) return tab.input.uri;
	const editor = vscode.window.activeTextEditor;
	return editor && editor.document.uri;
}

// Saves the file's export to Downloads under a name nothing else has, or
// where the save dialog says when Downloads can't be written, then offers
// to open it or show it in Finder
async function exportMarkdown(vscode, arg, format, { execFile, mediaDir, chrome = CHROME, exists = fs.existsSync }) {
	const kind = FORMATS[format];
	const uri = targetOf(vscode, arg);
	if (!uri) return vscode.window.showErrorMessage(`${kind.title}: open a Markdown or HTML file first.`);
	if (format === "pdf" && !exists(chrome)) return vscode.window.showErrorMessage(`${kind.title} needs Google Chrome, which isn't in /Applications.`);
	const html = isHtmlFile(uri.path);
	const base = path.basename(uri.path);
	const name = (html ? base.replace(/\.html?$/i, "") : withoutMarkdownExtension(base)) + kind.extension;
	const folder = uri.scheme === "file" ? path.dirname(uri.fsPath) : os.homedir();
	return saveExport(vscode, { kind, name, folder }, async (file) => {
		const text = (await vscode.workspace.openTextDocument(uri)).getText();
		if (format === "text") fs.writeFileSync(file, html ? htmlToText(text) : markdownToText(text));
		else if (html) await printPdf({ page: withAllTabs(htmlPage(text, folder)), folder, pdf: file, execFile, chrome });
		else {
			const body = await vscode.commands.executeCommand("markdown.api.render", isMdxFile(uri.path) ? mdxAsText(text) : text);
			await printPdf({ body, title: path.basename(uri.path), folder, pdf: file, mediaDir, execFile, chrome });
		}
	});
}

// Saves a rendered diff's changes as a PDF named "<name> (changes).pdf".
// page: { original, modified, comparedWith, pullRequest }, the diff's two
// files and what to say it's compared with. The rows come from diffMarkdown
// and renderRows, as the page draws them inline.
async function exportChanges(vscode, page, { execFile, mediaDir, chrome = CHROME, exists = fs.existsSync, rowsOf, now = () => new Date() }) {
	const kind = FORMATS.changes;
	if (!page || !page.original || !page.modified || page.original.toString() === page.modified.toString())
		return vscode.window.showErrorMessage(`${kind.title}: open a Markdown file's rendered diff first.`);
	if (!exists(chrome)) return vscode.window.showErrorMessage(`${kind.title} needs Google Chrome, which isn't in /Applications.`);
	const uri = page.modified;
	const file = path.basename(uri.path);
	const name = `${withoutMarkdownExtension(file)} (changes)${kind.extension}`;
	const folder = uri.scheme === "file" ? path.dirname(uri.fsPath) : os.homedir();
	return saveExport(vscode, { kind, name, folder }, async (pdf) => {
		const [before, after] = await Promise.all([page.original, page.modified].map((u) => vscode.workspace.openTextDocument(u)));
		const rows = await rowsOf(before.getText(), after.getText());
		const date = now().toISOString().slice(0, 10);
		const body = changesBody(rows, { file, comparedWith: page.comparedWith, pullRequest: page.pullRequest, date });
		await printPdf({ body, title: `Changes to ${file}`, folder, pdf, mediaDir, execFile, chrome, css: CHANGES_CSS });
	});
}

// What a diff's old side is, in words, from its address: a commit or branch
// shortened as git shortens it, the staged file, the last commit, or the
// pull request's base; else the diff tab's own label
function comparedWith(original, label) {
	let query = {};
	try {
		query = JSON.parse((original && original.query) || "{}");
	} catch {}
	const short = (ref) => (/^[0-9a-f]{40}$/i.test(ref) ? ref.slice(0, 7) : ref);
	const scheme = original && original.scheme;
	if (scheme === "git") {
		if (query.ref === "" || query.ref === "~") return "the staged file";
		if (query.ref === "HEAD") return "the last commit (HEAD)";
		if (query.ref) return short(query.ref);
	}
	if ((scheme === "review" || scheme === "markdownDiff-git") && query.base) return query.commit ? `the pull request's base (${short(query.commit)})` : "the pull request's base";
	if (scheme === "pr") return query.baseCommit ? `the pull request's base (${short(query.baseCommit)})` : "the pull request's base";
	if (query.commit) return short(query.commit);
	if (query.ref) return short(query.ref);
	return label || "";
}

module.exports = { markdownToText, htmlToText, htmlPage, withAllTabs, pdfHtml, chromeArgs, exportMarkdown, exportChanges, changesBody, comparedWith, CHANGES_CSS, previewCss, CHROME };
