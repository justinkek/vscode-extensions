// Comment boxes: lists, uploads, keys and colouring: part of the page's script (see page.js), run in the page in
// order after the parts before it; @ suggestions come from the shared comment
// box (see shared/comment-box.js)
module.exports = String.raw`document.addEventListener("input", (e) => {
	if (!e.target.matches("textarea")) return;
	// A reply box with text offers Reply and Resolve in place of Resolve Conversation
	const reply = e.target.closest(".reply-box");
	if (reply) reply.classList.toggle("has-text", !!e.target.value.trim());
});
const commentBox = (el) => el.matches && el.matches(".thread textarea, .new-comment textarea");
// Write and Preview, Attach File…, Suggest Change and uploads come from the
// shared comment box (see shared/comment-box.js), which asks the page these
function boxError(area, text) {
	showError(area.closest(GROUP) || area.parentElement, text);
}
function boxSuggestLines(button) {
	const [start, end] = boxLines(button);
	if (!start) return undefined;
	return ((typeof sourceLines !== "undefined" && sourceLines.right) || []).slice(start - 1, end);
}
// Cmd+Enter in a comment box presses its main button: Add Comment (or Add
// Review Comment) for a new comment, Reply, or Save for an edit. A
// disabled button, as while a send is running, is left alone
document.addEventListener(
	"keydown",
	(e) => {
		if (e.key !== "Enter" || !e.metaKey || !commentBox(e.target)) return;
		e.preventDefault();
		e.stopPropagation();
		const box = e.target.closest(".new-comment, .reply-box, .comment");
		const fresh = document.body.classList.contains("reviewing") ? ".new-comment .post[data-review]" : ".new-comment .post:not([data-review])";
		const main = box && box.querySelector(fresh + ", .reply-box .reply, .comment .save");
		if (main && !main.disabled) main.click();
	},
	true,
);


`;
