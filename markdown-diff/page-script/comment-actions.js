// Comment actions sent to the extension and their errors: part of the page's script (see page.js), run in the page in
// order after the parts before it
module.exports = String.raw`// Comments: + opens a box under the block, where "Start Review" (or "Add
// Review Comment") puts it in your pending review and "Add Comment" posts it
// at once. On a thread:
// Reply, Resolve or Unresolve, and Edit or Delete on your own comments.
const post = (msg) => vscode.postMessage(msg);
// An action sent to the extension: its button and the others beside it are
// turned off, the button shows a spinning ring and what it's doing, and the
// text box being sent can't change. The extension's "done" answer puts them
// back after a refusal, with GitHub's message under the buttons; after
// success they stay until the threads are drawn again
const GROUP = ".new-comment, .reply-box > div, .comment .body, .thread-foot, .thread-head, .reactions, .comment";
const inFlight = new Map();
let doneAwaitingRedraw = [];
// Named for this drawing of the page, as an answer to the one before it may
// still come
const drawnAt = Date.now().toString(36);
let requests = 0;
function send(button, msg, busy, area) {
	if (button.disabled) return;
	const group = button.closest(GROUP) || button.parentElement;
	group.querySelectorAll(":scope .send-error").forEach((el) => el.remove());
	const others = [...group.querySelectorAll("button")].map((b) => [b, b.disabled, b.hasAttribute("data-uploading")]);
	others.forEach(([b]) => (b.disabled = true));
	const request = "q" + drawnAt + "." + ++requests;
	inFlight.set(request, { button, label: button.innerHTML, group, others, area });
	button.classList.add("busy");
	if (busy !== undefined) button.textContent = busy;
	if (area) area.readOnly = true;
	post({ ...msg, request });
	saveDrafts();
}
function putBack({ button, label, others, area }) {
	button.classList.remove("busy");
	button.innerHTML = label;
	// A button off for an upload when this was sent comes back once that
	// upload has its answer
	others.forEach(([b, was, upload]) => (b.disabled = was && !(upload && !b.hasAttribute("data-uploading"))));
	if (area) area.readOnly = false;
	if (typeof holdUploads === "function") holdUploads();
}
// Whether a button is off for a send still waiting, so an upload's answer
// leaves it off
const buttonSending = (button) => [...inFlight.values(), ...doneAwaitingRedraw].some((sent) => sent.others.some(([b]) => b === button));
// Whether something in an element is still being sent
const sendingIn = (el) => [...inFlight.values()].some((sent) => el.contains(sent.button));
function showError(group, text) {
	const line = document.createElement("div");
	line.className = "send-error";
	line.setAttribute("role", "alert");
	line.textContent = text;
	group.append(line);
	drawRuler();
}
addEventListener("message", ({ data }) => {
	if (data.type !== "done" || !inFlight.has(data.request)) return;
	const sent = inFlight.get(data.request);
	inFlight.delete(data.request);
	takenBack.add(data.request);
	if (data.error) post({ type: "taken", id: data.request });
	if (data.error || data.restore) putBack(sent);
	else doneAwaitingRedraw.push(sent);
	if (!data.error) return;
	// Still yours to send again: a new comment box isn't dropped as sent
	const box = sent.button.closest(".new-comment");
	if (box) delete box.dataset.sent;
	showError(sent.group, data.error);
});
// Refused after the page it was sent from went: its box opens again with what
// you wrote and GitHub's message. With its block or thread gone, or hidden by
// Filter Comments, the Comment on file box has them, after what's written
// there; a page without that box says so, for VS Code to offer the text
const takenBack = new Set();
addEventListener("message", ({ data }) => {
	if (data.type !== "refused" || takenBack.has(data.id) || !draftsRestored) return;
	takenBack.add(data.id);
	const box = refusedPlace(data.sent) || refusedOnFile(data.sent.body);
	if (!box) return post({ type: "unplaced", id: data.id });
	showError(box, data.error);
	saveDrafts();
	post({ type: "taken", id: data.id });
});
function refusedPlace(sent) {
	if (sent.type === "comment") {
		if (sent.file) return refusedOnFile(sent.body);
		const part = [...shown().querySelectorAll('[data-row="' + sent.row + '"]')].find((el) => el.dataset.commentSide === sent.side);
		if (!part) return undefined;
		const box = newCommentBox(sent.line, sent.side === "right");
		box.querySelector("textarea").value = sent.body;
		putBackDrafts({ boxes: [{ box, part }], replies: [], edits: [] });
		return box;
	}
	const reply = sent.type === "reply";
	const selector = reply ? '.thread[data-id="' + sent.thread + '"]' : '.comment[data-id="' + sent.comment + '"]';
	const el = shown().querySelector(selector) || document.querySelector("#file-comments " + selector);
	const thread = el && el.closest(".thread");
	if (!thread || getComputedStyle(thread).display === "none") return undefined;
	if (thread.classList.contains("resolved")) thread.classList.add("open");
	const area = () => el.querySelector(reply ? ".reply-box textarea" : ".body textarea");
	const open = area();
	// After what's been written there since
	if (open && open.value.trim() && open.value !== sent.body) addText(open, sent.body);
	const draft = { id: reply ? sent.thread : sent.comment, copy: el.closest("#sides, #inline, #file-comments").id, value: sent.body };
	if (!open || !open.value) putBackDrafts({ boxes: [], replies: reply ? [draft] : [], edits: reply ? [] : [draft] });
	return area() && area().closest(reply ? ".reply-box" : ".body");
}
function addText(area, text) {
	area.value = area.value.trim() ? area.value + "\n\n" + text : text;
	area.dispatchEvent(new Event("input", { bubbles: true }));
}
function refusedOnFile(body) {
	if (!document.body.classList.contains("can-add")) return undefined;
	const threads = document.querySelector("#file-comments > .threads");
	let box = [...threads.querySelectorAll(".new-comment")].find((el) => !el.querySelector("textarea").readOnly);
	if (!box) {
		box = newCommentBox(undefined, false);
		box.dataset.file = "1";
		threads.append(box);
	}
	box.classList.remove("collapsed");
	const area = box.querySelector("textarea");
	addText(area, body);
	box.scrollIntoView({ block: "nearest" });
	drawSticky();
	return box;
}
// Done on GitHub, but the threads couldn't be loaded again to draw it: the
// buttons come back, what was sent is cleared so it isn't sent twice, and
// the message says to refresh
addEventListener("message", ({ data }) => {
	if (data.type !== "reloadFailed") return;
	for (const sent of doneAwaitingRedraw) {
		putBack(sent);
		if (sent.area) sent.area.value = "";
		showError(sent.group, data.error);
	}
	doneAwaitingRedraw = [];
});
`;
