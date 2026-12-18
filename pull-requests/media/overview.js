// The overview page: links go to the extension, which opens them in the
// browser; Quote reply in a comment's ... menu quotes it into the box, or
// into its conversation's reply box; Comment or Cmd+Enter posts
// what's in the box. The review box sends your review (Cmd+Enter is Comment),
// and the merge box merges, closes or marks ready, which the extension
// confirms first. A check opens to its summary, and a failed GitHub Actions
// one offers its failed steps' log and to run its failed jobs again; Edit
// beside Reviewers and Labels picks them again, and ↻ asks a reviewer again.
// Edit beside the title changes the title and description. A comment you
// may change has Edit and Delete; a reaction adds yours or takes it off, and
// ☺ picks a new one. The extension sends the page again when GitHub's answer
// changes, keeping what's typed, a comment being edited, and which checks
// are open.
const vscode = acquireVsCodeApi();
const page = document.getElementById("page");
const post = (msg) => vscode.postMessage(msg);
const fill = (area, text) => {
	area.value = text;
	if (typeof colourBox === "function" && area.matches(commentBoxes)) colourBox(area);
	area.dispatchEvent(new Event("input", { bubbles: true }));
};

// The people @ suggests past the pull request's own, asked of the
// repository by what was typed (see shared/comment-box.js)
const askPeople = (word) => post({ type: "mentionQuery", q: word });

// What the shared comment boxes ask of the page (see shared/comment-box.js):
// where to show what went wrong, and for a box in a review comment's
// conversation the lines it's on, their text, and which conversation it is
function boxError(area, text) {
	const group = area.closest(".thread, form, section.review, .comment") || page;
	const where = group.querySelector(".thread-error, .comment-error, #error, #reviewError, #editError");
	if (where) where.textContent = text;
}
const threadOf = (el) => el.closest(".thread[data-thread]");
function boxLines(el) {
	const thread = threadOf(el);
	return thread && thread.dataset.start ? [Number(thread.dataset.start), Number(thread.dataset.end)] : [0, 0];
}
function boxSuggestLines(el) {
	const thread = threadOf(el);
	try {
		return thread && thread.dataset.lines ? JSON.parse(thread.dataset.lines) : undefined;
	} catch {
		return undefined;
	}
}
function boxPreviewFor(el) {
	const thread = threadOf(el);
	return thread ? { thread: thread.dataset.thread } : {};
}

// A box's text sent, by its button or by Cmd+Enter alike, through
// guardedSend (shared/send-guard.js): the button pressed spins and says what
// it's doing, and every button of its box is off until its answer comes,
// through the page being drawn again
function holdBox(button, label, box = button && (button.closest("form") || button.parentElement)) {
	if (!button || button.disabled) return;
	holdButton(button, label);
	for (const b of box.querySelectorAll("button")) holdButton(b);
}
const holder = (selector, key, value) => [...page.querySelectorAll(selector)].find((x) => x.dataset[key] === value);
const threadById = (id) => holder(".thread[data-thread]", "thread", id);
const commentById = (id) => holder(".comment[data-id]", "id", id);

// What each send took from its box. Once GitHub has it, a box keeps only
// what was typed after it
const sentTexts = new Map();
function sentFrom(send, text) {
	sentTexts.set(send, text);
}
function emptySent(send, area) {
	const sent = sentTexts.get(send);
	sentTexts.delete(send);
	if (!area) return;
	const text = area.value;
	if (sent === undefined || text.trim() === sent.trim()) fill(area, "");
	else if (text.startsWith(sent)) fill(area, text.slice(sent.length).trimStart());
}

// A conversation's reply sent, with Reply and Resolve the conversation
// resolved after it
function replyThread(form, resolve) {
	const thread = threadOf(form);
	const area = form.querySelector("textarea");
	const button = form.querySelector(resolve ? ".reply-resolve" : ".reply-post");
	if (!thread || !area.value.trim() || !button || button.disabled) return;
	const id = thread.dataset.thread;
	const selector = resolve ? ".reply-resolve" : ".reply-post";
	thread.querySelector(".thread-error").textContent = "";
	const send = guardedSend({ type: "replyThread", thread: id, body: area.value, ...(resolve ? { resolve: true } : {}) }, () => {
		const again = threadById(id);
		const box = again && again.querySelector(".reply-box");
		if (box) holdBox(box.querySelector(selector), "Replying…", box);
	});
	sentFrom(send, area.value);
}

function postComment() {
	const text = document.getElementById("text");
	const body = text && text.value.trim();
	if (!body) return;
	const button = document.getElementById("post");
	if (button.disabled) return;
	document.getElementById("error").textContent = "";
	sentFrom(guardedSend({ type: "comment", body }, () => holdBox(document.getElementById("post"), "Posting…")), text.value);
}

// The review and merge boxes' buttons wait while GitHub is asked, the one
// clicked saying what it's doing until the answer comes
const WORKING = {
	COMMENT: "Commenting…",
	APPROVE: "Approving…",
	REQUEST_CHANGES: "Requesting changes…",
	DISCARD: "Discarding…",
	merge: "Merging…",
	mergeAdmin: "Merging…",
	enableAutoMerge: "Enabling…",
	disableAutoMerge: "Disabling…",
	updateBranch: "Updating…",
	resolveConflicts: "Merging…",
	ready: "Marking ready…",
	convertToDraft: "Converting…",
	close: "Closing…",
	reopen: "Reopening…",
	deleteBranch: "Deleting…",
	rerun: "Re-running…",
	edit: "Editing…",
	base: "Changing…",
	icon: "…",
};
// The review and merge boxes' buttons off while one is sent, the clicked one
// found again by what it's for when the page is drawn again
const KINDS = ["review", "act", "rerun", "edit", "rerequest", "dismiss"];
const BUSY = "[data-review], [data-act], [data-rerun], [data-edit], [data-rerequest], [data-dismiss]";
function sendBusy(clicked, message) {
	const kind = KINDS.find((k) => clicked.dataset[k] !== undefined);
	const selector = kind && `[data-${kind}="${CSS.escape(clicked.dataset[kind])}"]`;
	let first = clicked;
	return guardedSend(message, () => {
		const b = first || (selector && page.querySelector(selector));
		first = undefined;
		if (b) {
			const d = b.dataset;
			holdButton(b, WORKING[d.review || d.act || (d.rerun !== undefined && "rerun") || (d.edit === "base" && "base") || (d.edit !== undefined && "edit") || "icon"] || b.textContent);
		}
		for (const other of page.querySelectorAll(BUSY)) holdButton(other);
	});
}

// What each edit began from, by its draft's name, sent with it so one that
// GitHub's text changed under is asked about before it's saved
const bases = new Map();
const drawnForm = () => ({ title: document.getElementById("editTitle").defaultValue, body: document.getElementById("editBody").defaultValue });

// The title and description's edit form, shown in place of the title, or put
// away; values, when given, fill it as it was before the page was drawn again
function editing(on, values) {
	const form = document.getElementById("editForm");
	if (!form) return;
	if (on && !values && form.hidden) bases.set("description", drawnForm());
	form.hidden = !on;
	const title = page.querySelector("h1");
	if (title) title.hidden = on;
	if (values) {
		document.getElementById("editTitle").value = values.title;
		fill(document.getElementById("editBody"), values.body);
	}
	if (on && !values) document.getElementById("editTitle").focus();
}

function saveEdit() {
	const save = document.getElementById("saveEdit");
	if (!save || save.disabled) return;
	document.getElementById("editError").textContent = "";
	const values = { title: document.getElementById("editTitle").value, body: document.getElementById("editBody").value };
	sentFrom(guardedSend({ type: "editPullRequest", ...values, base: bases.get("description") }, () => holdBox(document.getElementById("saveEdit"), "Saving…")), values);
}

// Neither sends while the review box's buttons wait for GitHub's answer
function discardReview() {
	const button = page.querySelector('[data-review="DISCARD"]');
	if (!button || button.disabled) return;
	document.getElementById("reviewError").textContent = "";
	sendBusy(button, { type: "discardReview" });
}

function review(event) {
	const text = document.getElementById("reviewText");
	const button = page.querySelector(`[data-review="${event}"]`);
	if (!button || button.disabled) return;
	document.getElementById("reviewError").textContent = "";
	sentFrom(sendBusy(button, { type: "review", event, body: text ? text.value.trim() : "" }), text ? text.value : "");
}

// A long comment is folded to its first lines with Show more under it; the
// ones you opened stay open as the page is drawn again
const FOLDED_HEIGHT = 320;
const unfolded = new Set();
function fold() {
	for (const body of page.querySelectorAll(".collapsible")) {
		const toggle = body.nextElementSibling && body.nextElementSibling.matches(".show-more") ? body.nextElementSibling : null;
		if (body.scrollHeight <= FOLDED_HEIGHT + 80) {
			body.classList.remove("folded");
			if (toggle) toggle.remove();
			continue;
		}
		const open = unfolded.has(body.dataset.key);
		body.classList.toggle("folded", !open);
		const button = toggle || document.createElement("button");
		button.className = "show-more quiet";
		button.textContent = open ? "Show less" : "Show more";
		button.dataset.tip = open ? "Fold this comment back to its first lines" : "Show the whole comment";
		if (!toggle) body.after(button);
	}
}

// A comment's Edit opens its text in place, with Save and Cancel
function editComment(article, text, { focus = true } = {}) {
	const bubble = article.querySelector(".bubble");
	if (!bubble || bubble.querySelector(".comment-edit")) return;
	const edit = "edit:" + article.dataset.id;
	if (text === undefined || !bases.has(edit)) bases.set(edit, { body: article.querySelector(".source").value });
	const form = document.createElement("form");
	form.className = "comment-edit";
	const box = document.createElement("div");
	box.className = "box";
	box.innerHTML = BOX_PARTS.tabs + "<textarea></textarea>" + BOX_PARTS.preview;
	const area = box.querySelector("textarea");
	area.setAttribute("aria-label", "Comment");
	area.value = text !== undefined ? text : article.querySelector(".source").value;
	if (focus) requestAnimationFrame(() => fill(area, area.value));
	const actions = document.createElement("div");
	actions.className = "actions";
	actions.innerHTML = BOX_PARTS.attach + '<span class="grow"></span><button type="button" class="cancel-comment" title="Leave the comment as it was">Cancel</button><button type="submit" class="primary save-comment" title="Save (⌘Enter)">Save</button>';
	form.append(box, actions);
	article.querySelector(".body").after(form);
	article.classList.add("editing");
	// A hidden comment's text is folded away: shown, so the edit is in sight
	const hidden = article.querySelector("details.minimized");
	if (hidden) hidden.open = true;
	if (!focus) return;
	area.focus();
	area.setSelectionRange(area.value.length, area.value.length);
}

function closeComment(article) {
	const form = article.querySelector(".comment-edit");
	if (form) form.remove();
	bases.delete("edit:" + article.dataset.id);
	article.classList.remove("editing");
}

// Cancel or Escape puts away the edit, and what was typed in it
function cancelComment(article) {
	closeComment(article);
	dropDraft("edit:" + article.dataset.id);
}

// Escape in an edit that was changed asks first, through the extension;
// unchanged, it's put away at once
function cancelDescription() {
	const form = document.getElementById("editForm");
	form.reset();
	dropDraft("description");
	document.getElementById("editError").textContent = "";
	editing(false);
}
function escapeComment(article) {
	const area = article.querySelector(".comment-edit textarea");
	const base = bases.get("edit:" + article.dataset.id);
	if (!area || !base || area.value === base.body) return cancelComment(article);
	post({ type: "dropEdit", what: "comment", id: article.dataset.id });
}
function escapeDescription() {
	const base = bases.get("description") || drawnForm();
	const changed = document.getElementById("editTitle").value !== base.title || document.getElementById("editBody").value !== base.body;
	if (!changed) return cancelDescription();
	post({ type: "dropEdit", what: "description" });
}

function saveComment(article) {
	const save = article.querySelector(".save-comment");
	if (!save || save.disabled) return;
	const id = article.dataset.id;
	article.querySelector(".comment-error").textContent = "";
	const body = article.querySelector(".comment-edit textarea").value;
	const send = guardedSend({ type: "editComment", id, body, base: bases.get("edit:" + id) }, () => {
		const again = commentById(id);
		holdBox(again && again.querySelector(".save-comment"), "Saving…");
	});
	sentFrom(send, body);
}

// A reaction's box: the comment's, or the description's
const errorFor = (el) => {
	const holder = el.closest(".comment, .description");
	return holder && holder.querySelector(".comment-error");
};

// A comment's ... menu or reaction picker shown or put away, its button
// saying which to a screen reader; shown, the keyboard goes to its first item
function showPopup(button, open) {
	const popup = button.nextElementSibling;
	popup.hidden = !open;
	button.setAttribute("aria-expanded", String(open));
	if (open) {
		const first = popup.querySelector("button");
		if (first) first.focus();
	}
}

// Escape puts away an open menu or picker, the keyboard back on its button
page.addEventListener("keydown", (e) => {
	if (e.key !== "Escape") return;
	const wrap = e.target.closest && e.target.closest(".more-wrap, .react-wrap");
	const popup = wrap && wrap.querySelector(".menu:not([hidden]), .picker:not([hidden])");
	if (!popup) return;
	e.preventDefault();
	e.stopPropagation();
	const button = popup.previousElementSibling;
	showPopup(button, false);
	button.focus();
});

page.addEventListener("click", (e) => {
	// A comment's ... menu opens from its button; a click anywhere else, or a
	// pick from it, puts it away
	const more = e.target.closest(".more");
	for (const open of page.querySelectorAll(".comment .menu:not([hidden])")) if (!more || open !== more.nextElementSibling) showPopup(open.previousElementSibling, false);
	if (more) {
		showPopup(more, more.nextElementSibling.hidden);
		return;
	}
	const pick = e.target.closest(".react-add");
	// A click anywhere else puts away an open reaction picker
	for (const open of page.querySelectorAll(".picker:not([hidden])")) if (!pick || open !== pick.nextElementSibling) showPopup(open.previousElementSibling, false);
	if (pick) {
		showPopup(pick, pick.nextElementSibling.hidden);
		return;
	}
	const react = e.target.closest("[data-react]");
	if (react) {
		const box = react.closest("[data-subject]");
		if (!box || react.disabled) return;
		const subject = box.dataset.subject;
		const error = errorFor(box);
		if (error) error.textContent = "";
		return guardedSend({ type: "react", subject, content: react.dataset.react, add: !react.hasAttribute("data-mine") }, () => {
			const again = holder("[data-subject]", "subject", subject);
			for (const b of again ? again.querySelectorAll("button") : []) holdButton(b);
		});
	}
	const editButton = e.target.closest(".edit-comment");
	if (editButton) return editComment(editButton.closest(".comment"));
	const cancel = e.target.closest(".cancel-comment");
	if (cancel) return cancelComment(cancel.closest(".comment"));
	const copy = e.target.closest(".copy-link");
	if (copy) return vscode.postMessage({ type: "copyLink", url: copy.dataset.url });
	const openLink = e.target.closest(".open-link, .reference-issue");
	if (openLink) return vscode.postMessage({ type: "link", href: openLink.dataset.url });
	const copyMarkdown = e.target.closest(".copy-markdown");
	if (copyMarkdown) {
		const source = copyMarkdown.closest(".comment").querySelector(".source");
		return vscode.postMessage({ type: "copyMarkdown", text: source ? source.value : "" });
	}
	const hide = e.target.closest(".hide-comment, .unhide-comment");
	if (hide) {
		const article = hide.closest(".comment");
		const id = article.dataset.id;
		article.querySelector(".comment-error").textContent = "";
		return guardedSend({ type: hide.matches(".hide-comment") ? "minimize" : "unminimize", id }, () => {
			const again = commentById(id);
			for (const b of again ? again.querySelectorAll(".hide-comment, .unhide-comment") : []) holdButton(b);
		});
	}
	const dismiss = e.target.closest("[data-dismiss]");
	if (dismiss) {
		document.getElementById("sideError").textContent = "";
		return sendBusy(dismiss, { type: "dismissReview", review: dismiss.dataset.dismiss });
	}
	const remove = e.target.closest(".delete-comment");
	if (remove) {
		const article = remove.closest(".comment");
		const id = article.dataset.id;
		article.querySelector(".comment-error").textContent = "";
		return guardedSend({ type: "deleteComment", id }, () => {
			const again = commentById(id);
			holdButton(again && again.querySelector(".delete-comment"));
		});
	}
	const showMore = e.target.closest(".show-more");
	if (showMore) {
		const body = showMore.previousElementSibling;
		if (unfolded.has(body.dataset.key)) unfolded.delete(body.dataset.key);
		else unfolded.add(body.dataset.key);
		return fold();
	}
	if (e.target.closest(".edit-title")) return editing(true);
	if (e.target.closest(".cancel-edit")) return cancelDescription();
	const openRun = e.target.closest("[data-open-run]");
	if (openRun) return vscode.postMessage({ type: "openRun", runId: openRun.dataset.openRun, name: openRun.dataset.name });
	if (e.target.closest("[data-all-runs]")) return vscode.postMessage({ type: "allRuns" });
	const log = e.target.closest("[data-log]");
	if (log) return vscode.postMessage({ type: "log", runId: log.dataset.log, name: log.dataset.name });
	const again = e.target.closest("[data-rerequest]");
	if (again) {
		document.getElementById("sideError").textContent = "";
		return sendBusy(again, { type: "rerequest", login: again.dataset.rerequest });
	}
	const changes = e.target.closest(".view-changes");
	if (changes) return vscode.postMessage({ type: "viewChanges", since: changes.dataset.since });
	const reviewButton = e.target.closest("[data-review]");
	if (reviewButton) return reviewButton.dataset.review === "DISCARD" ? discardReview() : review(reviewButton.dataset.review);
	const rerun = e.target.closest("[data-rerun]");
	if (rerun) {
		document.getElementById("sideError").textContent = "";
		return sendBusy(rerun, { type: "rerun", runId: rerun.dataset.rerun, name: rerun.dataset.name });
	}
	const edit = e.target.closest("[data-edit]");
	if (edit) {
		document.getElementById(edit.dataset.edit === "base" ? "baseError" : "sideError").textContent = "";
		return sendBusy(edit, { type: { labels: "editLabels", assignees: "editAssignees", base: "editBase" }[edit.dataset.edit] || "editReviewers" });
	}
	const act = e.target.closest("[data-act]");
	if (act) {
		const method = document.getElementById("method");
		const deleteBranch = document.getElementById("deleteBranch");
		const error = document.getElementById("actError");
		if (error) error.textContent = "";
		return sendBusy(act, { type: act.dataset.act, method: method && method.value, deleteBranch: !!(deleteBranch && deleteBranch.checked) });
	}
	const link = e.target.closest("a[href]");
	if (link) {
		e.preventDefault();
		return vscode.postMessage({ type: "link", href: link.href });
	}
	const replyResolve = e.target.closest(".reply-resolve");
	if (replyResolve) return replyThread(replyResolve.closest(".reply-box"), true);
	const resolve = e.target.closest(".resolve-thread");
	if (resolve) {
		const thread = threadOf(resolve);
		const id = thread.dataset.thread;
		thread.querySelector(".thread-error").textContent = "";
		return guardedSend({ type: "resolveThread", thread: id, on: !!resolve.dataset.on }, () => {
			const again = threadById(id);
			for (const b of again ? again.querySelectorAll(".resolve-thread") : []) holdButton(b);
		});
	}
	// Quote reply: the comment quoted into its conversation's reply box, or
	// into the box at the foot of the conversation, naming who wrote it
	const quoteReply = e.target.closest(".quote-reply");
	if (quoteReply) {
		const source = quoteReply.closest(".comment").querySelector(".source").value;
		const thread = threadOf(quoteReply);
		const box = thread && thread.querySelector(".reply-box textarea");
		const text = box || document.getElementById("text");
		const quote = source
			.split("\n")
			.map((line) => "> " + line)
			.join("\n");
		const named = box ? "" : `@${quoteReply.dataset.author}\n`;
		fill(text, `${text.value ? text.value + "\n\n" : ""}${named}${quote}\n\n`);
		text.focus();
		text.setSelectionRange(text.value.length, text.value.length);
	}
});

page.addEventListener("submit", (e) => {
	e.preventDefault();
	if (e.target.id === "editForm") return saveEdit();
	if (e.target.matches(".comment-edit")) return saveComment(e.target.closest(".comment"));
	if (e.target.matches(".reply-box")) return replyThread(e.target);
	postComment();
});

// What's typed in a box is kept for the next window: the review's overall
// comment, and each other box's text by its name: "text", "description" (its
// title too), "reply:<conversation>" or "edit:<comment>". An edit that's the
// same as what it edits keeps nothing.
function draftOf(area) {
	if (area.id === "text") return { box: "text", text: area.value };
	if (area.id === "editTitle" || area.id === "editBody") {
		const [title, body] = [document.getElementById("editTitle"), document.getElementById("editBody")];
		const same = title.value === title.defaultValue && body.value === body.defaultValue;
		return { box: "description", text: same ? "" : body.value, ...(same ? {} : { title: title.value, base: bases.get("description") }) };
	}
	const article = area.closest(".comment-edit") && area.closest(".comment[data-id]");
	if (article) return { box: "edit:" + article.dataset.id, text: area.value === article.querySelector(".source").value ? "" : area.value, base: bases.get("edit:" + article.dataset.id) };
	const thread = area.closest(".reply-box") && threadOf(area);
	return thread ? { box: "reply:" + thread.dataset.thread, text: area.value } : undefined;
}
function dropDraft(box) {
	vscode.postMessage({ type: "boxDraft", box, text: "" });
}
// The kept drafts not put back yet. Each goes back once, when its box is first
// drawn, without taking the focus; one whose comment is gone never does
const draftsLeft = new Map(Object.entries(JSON.parse(document.body.dataset.drafts || "{}")));
function restoreDrafts() {
	for (const [box, draft] of draftsLeft) {
		const id = box.slice(box.indexOf(":") + 1);
		const put = (area) => {
			area.value = draft.text;
			const folded = area.closest("details");
			if (folded) folded.open = true;
			area.dispatchEvent(new Event("input", { bubbles: true }));
		};
		if (box === "description") {
			const form = document.getElementById("editForm");
			if (!form) continue;
			bases.set("description", draft.base || drawnForm());
			form.hidden = false;
			const heading = page.querySelector("h1");
			if (heading) heading.hidden = true;
			document.getElementById("editTitle").value = draft.title;
			put(document.getElementById("editBody"));
		} else if (box.startsWith("edit:")) {
			const article = commentById(id);
			if (!article || !article.querySelector(".edit-comment")) continue;
			if (draft.base) bases.set(box, draft.base);
			editComment(article, draft.text, { focus: false });
			put(article.querySelector(".comment-edit textarea"));
		} else {
			const thread = box.startsWith("reply:") && threadById(id);
			const area = box === "text" ? document.getElementById("text") : thread && thread.querySelector(".reply-box textarea");
			if (!area) continue;
			put(area);
		}
		draftsLeft.delete(box);
	}
}
// Ticking bypass rules turns the greyed Merge into Bypass rules and merge,
// as on GitHub; unticking puts it back
function bypassing() {
	const box = document.getElementById("bypass");
	const merge = page.querySelector('[data-act="merge"][data-blocked], [data-act="mergeAdmin"]');
	if (!box || !merge) return;
	merge.disabled = !box.checked;
	merge.dataset.act = box.checked ? "mergeAdmin" : "merge";
	merge.textContent = box.checked ? "Bypass rules and merge" : "Merge pull request";
	merge.classList.toggle("danger", box.checked);
}
page.addEventListener("change", (e) => {
	if (e.target.id === "bypass") bypassing();
});
page.addEventListener("input", (e) => {
	if (e.target.id === "reviewText") vscode.postMessage({ type: "reviewDraft", text: e.target.value });
	const draft = draftOf(e.target);
	if (draft) vscode.postMessage({ type: "boxDraft", ...draft });
	// A reply box with text offers Reply and Resolve in place of Resolve
	// Conversation
	const reply = e.target.closest(".reply-box");
	if (reply) reply.classList.toggle("has-text", !!e.target.value.trim());
});

page.addEventListener("keydown", (e) => {
	if (e.target.id === "text" && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
		e.preventDefault();
		postComment();
	}
	if (e.target.closest(".reply-box") && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
		e.preventDefault();
		replyThread(e.target.closest(".reply-box"));
	}
	if (e.target.id === "reviewText" && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
		e.preventDefault();
		review("COMMENT");
	}
	if ((e.target.id === "editTitle" || e.target.id === "editBody") && e.key === "Enter" && (e.metaKey || e.ctrlKey || e.target.id === "editTitle")) {
		e.preventDefault();
		saveEdit();
	}
	if (e.target.closest(".comment-edit") && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
		e.preventDefault();
		saveComment(e.target.closest(".comment"));
	}
	if (e.target.closest(".comment-edit") && e.key === "Escape") {
		e.preventDefault();
		escapeComment(e.target.closest(".comment"));
	}
	if ((e.target.id === "editTitle" || e.target.id === "editBody") && e.key === "Escape") {
		e.preventDefault();
		escapeDescription();
	}
});

// The box being typed in, and where its cursor is, so typing carries on in
// it once the page is drawn again
function typingAt() {
	const el = document.activeElement;
	if (!el || !page.contains(el) || !el.matches("textarea, input[type=text], input:not([type])")) return undefined;
	const comment = el.closest(".comment[data-id]");
	const thread = el.closest(".thread[data-thread]");
	const where = el.id ? { id: el.id } : comment && el.closest(".comment-edit") ? { comment: comment.dataset.id } : thread && el.closest(".reply-box") ? { thread: thread.dataset.thread } : undefined;
	return where && { ...where, start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection, top: el.scrollTop };
}
function typeOn(at) {
	if (!at) return;
	const holder = (selector, key, value) => [...page.querySelectorAll(selector)].find((x) => x.dataset[key] === value);
	const el = at.id ? document.getElementById(at.id) : at.comment ? (holder(".comment[data-id]", "id", at.comment) || page).querySelector(".comment-edit textarea") : (holder(".thread[data-thread]", "thread", at.thread) || page).querySelector(".reply-box textarea");
	if (!el || el.disabled || !page.contains(el)) return;
	el.focus({ preventScroll: true });
	try {
		el.setSelectionRange(at.start, at.end, at.direction || "none");
	} catch {}
	el.scrollTop = at.top;
}

// Finish Your Review from the pending review's warning: the review box at the
// top of the tab with the cursor in its overall comment, once the page has one
let wantReviewBox = document.body.hasAttribute("data-review-box");
function showReviewBox() {
	const text = document.getElementById("reviewText");
	if (!text || !page.contains(text)) return false;
	(text.closest("section.review") || text).scrollIntoView({ block: "start" });
	text.focus({ preventScroll: true });
	return true;
}
if (wantReviewBox && showReviewBox()) wantReviewBox = false;

// A refresh GitHub didn't answer says so above the page, with Retry, until
// one does
const stale = document.getElementById("stale");
if (stale) stale.querySelector(".stale-retry").addEventListener("click", () => vscode.postMessage({ type: "retry" }));
function showStale(error) {
	if (!stale) return;
	stale.hidden = !error;
	stale.querySelector(".stale-text").textContent = error ? `Couldn't refresh: ${error}. This may be out of date.` : "";
}

// What the keyboard is on, known again once the page is drawn again: the
// control's kind, names and text, within the comment, thread or section
// it's in, and its place among those that match
const CONTROLS = "button, a[href], summary, input, select, [tabindex]";
function controlKey(el) {
	const home = el.parentElement && el.parentElement.closest("[data-id], [data-thread], [data-key], [id]");
	const where = home ? [home.id, home.dataset.id, home.dataset.thread, home.dataset.key].join("|") : "";
	const data = Object.entries(el.dataset).map(([k, v]) => `${k}=${v}`).join("&");
	return [where, el.tagName, el.id, el.className, data, el.getAttribute("href") || "", el.getAttribute("aria-label") || "", el.textContent.trim()].join("\u00a7");
}
function controlOf(el) {
	if (!el || !page.contains(el) || !el.matches(CONTROLS) || el.matches("textarea")) return undefined;
	const key = controlKey(el);
	const same = [...page.querySelectorAll(CONTROLS)].filter((c) => controlKey(c) === key);
	return { key, at: same.indexOf(el) };
}
function controlAgain(place) {
	if (!place) return undefined;
	return [...page.querySelectorAll(CONTROLS)].filter((c) => controlKey(c) === place.key)[place.at];
}

window.addEventListener("message", (e) => {
	if (e.data.type === "reviewBox") wantReviewBox = !showReviewBox();
	if (e.data.type === "stale") showStale(e.data.error);
	if (e.data.type === "render") {
		// What's typed in the boxes, and the merge method picked, stay as the
		// page is drawn again
		const kept = ["text", "reviewText", "method"].map((id) => [id, document.getElementById(id)]).map(([id, el]) => [id, el && el.value]);
		const deleteBranch = document.getElementById("deleteBranch");
		const ticked = deleteBranch ? deleteBranch.checked : true;
		const bypassed = !!(document.getElementById("bypass") || {}).checked;
		const scroll = window.scrollY;
		const opened = [...page.querySelectorAll("details[open][data-key]")].map((d) => d.dataset.key);
		const form = document.getElementById("editForm");
		const edits = form && !form.hidden ? { title: document.getElementById("editTitle").value, body: document.getElementById("editBody").value } : undefined;
		// Comments being edited, with what's typed in them, and replies typed
		const comments = [...page.querySelectorAll(".comment.editing")].map((a) => [a.dataset.id, a.querySelector(".comment-edit textarea").value]);
		const replies = [...page.querySelectorAll(".thread[data-thread]")].map((t) => [t.dataset.thread, (t.querySelector(".reply-box textarea") || {}).value]).filter(([, value]) => value);
		const typing = typingAt();
		const focused = document.activeElement;
		const control = controlOf(focused);
		page.innerHTML = e.data.html;
		if (edits) editing(true, edits);
		for (const [id, text] of comments) {
			const again = [...page.querySelectorAll(".comment")].find((a) => a.dataset.id === id);
			if (!again || !again.querySelector(".edit-comment")) continue;
			editComment(again, text, { focus: false });
			fill(again.querySelector(".comment-edit textarea"), text);
		}
		for (const [id, value] of replies) {
			const again = [...page.querySelectorAll(".thread[data-thread]")].find((t) => t.dataset.thread === id);
			const area = again && again.querySelector(".reply-box textarea");
			if (area) fill(area, value);
		}
		for (const d of page.querySelectorAll("details[data-key]")) if (opened.includes(d.dataset.key)) d.open = true;
		// The review's draft comes drawn in from the extension, which has the
		// shared one
		for (const [id, value] of kept) {
			const again = document.getElementById(id);
			if (again && value && id !== "reviewText") fill(again, value);
		}
		const tick = document.getElementById("deleteBranch");
		if (tick) tick.checked = ticked;
		const bypass = document.getElementById("bypass");
		if (bypass) bypass.checked = bypassed;
		bypassing();
		restoreDrafts();
		holdSends();
		fold();
		window.scrollTo(0, scroll);
		typeOn(typing);
		// Filling a box focuses it: the find box keeps the focus, or nothing has it
		if (!typing && page.contains(document.activeElement)) document.activeElement.blur();
		if (!typing && focused && focused !== document.body && focused.isConnected) focused.focus({ preventScroll: true });
		// A button or link the keyboard was on is drawn anew: the same one again
		else if (!typing && control) {
			const again = controlAgain(control);
			if (again) again.focus({ preventScroll: true });
		}
		if (wantReviewBox && showReviewBox()) wantReviewBox = false;
		// The find box (shared/find-box.js, run after this) finds again
		findRedraw();
	}
	// The answer to Escape's question: discard the changed edit, or keep it
	if (e.data.type === "dropEdit") {
		if (!e.data.drop) return;
		if (e.data.what === "description") return cancelDescription();
		const article = commentById(e.data.id);
		if (article) cancelComment(article);
		return;
	}
	// What a window that has gone was sending, refused: back in its box
	if (e.data.type === "drafts") {
		for (const [box, draft] of Object.entries(e.data.drafts)) if (draft) draftsLeft.set(box, draft);
		restoreDrafts();
	}
	if (e.data.type === "acted") {
		sendAnswered(e.data.send);
		const where = e.data.side || e.data.box === "base" ? document.getElementById(e.data.side ? "sideError" : "baseError") : (e.data.box === "review" && document.getElementById("reviewError")) || document.getElementById("actError") || document.getElementById("reviewError");
		if (where) where.textContent = e.data.error || "";
		const text = document.getElementById("reviewText");
		if (e.data.error === undefined && text && e.data.box === "review" && !e.data.keep) emptySent(e.data.send, text);
		sentTexts.delete(e.data.send);
		// The list of branches took the focus from its button
		const base = e.data.box === "base" && page.querySelector('[data-edit="base"]');
		if (base && !base.disabled && !page.contains(document.activeElement)) base.focus({ preventScroll: true });
	}
	// A comment's edit, delete or reaction answered: what went wrong shows
	// in its box, and a saved edit closes
	if (e.data.type === "commentActed") {
		sendAnswered(e.data.send);
		const box = [...page.querySelectorAll("[data-subject]")].find((b) => b.dataset.subject === e.data.subject);
		const holder = e.data.id ? [...page.querySelectorAll(".comment")].find((a) => a.dataset.id === e.data.id) : box && box.closest(".comment, .description");
		if (!holder) return;
		const error = holder.querySelector(".comment-error");
		if (error) error.textContent = e.data.error || "";
		const sent = sentTexts.get(e.data.send);
		sentTexts.delete(e.data.send);
		if (e.data.kind === "editComment" && !e.data.error && holder.matches(".comment")) {
			// More typed since it was sent stays to be saved next
			const area = holder.querySelector(".comment-edit textarea");
			if (!area || sent === undefined || area.value === sent) closeComment(holder);
			else {
				bases.set("edit:" + e.data.id, { body: sent });
				fill(area, area.value);
			}
		}
	}
	// A conversation's reply or resolve answered: what went wrong shows
	// under its box, and a reply sent empties it
	if (e.data.type === "threadActed") {
		sendAnswered(e.data.send);
		const thread = [...page.querySelectorAll(".thread[data-thread]")].find((t) => t.dataset.thread === e.data.thread);
		if (!thread) return;
		thread.querySelector(".thread-error").textContent = e.data.error || "";
		const area = thread.querySelector(".reply-box textarea");
		if ((!e.data.error || e.data.replied) && e.data.kind === "replyThread" && area) emptySent(e.data.send, area);
		sentTexts.delete(e.data.send);
	}
	if (e.data.type === "edited") {
		sendAnswered(e.data.send);
		const error = document.getElementById("editError");
		if (error) error.textContent = e.data.error || "";
		const sent = sentTexts.get(e.data.send);
		sentTexts.delete(e.data.send);
		if (e.data.error) return;
		const [title, text] = [document.getElementById("editTitle"), document.getElementById("editBody")];
		if (!sent || !title || (title.value === sent.title && text.value === sent.body)) return editing(false);
		bases.set("description", sent);
		fill(text, text.value);
	}
	if (e.data.type === "posted") {
		sendAnswered(e.data.send);
		document.getElementById("error").textContent = e.data.error || "";
		if (!e.data.error) emptySent(e.data.send, document.getElementById("text"));
		sentTexts.delete(e.data.send);
	}
});

// What an earlier window left typed, then the first drawing, and again as
// each image loads and makes a comment taller
restoreDrafts();
fold();
page.addEventListener("load", fold, true);
