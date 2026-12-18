// The REST answer for the repository's newest comments, made from the
// GraphQL list nodes a test gives: each node's comments are conversation
// comments, its threads' comments review comments. Undefined for any other
// call.
function restComments(args, nodes) {
	const path = args.find((a, i) => i > 0 && /^repos\/[^/]+\/[^/]+\/(issues|pulls)\/comments\?/.test(a));
	if (!path) return undefined;
	const review = /\/pulls\/comments\?/.test(path);
	const out = [];
	for (const node of nodes || []) {
		if (!node) continue;
		const written = review
			? ((node.reviewThreads && node.reviewThreads.nodes) || []).flatMap((t) => (t.comments && t.comments.nodes) || [])
			: (node.comments && node.comments.nodes) || [];
		for (const c of written)
			out.push({
				user: { login: c.author && c.author.login },
				created_at: c.createdAt,
				[review ? "pull_request_url" : "issue_url"]: `https://api.github.com/repos/o/r/${review ? "pulls" : "issues"}/${node.number}`,
			});
	}
	return JSON.stringify(out.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)));
}

module.exports = { restComments };
