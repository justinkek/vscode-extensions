// What happened on a pull request since you last opened it here, for its
// row's dot and note: comments and reviews someone else wrote after then,
// and whether its branch was pushed to, from the head commit it was at when
// you last opened it (or first saw it)
const { newCount } = require("../shared/seen");

function newsOf(pr, { after, head, login }) {
	const comments = newCount(pr.comments || [], after, login);
	const reviews = after ? (pr.reviews || []).filter((r) => r.author && r.author !== login && r.at && Date.parse(r.at) > Date.parse(after)).length : 0;
	const pushed = !!(head && pr.head && head !== pr.head);
	return { comments, reviews, pushed };
}

// The note, e.g. "2 new comments · pushed since you looked"; "" with nothing new
function newsText({ comments, reviews, pushed }) {
	const plural = (n, word) => `${n} new ${word}${n === 1 ? "" : "s"}`;
	return [comments && plural(comments, "comment"), reviews && plural(reviews, "review"), pushed && "pushed since you looked"].filter(Boolean).join(" · ");
}

module.exports = { newsOf, newsText };
