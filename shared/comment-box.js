// What every comment box does, on the rendered Markdown page and the pull
// request overview alike: Enter in a list continues it, Tab and Shift+Tab nest
// and un-nest list items, Cmd+Z undoes in the box, @ suggests the
// repository's people, and the Markdown typed is coloured as the editor
// colours it. commentBoxScript(selector) is the page
// script, with the list helpers from list.js, colouring the boxes the selector
// matches; COMMENT_BOX_CSS and colourRules(colours) are its styles
const { orderOf, stepMark, nextListItem, enterInList, tabInList, listItemOf, numberAt, renumberAfter } = require("./list");

// A comment box's colours, as CSS: each kind of Markdown in the colour and
// style your theme gives it (see theme.js)
function colourRules(colours) {
	return Object.entries(colours || {})
		.map(([name, { color, style = "" }]) => {
			const rules = [
				/^#[0-9a-f]{3,8}$/i.test(color || "") && `color: ${color}`,
				// Drawn thicker, not in a bold font, which is wider and would move the
				// text out from under the cursor
				style.includes("bold") && "text-shadow: 0.35px 0 0 currentColor, -0.35px 0 0 currentColor",
				style.includes("italic") && "font-style: italic",
				style.includes("underline") && "text-decoration: underline",
			].filter(Boolean);
			return rules.length ? `.md-input .t-${name} { ${rules.join("; ")} }` : "";
		})
		.join("\n");
}

// A comment box coloured as the editor colours Markdown: the text box is
// see-through, over a copy of its text with each part in its colour
const COMMENT_BOX_CSS = `.md-input { position: relative; }
.md-input .mirror { position: absolute; inset: 0; overflow: hidden; pointer-events: none; white-space: pre-wrap; overflow-wrap: break-word; color: var(--vscode-input-foreground); border-color: transparent !important; background: var(--vscode-input-background) !important; }
.md-input textarea { position: relative; color: transparent !important; background: transparent !important; caret-color: var(--vscode-input-foreground); }
#mentions { position: fixed; z-index: 20; min-width: 220px; padding: 2px 0; background: var(--vscode-editorSuggestWidget-background); border: 1px solid var(--vscode-editorSuggestWidget-border); color: var(--vscode-editorSuggestWidget-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
#mentions > div { display: flex; align-items: center; gap: 6px; padding: 2px 8px; cursor: pointer; white-space: nowrap; }
#mentions img, #mentions .no-avatar { width: 16px; height: 16px; border-radius: 50%; flex: none; }
#mentions .name { color: var(--vscode-descriptionForeground); }
#mentions > div.on { background: var(--vscode-editorSuggestWidget-selectedBackground); color: var(--vscode-editorSuggestWidget-selectedForeground, inherit); }`;

// @ in a comment box suggests people by login or name, in the order the
// extension sends them as { type: "people", people: [{ login, name, avatar }] }:
// the pull request's own people first, as on GitHub. A word that matches fewer
// than a full list is asked of the page's askPeople(word), when it has one,
// and the people it answers with as { type: "morePeople", people } join the
// end. Up and Down pick, Enter or Tab puts in the login, Escape closes
const MENTIONS = String.raw`let people = [];
const askedPeople = new Set();
function addPeople(more) {
	const known = new Map(people.map((p) => [p.login.toLowerCase(), p]));
	const fresh = [];
	for (const p of more || []) {
		if (!p || !p.login) continue;
		const had = known.get(p.login.toLowerCase());
		if (had) {
			if (!had.name && p.name) had.name = p.name;
			if (!had.avatar && p.avatar) had.avatar = p.avatar;
		} else known.set(p.login.toLowerCase(), p), fresh.push(p);
	}
	people = [...people, ...fresh];
}
addEventListener("message", ({ data }) => {
	if (!data || (data.type !== "people" && data.type !== "morePeople")) return;
	if (data.type === "people") people = [];
	addPeople(data.people);
	const box = document.activeElement;
	if (box && box.matches && box.matches(commentBoxes) && (data.type === "morePeople" || !mentions.hidden)) suggest(box, true);
});
const mentions = document.createElement("div");
mentions.id = "mentions";
mentions.hidden = true;
document.body.append(mentions);
let mentionAt;
function mentionText(text) {
	return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}
function mentionRow(p, i) {
	const avatar = /^https:\/\//.test(p.avatar || "") ? '<img src="' + mentionText(p.avatar) + '" alt="">' : '<span class="no-avatar"></span>';
	return '<div class="' + (i ? "" : "on") + '" data-login="' + mentionText(p.login) + '">' + avatar + "<b>" + mentionText(p.login) + '</b> <span class="name">' + mentionText(p.name || "") + "</span></div>";
}
function suggest(area, answered) {
	const typed = area.value.slice(0, area.selectionStart).match(/(^|\s)@([\w-]*)$/);
	const word = typed && typed[2].toLowerCase();
	const found = typed ? people.filter((p) => (p.login + " " + (p.name || "")).toLowerCase().includes(word)).slice(0, 6) : [];
	if (typed && word && found.length < 6 && !answered && !askedPeople.has(word) && typeof askPeople === "function") askedPeople.add(word), askPeople(word);
	const kept = !mentions.hidden && mentionAt && mentionAt.area === area && mentions.querySelector(".on");
	mentions.hidden = !found.length;
	if (!found.length) return;
	mentionAt = { area, start: area.selectionStart - word.length };
	mentions.innerHTML = found.map(mentionRow).join("");
	// A list redrawn by an answer keeps the person picked
	const picked = kept && answered && [...mentions.children].find((r) => r.dataset.login === kept.dataset.login);
	if (picked) mentions.querySelector(".on").classList.remove("on"), picked.classList.add("on");
	const box = area.getBoundingClientRect();
	mentions.style.left = box.left + "px";
	mentions.style.top = box.bottom + 2 + "px";
}
function mention(login) {
	const { area, start } = mentionAt;
	mentions.hidden = true;
	typeInto(area, start, area.selectionStart, login + " ");
}
document.addEventListener("input", (e) => e.target.matches && e.target.matches(commentBoxes) && suggest(e.target));
document.addEventListener("focusout", () =>
	setTimeout(() => {
		const box = document.activeElement;
		if (!document.hasFocus() || !box || !box.matches(commentBoxes) || !mentionAt || mentionAt.area !== box) mentions.hidden = true;
	}, 150),
);
mentions.addEventListener("mousedown", (e) => {
	const row = e.target.closest("[data-login]");
	if (row) e.preventDefault(), mention(row.dataset.login);
});
document.addEventListener(
	"keydown",
	(e) => {
		if (mentions.hidden) return;
		const rows = [...mentions.children];
		const on = rows.findIndex((r) => r.classList.contains("on"));
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			rows[on].classList.remove("on");
			rows[(on + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length].classList.add("on");
		} else if (e.key === "Enter" || e.key === "Tab") mention(rows[on].dataset.login);
		else if (e.key === "Escape") mentions.hidden = true;
		else return;
		e.preventDefault();
		e.stopPropagation();
	},
	true,
);
`;

const BOXES = String.raw`// Replaces from..to in a comment box with text as typing would, so Cmd+Z
// undoes it
function typeInto(area, from, to, text) {
	area.focus();
	area.setSelectionRange(from, to);
	// Taking text out is a delete: inserting nothing leaves the cursor a
	// character early
	const typed = text ? document.execCommand("insertText", false, text) : from === to || document.execCommand("delete");
	if (!typed) area.setRangeText(text, from, to, "end");
}
// Enter in a list continues it, as VS Code's comment box does: "1. " goes on
// as "2. ", "- " and "* " repeat, a task item starts an unticked one, and
// Enter on an empty item ends the list. The numbered items after it are
// renumbered in the same step, so one undo takes it all back (see list.js)
document.addEventListener("keydown", (e) => {
	const area = e.target;
	if (e.defaultPrevented || e.key !== "Enter" || e.shiftKey || e.metaKey || e.ctrlKey || !area.matches("textarea")) return;
	if (area.selectionStart !== area.selectionEnd) return;
	const before = area.value.slice(0, area.selectionStart).split("\n");
	const line = before.length - 1;
	const change = enterInList(area.value.split("\n"), line, before[line].length);
	if (!change) return;
	e.preventDefault();
	const offset = (text, [row, column]) => text.split("\n").slice(0, row).reduce((sum, l) => sum + l.length + 1, 0) + column;
	typeInto(area, offset(area.value, change.from), offset(area.value, change.to), change.text);
	const at = offset(area.value, change.cursor);
	area.setSelectionRange(at, at);
});
// Tab on a list item nests it under the item above, and Shift+Tab moves it
// back out, renumbering as it goes, for every item the selection touches.
// Off a list, Tab moves focus as it always has
document.addEventListener("keydown", (e) => {
	const area = e.target;
	if (e.defaultPrevented || e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey || !area.matches("textarea")) return;
	const lineOf = (at) => area.value.slice(0, at).split("\n").length - 1;
	const columnOf = (at) => at - area.value.lastIndexOf("\n", at - 1) - 1;
	const start = lineOf(area.selectionStart);
	const end = lineOf(area.selectionEnd);
	const change = tabInList(area.value.split("\n"), start, end, e.shiftKey);
	if (!change) return;
	e.preventDefault();
	if (change.text === undefined) return;
	const anchor = [start, change.shift(start, columnOf(area.selectionStart))];
	const focus = [end, change.shift(end, columnOf(area.selectionEnd))];
	const offset = (text, [row, column]) => text.split("\n").slice(0, row).reduce((sum, l) => sum + l.length + 1, 0) + column;
	typeInto(area, offset(area.value, change.from), offset(area.value, change.to), change.text);
	area.setSelectionRange(offset(area.value, anchor), offset(area.value, focus));
});
// Cmd+Z and Shift+Cmd+Z undo and redo in a comment box. Left to VS Code, they
// would undo in the editor behind the page instead
document.addEventListener(
	"keydown",
	(e) => {
		if (!e.target.matches("textarea") || !e.metaKey || e.altKey || e.ctrlKey || e.key.toLowerCase() !== "z") return;
		e.preventDefault();
		e.stopPropagation();
		document.execCommand(e.shiftKey ? "redo" : "undo");
	},
	true,
);
// The Markdown in a comment box, coloured: headings, list and quote marks,
// inline code, bold, italic and links (styled from your theme by colourRules).
// _ and __ mark italic and bold as GitHub does: not inside a word, as in
// FOO_BAR, and not with a space before the closing one; * and ** anywhere
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const span = (kind, s) => '<span class="t-' + kind + '">' + s + "</span>";
function colourInline(text) {
	return esc(text).replace(
		/(\x60[^\x60]+\x60)|(\*\*[^*]+\*\*|(?<![\p{L}\p{N}_])__[^_\s](?:[^_]*[^_\s])?__(?![\p{L}\p{N}_]))|(\*[^*\s][^*]*\*|(?<![\p{L}\p{N}_])_[^_\s](?:[^_]*[^_\s])?_(?![\p{L}\p{N}_]))|(\[[^\]]*\]\([^)]*\))/gu,
		(all, code, bold, italic, link) => span(code ? "code" : bold ? "bold" : italic ? "italic" : "link", all),
	);
}
function colourMarkdown(text) {
	return text
		.split("\n")
		.map((line) => {
			if (/^#{1,6}\s/.test(line)) return span("heading", esc(line));
			const mark = line.match(/^(\s*)([-*+]|\d+[.)]|>)(\s)/);
			if (!mark) return colourInline(line);
			return mark[1] + span(mark[2] === ">" ? "quote" : "list", esc(mark[2])) + mark[3] + colourInline(line.slice(mark[0].length));
		})
		.join("\n") + "\n";
}
// Gives a comment box its coloured copy, the first time it gets focus
function colourBox(area) {
	if (area.parentElement.matches(".md-input")) return;
	const wrap = document.createElement("div");
	wrap.className = "md-input";
	area.before(wrap);
	const mirror = document.createElement("div");
	mirror.className = "mirror";
	wrap.append(mirror, area);
	// The copy takes the box's font, spacing and place each time it's drawn, as
	// the box changes size when it opens, and its text gets narrower by the
	// width of a scroll bar once it scrolls
	const draw = () => {
		// Grows to fit its text, except a reply box closed to one line
		const closed = area.closest(".reply-box:not(.open)");
		const fit = closed ? "" : "auto";
		if (area.style.height !== fit) area.style.height = fit;
		if (!closed) {
			const edge = area.offsetHeight - area.clientHeight;
			area.style.height = area.scrollHeight + edge + "px";
		}
		const style = getComputedStyle(area);
		for (const p of ["font", "paddingTop", "paddingBottom", "paddingLeft", "borderWidth", "borderStyle", "lineHeight", "letterSpacing", "tabSize"])
			mirror.style[p] = style[p];
		// Exact sizes: offsetWidth rounds, and a copy wider by a fraction of a
		// pixel wraps a line later than the box, leaving the caret elsewhere
		const box = area.getBoundingClientRect();
		const around = wrap.getBoundingClientRect();
		const bar = Math.max(0, Math.round(box.width - area.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)));
		mirror.style.paddingRight = parseFloat(style.paddingRight) + bar + "px";
		Object.assign(mirror.style, {
			inset: "auto",
			top: box.top - around.top + "px",
			left: box.left - around.left + "px",
			width: box.width + "px",
			height: box.height + "px",
			boxSizing: "border-box",
		});
		mirror.innerHTML = colourMarkdown(area.value);
		mirror.scrollTop = area.scrollTop;
	};
	area.addEventListener("input", draw);
	area.addEventListener("focus", () => requestAnimationFrame(draw));
	area.addEventListener("blur", () => requestAnimationFrame(draw));
	area.addEventListener("scroll", () => (mirror.scrollTop = area.scrollTop));
	new ResizeObserver(draw).observe(area);
	draw();
	// Moving the box into the wrapper takes its focus away
	area.focus();
}
`;

// Buttons and tabs every comment box has, as VS Code's comment box labels
// them: Attach File… and Suggest Change under the box, and Write and Preview
// above it, as GitHub has. Preview shows the text as its comment will show,
// in the place of the box
const ATTACH_BUTTON = '<button type="button" class="quiet attach" title="Attach a file to the comment">Attach File…</button>';
const SUGGEST_BUTTON = '<button type="button" class="quiet suggest" title="Suggest a change to these lines">Suggest Change</button>';
const WRITE_TABS =
	'<div class="write-tabs" role="tablist"><button type="button" class="tab write on" role="tab" aria-selected="true" title="Write the comment">Write</button><button type="button" class="tab preview-tab" role="tab" aria-selected="false" title="See the comment as it will show">Preview</button></div>';
const PREVIEW = '<div class="preview" hidden></div>';

// Write and Preview, Attach File… and Suggest Change, for the boxes a page
// draws with WRITE_TABS, PREVIEW and the buttons. The page gives it:
// post(message) to send to the extension; boxError(area, text) to show what
// went wrong; and, where a box is on lines, boxLines(el) as [start, end] and
// boxSuggestLines(el) as those lines' text, and boxPreviewFor(el) as more to
// send with a preview, such as which conversation the box is in. The
// extension answers
// { type: "preview", id, body, start, end } with { type: "preview", id, html }
// and { type: "upload", id, name, mime, data } with
// { type: "uploaded", id, markdown, error }
const BOX_TOOLS = String.raw`// The box a button or tab belongs to, and its text box
const BOX_GROUP = ".new-comment, .reply-box, form, section.review";
const boxArea = (el) => {
	const group = el.closest(BOX_GROUP);
	return group && group.querySelector("textarea");
};
// A file pasted or dropped into a comment box is uploaded to GitHub, as on
// github.com: "![Uploading name…]()" holds its place until its link comes back
const uploading = new Map();
let uploads = 0;
const uploadsFrom = Date.now().toString(36);
// The box a file is uploading into, found again by its Uploading… text once
// the page has been drawn again
function uploadArea({ area, holder }) {
	return area.isConnected ? area : [...document.querySelectorAll(uploadBoxes)].find((box) => box.value.includes(holder)) || area;
}
// While a file uploads into a box, the buttons that send the box's text are
// off, greyed and never hidden, as on github.com, so its Uploading… text is
// never sent. Cmd+Enter presses only a button that's on. holdUploads()
// turns them off again, run after the page is drawn again and after a send's
// answer gives buttons back; a button already off for a send is left to it
const UPLOAD_SENDS = "#post, .reply-post, .reply-resolve, #saveEdit, .save-comment, [data-review]:not([data-review='DISCARD']), .new-comment .post, .reply-box .reply, .reply-box .start-review, .comment .save";
const UPLOAD_GROUP = ".new-comment, .reply-box, form, section.review, .comment .body";
function holdUploads() {
	for (const upload of uploading.values()) {
		const group = uploadArea(upload).closest(UPLOAD_GROUP);
		for (const button of group ? group.querySelectorAll(UPLOAD_SENDS) : []) {
			if (button.disabled) continue;
			button.disabled = true;
			button.dataset.uploading = "";
		}
	}
}
// Every upload's buttons back, a send's still off, then the boxes still
// uploading held again
function releaseUploads() {
	for (const button of document.querySelectorAll("button[data-uploading]")) {
		button.removeAttribute("data-uploading");
		button.disabled = button.hasAttribute("data-held") || (typeof buttonSending === "function" && buttonSending(button));
	}
	holdUploads();
}
function uploadInto(area, files) {
	for (const file of files) {
		const id = "u" + uploadsFrom + "." + ++uploads;
		const name = file.name || "image.png";
		const holder = "![Uploading " + name + "…]()";
		typeInto(area, area.selectionStart, area.selectionEnd, holder);
		uploading.set(id, { area, holder });
		const reader = new FileReader();
		reader.onload = () => post({ type: "upload", id, name, mime: file.type || "application/octet-stream", data: String(reader.result).split(",")[1] });
		reader.readAsDataURL(file);
	}
	holdUploads();
}
const uploadBox = (el) => el.matches && el.matches(uploadBoxes);
document.addEventListener("paste", (e) => {
	const files = [...((e.clipboardData && e.clipboardData.files) || [])];
	if (!uploadBox(e.target) || !files.length) return;
	e.preventDefault();
	uploadInto(e.target, files);
});
document.addEventListener("dragover", (e) => uploadBox(e.target) && e.preventDefault());
document.addEventListener("drop", (e) => {
	const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
	if (!uploadBox(e.target) || !files.length) return;
	e.preventDefault();
	uploadInto(e.target, files);
});
addEventListener("message", ({ data }) => {
	if (data.type !== "uploaded") return;
	// Uploaded from a page since loaded again, which names the file: the box
	// holds the same Uploading… text
	const lost = data.name && "![Uploading " + data.name + "…]()";
	const lostIn = lost && [...document.querySelectorAll("textarea")].find((el) => el.value.includes(lost));
	const upload = uploading.get(data.id) || (lostIn && { area: lostIn, holder: lost });
	if (data.name && (upload || typeof draftsRestored === "undefined" || draftsRestored)) post({ type: "taken", id: data.id });
	if (!upload) return;
	uploading.delete(data.id);
	// The page drawn again while it uploaded has the box anew, holding the
	// same Uploading… text
	const area = uploadArea(upload);
	const at = area.value.indexOf(upload.holder);
	if (at >= 0) typeInto(area, at, at + upload.holder.length, data.markdown);
	releaseUploads();
	if (data.error && typeof boxError === "function") boxError(area, data.error);
});
// Write and Preview: Preview puts the box's text as its comment will show in
// the box's place, the extension rendering it, and a suggested change as the
// commented lines and the lines in their place; Write, or Cmd+click on the
// preview, brings the box back
let previews = 0;
const previewing = new Map();
const caret = new WeakMap();
function showTab(tab) {
	const tabs = tab.closest(".write-tabs");
	const group = tabs.parentElement;
	const area = group.querySelector("textarea");
	const pane = group.querySelector(":scope > .preview");
	const preview = tab.classList.contains("preview-tab");
	for (const t of tabs.querySelectorAll(".tab")) {
		t.classList.toggle("on", t === tab);
		t.setAttribute("aria-selected", String(t === tab));
	}
	const input = area.closest(".md-input") || area;
	// The preview takes the box's place, from its top edge to the bottom of
	// what holds it, so nothing moves, and Write puts the cursor back where
	// it was
	const place = preview && input.style.display !== "none" && { top: area.getBoundingClientRect().top, bottom: input.getBoundingClientRect().bottom };
	if (place) caret.set(area, [area.selectionStart, area.selectionEnd]);
	input.style.display = preview ? "none" : "";
	pane.hidden = !preview;
	if (place) {
		// Padding, as a margin would fold into the tabs' one above
		pane.style.marginTop = "0px";
		const start = pane.getBoundingClientRect().top;
		pane.style.paddingTop = 6 + Math.max(0, place.top - start) + "px";
		pane.style.minHeight = place.bottom - start + "px";
	}
	if (!preview) {
		area.focus();
		const at = caret.get(area);
		if (at) area.setSelectionRange(at[0], at[1]);
		return;
	}
	if (!area.value.trim()) return void (pane.innerHTML = '<p class="nothing">Nothing to preview</p>');
	pane.innerHTML = '<p class="nothing">Loading preview…</p>';
	const id = "p" + ++previews;
	previewing.set(id, pane);
	let start = 0;
	let end = 0;
	try {
		if (typeof boxLines === "function") [start, end] = boxLines(tabs) || [0, 0];
	} catch {}
	post({ type: "preview", id, body: area.value, start, end, ...(typeof boxPreviewFor === "function" ? boxPreviewFor(tabs) : {}) });
}
// Back to Write, for what types into the box while its preview shows
function writeTab(area) {
	const write = (area.closest(".md-input") || area).parentElement.querySelector(":scope > .write-tabs .write");
	if (write && !write.classList.contains("on")) showTab(write);
}
addEventListener("message", ({ data }) => {
	if (data.type !== "preview" || !previewing.has(data.id)) return;
	const pane = previewing.get(data.id);
	previewing.delete(data.id);
	if (!pane.hidden) pane.innerHTML = data.html || '<p class="nothing">Nothing to preview</p>';
});
// Attach File: a file picked from the disk goes into the box as a pasted or
// dropped one does, its link put in at the cursor once GitHub has it
function attachFile(area) {
	const input = document.createElement("input");
	input.type = "file";
	input.addEventListener("change", () => {
		if (!input.files.length) return;
		writeTab(area);
		area.focus();
		uploadInto(area, [...input.files]);
	});
	input.click();
}
// A suggested change of the box's lines typed in at the cursor, as GitHub's
// Suggest button does: the lines as they are now, to change in place. The
// cursor ends on the last of them.
function insertSuggestion(button) {
	const area = boxArea(button);
	const lines = typeof boxSuggestLines === "function" ? boxSuggestLines(button) : undefined;
	if (!area || !lines) return;
	writeTab(area);
	const from = area.selectionStart;
	const before = area.value.slice(0, from);
	const lead = before && !before.endsWith("\n") ? "\n" : "";
	const open = lead + "\x60\x60\x60suggestion\n" + lines.join("\n");
	const text = open + "\n\x60\x60\x60" + (area.value.slice(area.selectionEnd).startsWith("\n") ? "" : "\n");
	typeInto(area, from, area.selectionEnd, text);
	area.setSelectionRange(from + open.length, from + open.length);
	area.dispatchEvent(new Event("input", { bubbles: true }));
}
document.addEventListener("click", (e) => {
	// Cmd+click on a preview goes back to Write
	const shown = e.metaKey && e.target.closest && e.target.closest(".preview");
	const write = shown && shown.parentElement.querySelector(":scope > .write-tabs .write");
	if (write) {
		e.preventDefault();
		return showTab(write);
	}
	const t = (e.target.closest && e.target.closest("button")) || e.target;
	const tab = t.closest && t.closest(".write-tabs .tab");
	if (tab) return showTab(tab);
	const suggest = t.closest && t.closest(".suggest");
	if (suggest) return insertSuggestion(suggest);
	const attach = t.closest && t.closest(".attach");
	if (attach) {
		const area = boxArea(attach);
		if (area) attachFile(area);
	}
});
`;

// The script for every text box on a page: the list keys and undo work in
// each one, and those the selector matches are coloured when they get focus.
// uploads, when given, is the selector of the boxes that take Write and
// Preview, Attach File…, Suggest Change and pasted or dropped files (see
// BOX_TOOLS)
function commentBoxScript(selector, uploads) {
	return (
		`const commentBoxes = ${JSON.stringify(selector)};
${orderOf}
${stepMark}
${nextListItem}
${enterInList}
${tabInList}
${listItemOf}
${numberAt}
${renumberAfter}
` +
		BOXES +
		MENTIONS +
		(uploads ? `const uploadBoxes = ${JSON.stringify(uploads)};\n` + BOX_TOOLS : "") +
		`document.addEventListener("focusin", (e) => e.target.matches && e.target.matches(commentBoxes) && colourBox(e.target));
`
	);
}

// The styles of Write and Preview, as GitHub draws them over its box
const BOX_TOOLS_CSS = `.write-tabs { display: flex; gap: 2px; margin-bottom: 4px; }
.write-tabs .tab { background: none; border: none; border-bottom: 2px solid transparent; color: var(--vscode-descriptionForeground); padding: 2px 8px; cursor: pointer; font: inherit; border-radius: 0; }
.write-tabs .tab.on { color: var(--vscode-foreground); border-bottom-color: var(--vscode-focusBorder); }
.preview { box-sizing: border-box; min-height: 3em; padding: 6px 0; border: none; background: none; }
.preview .nothing { color: var(--vscode-descriptionForeground); margin: 0; }`;

module.exports = { commentBoxScript, colourRules, COMMENT_BOX_CSS, BOX_TOOLS_CSS, ATTACH_BUTTON, SUGGEST_BUTTON, WRITE_TABS, PREVIEW };
