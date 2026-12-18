// The pull request comments' decisions that don't need VS Code or GitHub, so
// the tests can check them with plain Node: which pull request and file a
// diff shows, how GitHub's comments form threads, and which block each thread
// sits under.

// The pull request and file a diff tab shows, from the GitHub Pull Requests
// extension's addresses: "pr:" (a pull request not checked out) carries its
// number, "review:" (one checked out) its file's path, and the number comes
// from the branch. A "review:" file from an outdated comment also carries the
// old commit it shows (outdated). The new side's path wins: a renamed file's
// old side carries its old name, and a checked-out pull request's new side is
// the file on disk under the folder the old side names. Anything else has no
// comments.
// Markdown Diff's own address for a file at a commit, served from git: the
// same query as the GitHub Pull Requests extension's "review:" addresses
const GIT_SCHEME = "markdownDiff-git";
const { reactionsFrom } = require("../reactions");
const { suggestionParts } = require("../suggestion");
function pullRequestOf(original, modified) {
	for (const uri of [modified, original]) {
		let query;
		try {
			query = JSON.parse(uri.query || "{}");
		} catch {
			continue;
		}
		if (uri.scheme === "pr" && query.prNumber && query.fileName) return { number: query.prNumber, path: query.fileName };
		// The This Pull Request side bar's old side: { dir, ref, file }, its new
		// side the file on disk
		if (uri.scheme === "pullRequests-git" && query.file && query.dir) return { path: query.file, root: query.dir };
		if ((uri.scheme === "review" || uri.scheme === GIT_SCHEME) && query.path) {
			const root = query.rootPath;
			const onDisk = uri === original && modified.scheme === "file" && root && String(modified.path || "").startsWith(root + "/");
			const file = onDisk ? modified.path.slice(root.length + 1) : query.path;
			return query.isOutdated && query.commit ? { path: file, root, outdated: query.commit } : { path: file, root };
		}
	}
	return undefined;
}

// The commit a thread was left on: its first comment's
const commitOf = (t) => {
	const first = t.comments.nodes[0];
	return (first && first.originalCommit && first.originalCommit.oid) || "";
};
// Two commit ids, either of them possibly shortened, naming the same commit
const sameCommit = (a, b) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));

// GitHub's review threads on one file, in line order: each { id, side
// ("left" or "right"), start, end, resolved, outdated, comments }, a
// comment being { id, author, body, at, edited, editedAt, canEdit, canDelete, pending,
// reactions: [{ content, count, mine }] }. With commit, the file as it was
// at that commit: only the threads left on it, at the lines they were left on.
function threadsOf(threads, path, commit) {
	return threads
		.filter((t) => t.path === path && (!commit || sameCommit(commitOf(t), commit)))
		.map((t) => {
			const end = commit ? t.originalLine || t.line : t.line || t.originalLine;
			const start = commit ? t.originalStartLine || end : t.startLine || t.originalStartLine || end;
			// A comment on the whole file has no lines: it sits above them all
			if (t.subjectType === "FILE") return { ...threadOf(t), side: "right", start: 0, end: 0, file: true };
			return { ...threadOf(t), side: t.diffSide === "LEFT" ? "left" : "right", start, end };
		})
		.sort((a, b) => a.end - b.end);
}
// A thread's own fields, whatever it's on
function threadOf(t) {
	return {
		id: t.id,
		resolved: t.isResolved,
		outdated: t.isOutdated,
		comments: t.comments.nodes.map((c) => ({
			id: c.id,
			url: c.url,
			author: c.author && c.author.login,
			avatar: c.author && c.author.avatarUrl,
			body: c.body,
			bodyHtml: c.bodyHTML,
			at: c.createdAt,
			edited: !!c.lastEditedAt,
			// When, for the page's "edited" tooltip
			editedAt: c.lastEditedAt || undefined,
			canEdit: c.viewerCanUpdate,
			canDelete: c.viewerCanDelete,
			canMinimize: !!c.viewerCanMinimize,
			minimized: c.isMinimized ? String(c.minimizedReason || "hidden").toLowerCase().replace(/_|-/g, " ") : undefined,
			pending: c.state === "PENDING",
			reactions: reactionsFrom(c.reactionGroups).map((r) => ({ ...r, mine: !!r.mine })),
		})),
	};
}

// The line a list shows a thread at: the one it was left on when outdated,
// else its line now; a comment on the whole file, 0, before every line
const lineOf = (t) => (t.subjectType === "FILE" ? 0 : (t.isOutdated ? t.originalLine || t.line : t.line || t.originalLine) || 1);

// Every review thread for the Review Comments list, grouped by file in path
// order, each file's threads in line order: { path, threads: [{ id, line,
// commit, outdated, resolved, author, body, at, replies, lastAuthor, lastAt
// }] }, the last two from its latest comment. An outdated
// thread's line is the one it was left on, in the commit it was left on; a
// current one's is its line now. filter keeps resolved and unresolved ones
// as { resolved, unresolved } says, and, given text, only threads with a
// comment whose author or words hold it, in any case.
function commentList(threads, filter = { resolved: true, unresolved: true }) {
	const files = new Map();
	const text = (filter.text || "").toLowerCase();
	const holds = (c) => ((c.author && c.author.login) || "").toLowerCase().includes(text) || (c.body || "").toLowerCase().includes(text);
	for (const t of threads) {
		if (t.isResolved ? !filter.resolved : !filter.unresolved) continue;
		if (text && !t.comments.nodes.some(holds)) continue;
		const first = t.comments.nodes[0] || {};
		const last = t.comments.nodes[t.comments.nodes.length - 1] || {};
		if (!files.has(t.path)) files.set(t.path, []);
		files.get(t.path).push({
			id: t.id,
			line: lineOf(t),
			file: t.subjectType === "FILE",
			side: t.diffSide === "LEFT" ? "left" : "right",
			commit: commitOf(t),
			outdated: !!t.isOutdated,
			resolved: !!t.isResolved,
			author: (first.author && first.author.login) || "",
			body: first.body || "",
			url: first.url || "",
			at: first.createdAt,
			replies: Math.max(0, t.comments.nodes.length - 1),
			lastAuthor: (last.author && last.author.login) || "",
			lastAt: last.createdAt,
		});
	}
	return [...files.keys()]
		.sort()
		.map((p) => ({ path: p, threads: files.get(p).sort((a, b) => a.line - b.line) }));
}

// The row each thread sits under: the block on its side holding its last
// line, else the nearest block before that line. Rows are the diff's parts,
// with before (left) and after (right) line ranges.
function placeThreads(threads, rows) {
	const placed = new Map();
	for (const thread of threads) {
		// A comment on the whole file goes above every block
		if (thread.file) {
			if (!placed.has("file")) placed.set("file", []);
			placed.get("file").push(thread);
			continue;
		}
		const key = thread.side === "left" ? "before" : "after";
		let at = -1;
		rows.forEach((row, i) => {
			const range = row[key];
			if (range && range.start <= thread.end) at = i;
		});
		if (at < 0) continue;
		if (!placed.has(at)) placed.set(at, []);
		placed.get(at).push(thread);
	}
	return placed;
}

// A comment's body as one line of plain words, each suggestion as
// "Suggested change"
// A comment's Markdown as the words a reader sees: no quote marks, list
// markers, headings, emphasis, code marks, fences or link addresses
const plainText = (text) =>
	String(text || "")
		.replace(/^\s*```[^\n]*$/gm, "")
		.replace(/^\s{0,3}(>\s?)+/gm, "")
		.replace(/^\s{0,3}#{1,6}\s+/gm, "")
		.replace(/^\s*([-*+]|\d+[.)])\s+/gm, "")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/(\*\*|__)(.+?)\1/g, "$2")
		.replace(/(\*|_)(.+?)\1/g, "$2")
		.replace(/~~(.+?)~~/g, "$1")
		.replace(/`([^`]*)`/g, "$1")
		.replace(/\s+/g, " ")
		.trim();

const summaryOf = (body) =>
	suggestionParts(body)
		.map((p) => (p.suggestion ? "Suggested change" : p.text))
		.join(" ")
		.replace(/\s+/g, " ")
		.trim();

// Every thread with all its comments, for searching them: [{ path, line,
// side, commit, outdated, resolved, comments: [{ author, body }] }], the
// line as commentList gives it, so opening one lands where the list's does
function threadComments(threads) {
	return threads.map((t) => ({
		path: t.path,
		line: lineOf(t),
		file: t.subjectType === "FILE",
		side: t.diffSide === "LEFT" ? "left" : "right",
		commit: commitOf(t),
		outdated: !!t.isOutdated,
		resolved: !!t.isResolved,
		comments: t.comments.nodes.map((c) => ({ author: (c.author && c.author.login) || "", body: c.body || "" })),
	}));
}

// Two paths in the order This Pull Request's Files tree lists them: folder by
// folder, a folder's folders before its files, then by name
function byTreeOrder(a, b) {
	const x = a.split("/");
	const y = b.split("/");
	for (let i = 0; ; i++) {
		const fileX = i === x.length - 1;
		const fileY = i === y.length - 1;
		if (fileX !== fileY) return fileX ? 1 : -1;
		if (x[i] !== y[i] || fileX) return x[i].localeCompare(y[i]);
	}
}

// The comments waiting in your pending review, file by file in the Files
// tree's order, then by line: [{ id, path, line, file, side, commit,
// outdated, summary }], each opened the way threadComments' threads are
function pendingComments(threads) {
	return threads
		.flatMap((t) =>
			t.comments.nodes
				.filter((c) => c.state === "PENDING")
				.map((c) => ({
					id: c.id,
					path: t.path,
					line: lineOf(t),
					file: t.subjectType === "FILE",
					side: t.diffSide === "LEFT" ? "left" : "right",
					commit: commitOf(t),
					outdated: !!t.isOutdated,
					summary: plainText(summaryOf(c.body || "")),
				})),
		)
		.sort((a, b) => byTreeOrder(a.path, b.path) || a.line - b.line);
}

// The unresolved threads, file by file in the Files tree's order, then by
// line, for Next and Previous Thread
function unresolvedInOrder(threads) {
	return commentList(threads, { resolved: false, unresolved: true })
		.sort((a, b) => byTreeOrder(a.path, b.path))
		.flatMap((file) => file.threads.map((t) => ({ ...t, path: file.path })));
}

// Threads on the pull request head's lines moved onto the lines of the text
// shown, by toShown(line): the new side's, apart from a comment on the whole
// file and one left on an older commit, whose lines are that commit's
function onShownLines(threads, toShown) {
	return threads.map((t) => {
		if (t.side !== "right" || t.file || t.outdated) return t;
		const end = toShown(t.end);
		const start = t.start === t.end ? end : Math.min(toShown(t.start), end);
		return { ...t, start, end };
	});
}

// A comment's Markdown with each image uploaded to GitHub
// (github.com/user-attachments/...), which opens only when signed in to
// GitHub, at the signed address GitHub's own rendering of the comment has
// for it, in the order they come, as the rendered page's images take them
function signedMarkdownImages(markdown, githubHtml) {
	const signed = [...String(githubHtml || "").matchAll(/<img [^>]*src="([^"]+)"/g)]
		.map((m) => m[1].replace(/&amp;/g, "&"))
		.filter((src) => /^https:\/\/private-user-images\.githubusercontent\.com\//.test(src));
	let i = 0;
	return String(markdown).replace(/(!\[[^\]]*\]\(\s*|<img [^>]*src=")(https:\/\/github\.com\/user-attachments\/assets\/[^)"\s]+)/g, (all, start) =>
		i < signed.length ? start + signed[i++] : all,
	);
}

// A comment's images uploaded to GitHub (github.com/user-attachments/...)
// open only when signed in to GitHub, which the page isn't. GitHub's own
// rendering of the comment has a signed address for each, good for a few
// minutes; the page's images take those, in the order they come
function signedImages(html, githubHtml) {
	const signed = [...String(githubHtml || "").matchAll(/<img [^>]*src="([^"]+)"/g)]
		.map((m) => m[1].replace(/&amp;/g, "&"))
		.filter((src) => /^https:\/\/private-user-images\.githubusercontent\.com\//.test(src));
	let i = 0;
	return html.replace(/(<img [^>]*src=")(https:\/\/github\.com\/user-attachments\/assets\/[^"]+)"/g, (all, start, src) =>
		i < signed.length ? start + signed[i++].replace(/&/g, "&amp;") + '"' : all,
	);
}

module.exports = {
	signedImages,
	GIT_SCHEME,
	signedMarkdownImages,
	onShownLines,
	pullRequestOf,
	threadsOf,
	placeThreads,
	commentList,
	threadComments,
	summaryOf,
	plainText,
	byTreeOrder,
	unresolvedInOrder,
	pendingComments,
};
