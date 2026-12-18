// Comment threads: new comment boxes, threads laid out and drafts kept: part of the page's script (see page.js), run in the page in
// order after the parts before it
module.exports = String.raw`// The element a line of a block starts: its table row or list item before
// the table or list, which start on the same line as their first one. A line
// inside a list item, such as its second paragraph, a quote in it or a
// wrapped line with no element of its own, is that list item's.
function lineElement(part, line) {
	const at = (e) => Number(part.dataset.line) + Number(e.dataset.line);
	const all = [...part.querySelectorAll(".code-line[data-line]")].filter((e) => !e.closest(".threads"));
	const exact = all.filter((e) => at(e) === Number(line));
	const row = exact.find((e) => e.tagName === "TR" || e.tagName === "LI");
	if (row) return row;
	const before = all.filter((e) => at(e) <= Number(line)).pop();
	const item = before && before.closest("li, tr");
	return item && part.contains(item) ? item : exact[0];
}

// Where a comment on a line of a block goes: under its table row or in its
// list item when the block is numbered line by line, else under the block
function codeThreads(part, line, make = true) {
	const at = (e) => Number(part.dataset.line) + Number(e.dataset.line);
	const mark = [...part.querySelectorAll(".code-line[data-line]")].filter((e) => !e.closest(".threads") && at(e) <= Number(line)).pop();
	const pre = mark && codeBlockOf(mark);
	if (!pre || pre.closest(".diff-code")) return null;
	const code = pre.querySelector("code") || pre;
	const kept = [...code.querySelectorAll(":scope .line-threads")].find((row) => row.dataset.line === String(line));
	if (kept) return kept.querySelector(".threads");
	if (!make) return null;
	const start = at(mark);
	const source = (typeof sourceLines !== "undefined" && sourceLines[part.dataset.commentSide === "left" ? "left" : "right"]) || [];
	const first = /^\s*(\x60{3}|~{3})/.test(source[start - 1] || "") ? start + 1 : start;
	const breaks = Math.max(0, Number(line) - first + 1);
	const walker = document.createTreeWalker(code, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
		acceptNode: (n) => (n.nodeType === Node.ELEMENT_NODE ? (n.matches(".line-threads") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP) : NodeFilter.FILTER_ACCEPT),
	});
	const texts = [];
	for (let text = walker.nextNode(); text; text = walker.nextNode()) texts.push(text);
	const all = texts.map((text) => text.data).join("");
	const count = all.split("\n").length - (all.endsWith("\n") ? 1 : 0);
	if (Number(line) >= first + count) return null;
	let seen = 0;
	let place = breaks === 0 ? code.firstChild : undefined;
	for (const text of breaks > 0 ? texts : []) {
		const index = [...text.data].findIndex((ch) => ch === "\n" && ++seen === breaks);
		if (index < 0) continue;
		place = text.splitText(index + 1);
		break;
	}
	const row = document.createElement("div");
	row.className = "line-threads code-threads";
	row.dataset.line = line;
	row.innerHTML = '<div class="threads"></div>';
	if (place) place.before(row);
	else if (place === null) code.prepend(row);
	else code.append(row);
	return row.querySelector(".threads");
}
function threadsFor(part, line) {
	const inCode = line && part.querySelector(":scope > .ln") && codeThreads(part, line);
	if (inCode) return inCode;
	const el = line && part.querySelector(":scope > .ln") && lineElement(part, line);
	if (el && el.tagName === "TR") {
		let row = el.nextElementSibling;
		if (!row || !row.matches(".line-threads")) {
			row = document.createElement("tr");
			row.className = "line-threads";
			row.innerHTML = '<td colspan="' + el.children.length + '"><div class="threads"></div></td>';
			el.after(row);
		}
		return row.querySelector(".threads");
	}
	if (el && el.tagName === "LI") {
		let box = el.querySelector(":scope > .threads");
		if (!box) el.insertAdjacentHTML("beforeend", '<div class="threads"></div>'), (box = el.lastElementChild);
		return box;
	}
	return part.querySelector(":scope > .threads");
}
// The lines of each side GitHub takes a new comment on, { left, right } of
// [start, end], as the threads message says; none held back without it
let commentable;
function takesComment(side, start, end) {
	if (!commentable || !commentable[side]) return true;
	return commentable[side].some(([s, e]) => s <= end && e >= start);
}
// A block with none of the diff's lines takes no comment: its + and the bar
// beside it don't show
function markCommentable() {
	for (const part of document.querySelectorAll(".part[data-comment-side]")) {
		const start = Number(part.dataset.line);
		const [, end = start] = (part.querySelector(":scope > .lines")?.textContent || "").split("-").map(Number);
		part.classList.toggle("no-add", !takesComment(part.dataset.commentSide, start, end));
	}
}
// In a block numbered line by line, such as a table or a list, the + follows
// the line under the pointer and comments on that line alone
document.addEventListener("mousemove", (e) => {
	const part = e.target.closest(".part");
	const add = part && part.querySelector(":scope > .add");
	if (!add || e.target.closest(".threads") || !part.querySelector(":scope > .ln")) return;
	// By height, so the margin beside a list item counts as that item: the
	// last line, in the page's order, starting above the pointer
	const lines = [...part.querySelectorAll(".code-line[data-line]")].filter((el) => !el.closest(".threads"));
	const line = lines.filter((el) => el.getBoundingClientRect().top <= e.clientY).pop() || lines[0];
	if (!line) return;
	let number = Number(part.dataset.line) + Number(line.dataset.line);
	const pre = codeBlockOf(line);
	const next = lines.map((el) => Number(part.dataset.line) + Number(el.dataset.line)).filter((n) => n > number);
	const labels = pre && !pre.closest(".diff-code") ? [...part.querySelectorAll(":scope > .ln")].filter((l) => Number(l.textContent) >= number && (!next.length || Number(l.textContent) < Math.min(...next))) : [];
	const middle = (l) => {
		const box = l.getBoundingClientRect();
		return box.top + box.height / 2;
	};
	const label = labels.reduce((best, l) => (!best || Math.abs(middle(l) - e.clientY) < Math.abs(middle(best) - e.clientY) ? l : best), null);
	if (label) number = Number(label.textContent);
	if (add.dataset.line === String(number)) return;
	add.dataset.line = number;
	add.classList.toggle("off", !takesComment(part.dataset.commentSide, number, number));
	add.style.top = label ? label.style.top : firstBaseline(line, part);
});
// A box for a new comment, on one line of a block if given. On the new side
// it can suggest a change to its lines.
function newCommentBox(line, suggests) {
	const box = document.createElement("div");
	box.className = "new-comment";
	if (line) box.dataset.line = line;
	const reviewing = document.body.classList.contains("reviewing");
	box.innerHTML =
		'<div class="head"><span class="title">Start discussion</span><span class="tools">' + NEW_BOX.tools + "</span></div>" +
		NEW_BOX.tabs + '<textarea placeholder="Type a new comment"></textarea>' + NEW_BOX.preview +
		'<div class="buttons">' + NEW_BOX.attach + (suggests ? NEW_BOX.suggest : "") +
		'<button class="post' + (reviewing ? "" : " quiet") + '" data-review="1">' + (reviewing ? "Add Review Comment" : "Start Review") + "</button>" +
		'<button class="post">Add Comment</button></div>';
	return box;
}
// Collapse All Comments: every thread folds to its title, as a code file's
// do, a resolved one that was opened back to its resolved line, and so does a
// new comment's box, which opens again from its title
function collapseAll() {
	document.querySelectorAll(".thread").forEach((thread) => {
		thread.classList.add("collapsed");
		thread.classList.remove("open");
		collapsed.add(thread.dataset.id);
	});
	document.querySelectorAll(".new-comment").forEach((box) => box.classList.add("collapsed"));
	drawRuler();
}
// The lines a comment box is on, as [start, end] of the new side: a thread's
// own, or the one line the + was on, else the whole block
function boxLines(button) {
	const thread = button.closest(".thread");
	if (thread) return [Number(thread.dataset.start), Number(thread.dataset.end)];
	const box = button.closest(".new-comment");
	const part = box.closest(".part");
	const start = Number(part.dataset.line);
	const [, end = start] = (part.querySelector(":scope > .lines")?.textContent || "").split("-").map(Number);
	const line = Number(box.dataset.line);
	return line >= start && line <= end ? [line, line] : [start, end];
}
document.addEventListener("click", (e) => {
	// A click on a button's label or icon is a click on the button
	const t = (e.target.closest && e.target.closest("button")) || e.target;
	const add = t.closest(".add");
	if (add) {
		const part = add.closest(".part");
		if (part.querySelector(".new-comment") || part.classList.contains("no-add") || add.classList.contains("off")) return;
		const threads = threadsFor(part, add.dataset.line);
		const box = newCommentBox(add.dataset.line, part.dataset.commentSide === "right");
		threads.append(box);
		box.querySelector("textarea").focus();
		drawRuler();
		return;
	}
	// Comment on file: a box above the blocks, for a comment on no line
	if (t.closest(".file-comment")) return openFileComment();
	if (t.closest(".collapse-all")) return collapseAll();
	const newBox = t.closest(".new-comment");
	if (newBox && t.closest(".refresh")) return send(t.closest(".refresh"), { type: "refresh" }, "");
	// A collapsed new comment opens again from its title
	if (newBox && newBox.classList.contains("collapsed") && !t.closest(".cancel")) {
		newBox.classList.remove("collapsed");
		newBox.querySelector("textarea").focus();
		return drawRuler();
	}
	const cancel = t.closest(".new-comment .cancel");
	if (cancel) {
		const row = cancel.closest(".line-threads");
		cancel.closest(".new-comment").remove();
		if (row && !row.querySelector(".thread")) row.remove();
		saveDrafts();
		return drawRuler();
	}
	if (t.matches(".new-comment .post")) {
		const box = t.closest(".new-comment");
		const part = box.closest(".part");
		const body = box.querySelector("textarea").value.trim();
		if (!body || t.disabled) return;
		box.dataset.sent = "1";
		const line = box.dataset.line ? Number(box.dataset.line) : undefined;
		const busy = !t.dataset.review ? "Posting…" : document.body.classList.contains("reviewing") ? "Adding…" : "Starting review…";
		if (box.dataset.file) return send(t, { type: "comment", file: true, body, review: !!t.dataset.review }, busy, box.querySelector("textarea"));
		return send(t, { type: "comment", row: Number(part.dataset.row), side: part.dataset.commentSide, line, body, review: !!t.dataset.review }, busy, box.querySelector("textarea"));
	}
	// A click outside a comment's menu or reaction picker closes it
	document.querySelectorAll(".thread .menu:not([hidden]), .thread .picker:not([hidden])").forEach((el) => {
		if (!el.parentElement.contains(t)) el.hidden = true;
	});
	const thread = t.closest(".thread");
	if (!thread) return;
	// The resolved line opens and folds the thread, except its Unresolve
	if (t.closest(".resolved-line") && !t.matches(".unresolve")) return thread.classList.toggle("open");
	if (t.matches(".refresh")) return send(t, { type: "refresh" }, "");
	if (t.matches(".collapse")) {
		thread.classList.toggle("collapsed");
		thread.classList.contains("collapsed") ? collapsed.add(thread.dataset.id) : collapsed.delete(thread.dataset.id);
		return drawRuler();
	}
	if (t.matches(".go-review")) return send(t, { type: "openReview" }, "Opening…");
	// Finish Review in a thread's title asks the choices it offers everywhere
	if (t.matches(".submit-review")) return send(t, { type: "finishReview" }, "Submitting…");
	if (t.matches(".discard-review")) return send(t, { type: "discard" }, "Discarding…");
	if (t.matches(".more, .react")) {
		const list = t.nextElementSibling;
		list.hidden = !list.hidden;
		return;
	}
	const chosen = t.closest(".reaction, .picker button");
	if (chosen) {
		const mine = [...t.closest(".reactions").querySelectorAll(".reaction.mine")].some((r) => r.dataset.content === chosen.dataset.content);
		return send(chosen, { type: "react", comment: t.closest(".comment").dataset.id, content: chosen.dataset.content, add: !mine });
	}
	if (t.matches(".reply-resolve")) {
		const area = thread.querySelector(".reply-box textarea");
		if (!area.value.trim()) return;
		return send(t, { type: "reply", thread: thread.dataset.id, body: area.value.trim(), resolve: true }, "Replying…", area);
	}
	if (t.matches(".reply, .start-review")) {
		const area = thread.querySelector(".reply-box textarea");
		if (!area.value.trim()) return;
		// Start Review: the reply is the first comment of a new review
		if (t.matches(".start-review")) return send(t, { type: "reply", thread: thread.dataset.id, body: area.value.trim(), review: true }, "Starting review…", area);
		return send(t, { type: "reply", thread: thread.dataset.id, body: area.value.trim() }, "Replying…", area);
	}
	if (t.matches(".apply-suggestion")) return send(t, { type: "applySuggestion", key: t.dataset.key }, "Applying…");
	if (t.matches(".resolve, .unresolve")) {
		const resolving = t.matches(".resolve");
		return send(t, { type: "resolve", thread: thread.dataset.id, resolved: resolving }, resolving ? "Resolving…" : "Unresolving…");
	}
	const comment = t.closest(".comment");
	// A pick from a comment's ... menu puts the menu away
	const menu = t.closest(".thread .menu");
	if (menu) menu.hidden = true;
	if (t.matches(".copy-link")) return post({ type: "copyLink", url: t.dataset.url });
	if (t.matches(".open-link, .reference-issue")) return post({ type: "link", href: t.dataset.url });
	if (t.matches(".copy-markdown")) return post({ type: "copyMarkdown", text: comment.dataset.raw || "" });
	// Quote reply: the comment's text quoted into its thread's reply box
	if (t.matches(".quote-reply")) {
		const area = thread.querySelector(".reply-box textarea");
		if (!area) return;
		const quote = (comment.dataset.raw || "").split("\n").map((line) => "> " + line).join("\n");
		area.focus();
		typeInto(area, area.value.length, area.value.length, (area.value.trim() ? "\n\n" : "") + quote + "\n\n");
		area.dispatchEvent(new Event("input", { bubbles: true }));
		return;
	}
	if (t.matches(".delete")) return send(t, { type: "delete", comment: comment.dataset.id }, "Deleting…");
	if (t.matches(".hide, .unhide")) return send(t, { type: t.matches(".hide") ? "minimize" : "unminimize", comment: comment.dataset.id }, t.matches(".hide") ? "Hiding…" : "Showing…");
	if (t.matches(".edit")) {
		const body = comment.querySelector(".body");
		// Already being edited: what is typed stays
		if (body.querySelector("textarea")) return body.querySelector("textarea").focus();
		// What Cancel puts back, with nothing asked of GitHub
		comment.shown = body.innerHTML;
		body.innerHTML = NEW_BOX.tabs + "<textarea></textarea>" + NEW_BOX.preview + '<div class="edit-buttons"><button class="quiet cancel-edit">Cancel</button><button class="save">Save</button></div>';
		body.querySelector("textarea").value = comment.dataset.raw;
		body.querySelector("textarea").focus();
		return;
	}
	if (t.matches(".save")) {
		const area = comment.querySelector(".body textarea");
		// Nothing to send: an empty box stays open, as an empty reply does, and
		// one that's the same closes as Cancel does
		if (!area.value.trim()) return;
		if (area.value === comment.dataset.raw.replace(/\r\n?/g, '\n')) return comment.querySelector(".cancel-edit").click();
		return send(t, { type: "edit", comment: comment.dataset.id, body: area.value }, "Saving…", area);
	}
	if (t.matches(".cancel-edit")) {
		if (comment.shown !== undefined) comment.querySelector(".body").innerHTML = comment.shown;
		return drawRuler();
	}
});
// On a comment with focus, and not in a box being typed in, as in a code
// file's comment box: e edits it and d deletes it when it's yours, and c
// copies its link
document.addEventListener("keydown", (e) => {
	const comment = e.target;
	if (!comment.matches || !comment.matches(".thread .comment") || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
	const which = { e: ".edit", d: ".delete", c: ".copy-link" }[e.key];
	const button = which && comment.querySelector(":scope > div > .actions " + which);
	if (!button) return;
	e.preventDefault();
	button.click();
});
// The reply box grows while it has focus, and goes back to one line when
// focus leaves it empty
document.addEventListener("focusin", (e) => {
	const box = e.target.closest(".reply-box");
	if (box && !box.classList.contains("open")) box.classList.add("open"), e.target.dispatchEvent(new Event("input", { bubbles: true })), drawRuler();
});
document.addEventListener("focusout", (e) => {
	const box = e.target.closest(".reply-box");
	if (!box || box.contains(e.relatedTarget) || box.querySelector("textarea").value.trim()) return;
	box.classList.remove("open");
	box.querySelector("textarea").dispatchEvent(new Event("input", { bubbles: true }));
	drawRuler();
});
// Whether a box on the page has focus, so Cmd+Enter and the thread keys
// that act on the pull request leave what you type alone
const typingBox = (el) => el && el.matches && el.matches("textarea, input");
document.addEventListener("focusin", (e) => typingBox(e.target) && post({ type: "typing", on: true }));
document.addEventListener("focusout", (e) => typingBox(e.target) && !typingBox(e.relatedTarget) && post({ type: "typing", on: false }));
// Threads you collapsed, kept collapsed when the threads are drawn again
const collapsed = new Set();

// Which threads show, as Filter Comments in the tab's toolbar chose
function showThreadsOf({ resolved, unresolved }) {
	document.body.classList.toggle("hide-resolved", !resolved);
	document.body.classList.toggle("hide-unresolved", !unresolved);
	drawRuler();
}
addEventListener("message", ({ data }) => data.type === "filter" && showThreadsOf(data));
// Hide Comments: the file alone, or its comments back
function hideComments(hidden) {
	document.body.classList.toggle("comments-hidden", !!hidden);
	drawRuler();
}
addEventListener("message", ({ data }) => data.type === "hideComments" && hideComments(data.hidden));

// The pull request's threads, under the blocks they're on, on their side
addEventListener("message", ({ data }) => {
	if (data.type !== "threads") return;
	document.body.classList.toggle("comments", data.enabled);
	document.body.classList.toggle("can-add", data.canAdd !== false);
	drawSticky();
	commentable = data.commentable;
	markCommentable();
	document.body.classList.toggle("reviewing", !!data.pending);
	// A box already open says what its button does now, unless it's sending
	document.querySelectorAll(".new-comment .post[data-review]:not(.busy)").forEach((b) => (b.textContent = data.pending ? "Add Review Comment" : "Start Review"));
	document.querySelectorAll(".new-comment .post[data-review]").forEach((b) => b.classList.toggle("quiet", !data.pending));
	if (data.filter) showThreadsOf(data.filter);
	if ("hidden" in data) hideComments(data.hidden);
	// A thread being written in is left as it is, so the box keeps its text,
	// cursor and focus. A sent box is told by its button still being off, so
	// this is worked out before the buttons come back
	const busy = busyThreads();
	doneAwaitingRedraw.forEach(putBack);
	doneAwaitingRedraw = [];
	// A new comment GitHub took comes back as a thread; the others, one still
	// being sent included, stay put
	document.querySelectorAll(".new-comment").forEach((box) => box.dataset.sent && !sendingIn(box) && box.remove());
	document.querySelectorAll(".skeleton").forEach((el) => el.remove());
	lastThreads = data.threads;
	layThreads(busy);
	if (typeof holdUploads === "function") holdUploads();
	// The page drawn again for a change to the file starts with none of its
	// boxes: the ones saved before come back the first time
	if (!draftsRestored) {
		draftsRestored = true;
		putBackDrafts(savedDrafts());
	}
	saveDrafts();
	if (!findBox.hidden) search(false);
	// Threads drawn before the page has loaded are revealed again once it has
	if (revealing) reveal(revealing), document.readyState === "complete" && (revealing = 0);
	// The threads it had, put back since its html loaded, move its place
	else if (data.again && returned && !openedAt.line) scrollTo(0, (placeBack = keptAt.scrollY || 0));
});
// The threads last sent, and the ones among them held back because their
// thread was being written in
let lastThreads = [];
let placeBack = 0;
let heldBack = 0;
// What a thread shows, apart from how long ago each comment was and the
// signed image addresses, which change on every load
const threadKey = (html) =>
	html
		.replace(/(<span class="when"[^>]*>)[^<]*/g, "$1")
		.replace(/(private-user-images\.githubusercontent\.com\/[^"?]*)\?[^"]*/g, "$1");
// Threads with a reply or edit box open on unsent text, or with the cursor in
// one of their boxes, unless GitHub took that box's text, and threads with
// something still being sent
function busyThreads() {
	const focused = document.activeElement;
	return new Set(
		[...document.querySelectorAll(".thread")].filter((thread) => {
			if (sendingIn(thread)) return true;
			const replySent = !!thread.querySelector(".reply:disabled:not([data-uploading])");
			const reply = thread.querySelector(".reply-box textarea");
			const editing = [...thread.querySelectorAll(".comment .body textarea")].some(
				(area) => !area.closest(".comment").querySelector(".save:disabled:not([data-uploading])"),
			);
			const typingIn = thread.contains(focused) && focused.matches("textarea") && !focused.readOnly && !(focused === reply && replySent);
			return editing || typingIn || (reply && reply.value && !replySent);
		}),
	);
}
// Where a thread goes in one layout's copy of the page
function threadsBox(copy, { row, side, line }) {
	// A comment on the whole file is shown once, above both layouts
	if (row === "file") return copy === "#file-comments" ? document.querySelector("#file-comments > .threads") : null;
	if (copy === "#file-comments") return null;
	const part = document.querySelector(copy + ' [data-row="' + row + '"][data-comment-side="' + side + '"]');
	if (part) return threadsFor(part, line);
	// Inline, a block on both sides is numbered by the new side: a comment on
	// the old side's lines goes under the whole block
	const both = copy === "#inline" && document.querySelector('#inline [data-row="' + row + '"]:not(.empty)');
	return both && both.querySelector(":scope > .threads");
}
// The threads put in place one by one: one that's the same stays, with only
// its times brought up to date, one that changed is swapped for the new, one
// that's gone goes, and a busy one is left alone until it isn't
function layThreads(busy) {
	heldBack = 0;
	for (const copy of ["#sides", "#inline", "#file-comments"]) {
		const root = document.querySelector(copy);
		if (!root) continue;
		const wanted = new Set();
		for (const thread of lastThreads) {
			const box = threadsBox(copy, thread);
			if (!box) continue;
			const template = document.createElement("template");
			template.innerHTML = thread.html;
			const made = template.content.firstElementChild;
			const id = made.dataset.id;
			wanted.add(id);
			made.dataset.key = threadKey(thread.html);
			const now = [...root.querySelectorAll(".thread")].find((el) => el.dataset.id === id);
			if (now && now.dataset.key === made.dataset.key && now.parentElement === box) {
				const times = made.querySelectorAll(".comment .when");
				now.querySelectorAll(".comment .when").forEach((el, i) => times[i] && (el.textContent = times[i].textContent));
				continue;
			}
			if (now && busy.has(now)) {
				heldBack++;
				continue;
			}
			if (now && now.parentElement === box) now.replaceWith(made);
			else now && now.remove(), box.append(made);
			made.classList.toggle("collapsed", collapsed.has(id));
			if (made.closest(".part.folded")) unfold(made.closest(".part").dataset.fold);
			// A thread on a line in a closed <details> opens it, so it shows
			for (let closed = made.closest("details:not([open])"); closed; closed = closed.parentElement.closest("details:not([open])")) closed.open = true;
		}
		for (const el of root.querySelectorAll(".thread"))
			if (!wanted.has(el.dataset.id)) busy.has(el) ? heldBack++ : el.remove();
		root.querySelectorAll(".line-threads").forEach((row) => row.querySelector(".thread, .new-comment") || row.remove());
	}
	drawRuler();
}
// A thread held back is brought up to date once nothing is written in it
document.addEventListener("focusout", () => heldBack && setTimeout(() => heldBack && layThreads(busyThreads())));
document.addEventListener("click", () => heldBack && setTimeout(() => heldBack && layThreads(busyThreads())));
// How long ago each comment was, kept up to date without asking GitHub
setInterval(() => {
	for (const el of document.querySelectorAll(".comment .when[data-at]")) {
		const text = age(el.dataset.at, Date.now());
		if (el.textContent !== text) el.textContent = text;
	}
}, 60000);
// Grey bars where a comment will show, while GitHub is asked for it; gone
// with the threads, or when there are none to show
function showSkeleton(line) {
	let part;
	for (const p of shown().querySelectorAll('.part[data-line][data-comment-side="' + revealingSide + '"]'))
		if (Number(p.dataset.line) <= line) part = p;
	if (!part) return;
	threadsFor(part, line).insertAdjacentHTML(
		"beforeend",
		'<div class="skeleton" aria-label="Loading comments"><span class="avatar"></span><div><div class="bar who"></div><div class="bar"></div><div class="bar short"></div></div></div>',
	);
}
addEventListener("message", ({ data }) => data.type === "noThreads" && document.querySelectorAll(".skeleton").forEach((el) => el.remove()));
// Unsent replies and edits: each thread is in both layouts' copies of the
// page (#sides and #inline), or above them (#file-comments) when it's on the
// whole file, and a draft goes back into the copy it was written in
function keepTexts() {
	const focused = document.activeElement;
	const copy = (el) => el.closest("#sides, #inline, #file-comments").id;
	const replies = [...document.querySelectorAll(".thread")]
		.map((thread) => ({ id: thread.dataset.id, area: thread.querySelector(".reply-box textarea"), sent: thread.querySelector(".reply:disabled:not([data-uploading])") }))
		.filter(({ area, sent }) => area && area.value && !sent)
		.map(({ id, area }) => ({ id, copy: copy(area), value: area.value, focused: area === focused }));
	const edits = [...document.querySelectorAll(".comment")]
		.map((comment) => ({ id: comment.dataset.id, area: comment.querySelector(".body textarea"), sent: comment.querySelector(".save:disabled:not([data-uploading])") }))
		.filter(({ area, sent }) => area && !sent)
		.map(({ id, area }) => ({ id, copy: copy(area), value: area.value, focused: area === focused }));
	return { replies, edits };
}
// The unsent text in comment boxes, kept in the page's saved state as you
// type, so a page drawn again for a change to the file puts it back
let draftsRestored = false;
function saveDrafts() {
	const focused = document.activeElement;
	const boxes = [...document.querySelectorAll(".new-comment")]
		.filter((box) => !box.dataset.sent && (box.dataset.file || box.closest(".part")))
		.map((box) => {
			const part = box.closest(".part");
			if (!part) return { file: true, value: box.querySelector("textarea").value, focused: box.contains(focused) };
			return { row: part.dataset.row, side: part.dataset.side, line: box.dataset.line, value: box.querySelector("textarea").value, focused: box.contains(focused) };
		});
	const { replies, edits } = keepTexts();
	vscode.setState({ ...vscode.getState(), drafts: { boxes, replies, edits } });
}
// Saved drafts as putBackDrafts takes them, each new comment box made again
function savedDrafts() {
	const { boxes = [], replies = [], edits = [] } = (vscode.getState() || {}).drafts || {};
	return {
		boxes: boxes.map(({ file, row, side, line, value, focused }) => {
			const part = !file && document.querySelector('[data-row="' + row + '"][data-side="' + side + '"]');
			const box = newCommentBox(line, !!part && part.dataset.commentSide === "right");
			box.querySelector("textarea").value = value;
			if (file) box.dataset.file = "1";
			return { box, part, focused };
		}),
		replies,
		edits,
	};
}
document.addEventListener("input", (e) => e.target.closest && e.target.closest(".new-comment, .thread") && saveDrafts());
function putBackDrafts({ boxes, replies, edits }) {
	// The box you were in gets the cursor back once all are in place, as
	// opening an edit takes it
	let typingIn;
	const again = (area, focused) => {
		area.dispatchEvent(new Event("input", { bubbles: true }));
		if (focused) typingIn = area;
	};
	for (const { box, part, focused } of boxes) {
		if (box.dataset.file) {
			document.querySelector("#file-comments > .threads").append(box);
			if (focused) typingIn = box.querySelector("textarea");
			continue;
		}
		const now = part && document.querySelector('[data-row="' + part.dataset.row + '"][data-side="' + part.dataset.side + '"]');
		if (!now) continue;
		threadsFor(now, box.dataset.line).append(box);
		if (focused) typingIn = box.querySelector("textarea");
	}
	for (const { id, copy, value, focused } of replies) {
		const box = document.querySelector("#" + copy + ' .thread[data-id="' + id + '"] .reply-box');
		if (!box) continue;
		box.classList.add("open");
		box.querySelector("textarea").value = value;
		again(box.querySelector("textarea"), focused);
	}
	for (const { id, copy, value, focused } of edits) {
		const edit = document.querySelector("#" + copy + ' .comment[data-id="' + id + '"] .edit');
		if (!edit) continue;
		edit.click();
		const area = edit.closest(".comment").querySelector(".body textarea");
		area.value = value;
		again(area, focused);
	}
	if (typingIn) typingIn.focus();
}

// Comment on file: a box above the blocks, for a comment on no line. From the
// page's button, or from the tab's toolbar, which an HTML page has instead
function openFileComment() {
	const threads = document.querySelector("#file-comments > .threads");
	const open = threads.querySelector(".new-comment");
	const box = open || newCommentBox(undefined, false);
	if (!open) {
		box.dataset.file = "1";
		threads.append(box);
	}
	// From the copy in the pinned headings, the page goes back up to the box
	box.scrollIntoView({ block: "nearest" });
	box.querySelector("textarea").focus({ preventScroll: true });
	drawSticky();
}
addEventListener("message", ({ data }) => data.type === "commentOnFile" && openFileComment());
`;
