// A thread's HTML as the page shows it, and how long ago a comment was
const { summaryOf, plainText } = require("./comments");
const { escapeHtml } = require("../suggestion");

// How long ago a time was, and its date and time for the hover, as every
// extension words them
const { ago: age, at: dateTime } = require("../ago");
const { reactionName, reactedText } = require("../reactions");
const { newIssueUrl } = require("../comment-links");

// GitHub's reactions, in the order its picker shows them
const REACTIONS = {
	THUMBS_UP: "👍",
	THUMBS_DOWN: "👎",
	LAUGH: "😄",
	HOORAY: "🎉",
	CONFUSED: "😕",
	HEART: "❤️",
	ROCKET: "🚀",
	EYES: "👀",
};

// One thread's HTML, laid out as VS Code's comment widget: a header naming
// who's in it, as VS Code's names them on a code file, with its title bar
// icons (see threadTools) and Collapse; each comment's author, date and
// rendered body, with a "..." menu beside its name of Copy link, Quote
// reply, Edit, Hide and Delete, as GitHub's, and its reactions with a button to add one; a
// one-line reply box beside your avatar, which grows to show the buttons a
// code file's reply box has.
// "Outdated" marks a thread whose lines have since changed and "Pending" the
// comments in your unsent review. A resolved thread folds to one line, with
// Unresolve. glyphs draws a button's VS Code icon, or its text without the
// icon font.
// The people in a thread, each once, in the order they first wrote, as VS
// Code's comment boxes name them: "sam", "sam and me", "sam, me and kim"
function participants(comments) {
	const names = [...new Set(comments.map((c) => c.author).filter(Boolean))];
	return names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

const TEXT_GLYPHS = { icon: (name, text) => text };
// Buttons and tabs a comment box has (see ../comment-box.js)
const { ATTACH_BUTTON, SUGGEST_BUTTON, WRITE_TABS, PREVIEW } = require("../comment-box");
// A thread's title bar icons, in VS Code's order: Finish Review, Go to Review
// and Discard Review while your review is pending, then Resolve or Unresolve,
// Refresh and Collapse All
function threadTools(icon, resolved) {
	const tool = (cls, name, title, text) => `<button class="icon ${cls}" title="${title}" aria-label="${title}">${icon(name, text)}</button>`;
	return (
		tool("submit-review", "pass", "Finish Review…", "✓") +
		tool("go-review", "go-to-file", "Go to Review", "→") +
		tool("discard-review", "discard", "Discard Review…", "⟲") +
		(resolved ? tool("unresolve", "issue-reopened", "Unresolve", "↺") : tool("resolve", "check", "Resolve Conversation", "✓")) +
		tool("refresh", "refresh", "Refresh", "↻") +
		tool("collapse-all", "collapse-all", "Collapse All Comments", "⊟")
	);
}

function threadHtml(thread, bodies, now = Date.now(), viewer = {}, glyphs = TEXT_GLYPHS) {
	const icon = (name, text) => glyphs.icon(name, text);
	const comments = thread.comments
		.map((c, i) => {
			// Every action in the ... menu, in GitHub's order: Copy link, Copy
			// Markdown, Quote reply, Reference in new issue, then Open on GitHub,
			// which GitHub's own page has no need of; below a line, Edit, Hide or
			// Unhide, and Delete
			const issue = c.url && newIssueUrl(c);
			const own =
				(c.canEdit ? '<button class="edit">Edit</button>' : "") +
				(c.canMinimize ? (c.minimized ? '<button class="unhide">Unhide</button>' : '<button class="hide">Hide</button>') : "") +
				(c.canDelete ? '<button class="delete">Delete</button>' : "");
			const menu =
				(c.url ? `<button class="copy-link" data-url="${escapeHtml(c.url)}" title="Copy a link to this comment on GitHub">Copy link</button>` : "") +
				'<button class="copy-markdown" title="Copy this comment\'s Markdown">Copy Markdown</button>' +
				'<button class="quote-reply" title="Reply, quoting this comment">Quote reply</button>' +
				(issue ? `<button class="reference-issue" data-url="${escapeHtml(issue)}" title="Open a new issue on GitHub quoting this comment">Reference in new issue</button>` : "") +
				(c.url ? `<button class="open-link" data-url="${escapeHtml(c.url)}" title="Open this comment on GitHub">Open on GitHub</button>` : "") +
				(own ? `<hr class="menu-line">${own}` : "");
			const actions = `<span class="actions"><button class="icon more" title="More actions" aria-label="More actions">${icon("ellipsis", "⋯")}</button><span class="menu" hidden>${menu}</span></span>`;
			// A comment in your pending review takes no reactions, as in a
			// code file's comment box
			const reactions = c.pending
				? ""
				: (c.reactions || [])
					.map(
						(r) =>
							`<button class="reaction${r.mine ? " mine" : ""}" data-content="${escapeHtml(r.content)}" title="${escapeHtml(reactedText(r))}">${REACTIONS[r.content] || ""} ${r.count}</button>`,
					)
					.join("") +
				`<button class="icon react" title="Add reaction" aria-label="Add reaction">${icon("reactions", "☺")}</button><span class="picker" hidden>` +
				Object.entries(REACTIONS)
					.map(([content, emoji]) => `<button data-content="${content}" title="React with ${reactionName(content)}" aria-label="${reactionName(content)}">${emoji}</button>`)
					.join("") +
				"</span>";
			return (
				`<div class="comment" tabindex="0" data-id="${escapeHtml(c.id || "")}" data-raw="${escapeHtml(c.body || "").replace(/"/g, "&quot;")}">` +
				(c.avatar ? `<img class="avatar" src="${escapeHtml(c.avatar)}" alt="">` : '<span class="avatar"></span>') +
				`<div>${actions}<span class="who">${escapeHtml(c.author || "")}</span>` +
				`<span class="when" data-at="${escapeHtml(c.at || "")}" title="${escapeHtml(dateTime(c.at))}">${escapeHtml(age(c.at, now))}</span>` +
					(c.edited ? `<span class="edited"${c.editedAt ? ` title="Edited ${escapeHtml(dateTime(c.editedAt))}"` : ""}>edited</span>` : "") +
				(i === 0 && thread.outdated ? '<span class="outdated">Outdated</span>' : "") +
				(c.pending ? '<span class="pending">Pending</span>' : "") +
				// A hidden comment shows only why, until opened, its reactions
				// folded away with its text, as a code file's box has none
				(c.minimized
					? `<details class="minimized"><summary>This comment was marked as ${escapeHtml(c.minimized)}. <span class="link">Show comment</span></summary><div class="body">${bodies[i]}</div><div class="reactions">${reactions}</div></details>`
					: `<div class="body">${bodies[i]}</div><div class="reactions">${reactions}</div>`) +
				"</div></div>"
			);
		})
		.join("");
	const first = thread.comments[0] || {};
	const head =
		// A comment from someone else since you last looked at the thread marks
		// it New, beside the names
		`<div class="thread-head"><span class="participants">${escapeHtml(participants(thread.comments))}${thread.fresh ? '<span class="fresh">New</span>' : ""}</span>` +
		`<span class="tools">${threadTools(icon, thread.resolved)}<button class="icon collapse" title="Collapse" aria-label="Collapse">${icon("chevron-up", "⌃")}</button></span></div>`;
	const folded = `<div class="resolved-line"><span class="resolved-text">Resolved: ${escapeHtml(first.author || "")} - ${escapeHtml(plainText(summaryOf(first.body)).slice(0, 80))}</span><button class="quiet unresolve">Unresolve</button></div>`;
	const avatar = viewer.avatarUrl ? `<img class="avatar" src="${escapeHtml(viewer.avatarUrl)}" alt="">` : '<span class="avatar"></span>';
	// A thread on the new side's lines as they are now can suggest a change to them
	const suggests = thread.side === "right" && !thread.outdated && thread.start;
	const replyBox =
		`<div class="reply-box">${avatar}<div>${WRITE_TABS}<textarea placeholder="Reply..."></textarea>${PREVIEW}<div class="reply-buttons">` +
		ATTACH_BUTTON +
		// On an open thread: Resolve Conversation while the box is empty, and
		// Reply and Resolve once it has text
		(thread.resolved ? "" : '<button class="quiet resolve">Resolve Conversation</button><button class="quiet reply-resolve">Reply and Resolve</button>') +
		(suggests ? SUGGEST_BUTTON : "") +
		// With no review pending, a reply can start one, as a new comment can;
		// while one is pending, the reply is added to it
		'<button class="quiet start-review" title="Start a review with this reply">Start Review</button>' +
		'<button class="reply"><span class="not-reviewing">Reply</span><span class="in-review">Add Review Comment</span></button></div></div></div>';
	const lines = suggests ? ` data-start="${Number(thread.start)}" data-end="${Number(thread.end || thread.start)}"` : "";
	const pending = (thread.comments || []).some((c) => c.pending);
	return `<div class="thread${thread.resolved ? " resolved" : ""}${pending ? " has-pending" : ""}" data-id="${escapeHtml(thread.id)}"${lines}>${folded}${head}${comments}${replyBox}</div>`;
}

module.exports = { ATTACH_BUTTON, SUGGEST_BUTTON, WRITE_TABS, PREVIEW, threadTools, escapeHtml, threadHtml, age, participants, REACTIONS };
