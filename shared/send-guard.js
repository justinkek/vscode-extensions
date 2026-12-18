// What every page does with a send that changes something on GitHub or in
// the extension's state: guardedSend(message, hold) sends it once with an id
// of its own, and hold() turns its buttons off, greyed and never hidden.
// holdButton(button, label) is the usual hold: the button off, saying what
// it's doing. holdSends() turns every waiting send's buttons off again, run
// by the page after it's drawn again. sendAnswered(id) takes that one send
// off the waiting list when the extension's answer names it, gives every
// held button back and holds the ones still waiting again, so one send's
// answer never gives back another's buttons. The extension's answer names
// the send it answers as `send`.

// The page messages that change something on GitHub, in your files or in the
// extension's state, which a page sends only through guardedSend
const CHANGES = [
	"comment",
	"replyThread",
	"resolveThread",
	"editPullRequest",
	"editComment",
	"deleteComment",
	"react",
	"minimize",
	"unminimize",
	"review",
	"discardReview",
	"merge",
	"mergeAdmin",
	"deleteBranch",
	"rerun",
	"rerunFailed",
	"cancel",
	"editReviewers",
	"editLabels",
	"editBase",
	"editAssignees",
	"rerequest",
	"enableAutoMerge",
	"disableAutoMerge",
	"updateBranch",
	"convertToDraft",
	"reopen",
	"dismissReview",
	"resolveConflicts",
	"createPullRequest",
	"reply",
	"resolve",
	"edit",
	"delete",
	"applySuggestion",
	"finishReview",
	"discard",
	"replaceOne",
	"replaceAll",
];

const SEND_GUARD_SCRIPT = String.raw`const sendsWaiting = new Map();
let sendsMade = 0;
const heldLabels = new WeakMap();
function holdButton(button, label) {
	if (!button || button.disabled) return;
	button.disabled = true;
	button.dataset.held = "";
	if (label === undefined) return;
	heldLabels.set(button, button.innerHTML);
	button.textContent = label;
	button.setAttribute("aria-busy", "true");
}
function giveBack(button) {
	button.disabled = false;
	button.removeAttribute("data-held");
	if (!heldLabels.has(button)) return;
	button.innerHTML = heldLabels.get(button);
	heldLabels.delete(button);
	button.removeAttribute("aria-busy");
}
function holdSends() {
	for (const hold of sendsWaiting.values()) hold();
	if (typeof holdUploads === "function") holdUploads();
}
function guardedSend(message, hold) {
	const send = "send" + ++sendsMade;
	sendsWaiting.set(send, hold);
	hold();
	vscode.postMessage({ ...message, send });
	return send;
}
function sendAnswered(send) {
	if (!sendsWaiting.delete(send)) return false;
	for (const button of document.querySelectorAll("button[data-held]")) giveBack(button);
	holdSends();
	return true;
}
`;

// The extension's answer to a page message, naming the send it answers
const answerTo = (msg, answer) => (msg && msg.send ? { ...answer, send: msg.send } : answer);

module.exports = { CHANGES, SEND_GUARD_SCRIPT, answerTo };
