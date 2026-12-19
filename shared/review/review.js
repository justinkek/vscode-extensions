// A pull request's review threads and the actions on them, through GitHub's
// GraphQL API by way of gh: load the threads and your pending review, start
// or add to that review, reply, resolve, edit, delete, and submit the review.
// run(args) runs gh in the repository's folder and gives its output; pr is
// { owner, repo, number }.

const { parseRemote } = require("../github");
const { REACTORS_NAMED } = require("../reactions");
const { limitedUntil, limitMessage, noteLimit, isLimitError, RESET_ARGS } = require("../github-limit");

// A comment, without who reacted: GitHub charges for the reactors of every
// comment the query could give, 2,000 for 100 threads of 20, however few
// there are. They're asked afterwards, only for the comments REST says have
// reactions (REACTOR_NAMES).
const COMMENT = `id databaseId url body bodyHTML createdAt lastEditedAt viewerCanUpdate viewerCanDelete isMinimized minimizedReason viewerCanMinimize state author { login avatarUrl } originalCommit { oid }
              reactionGroups { content viewerHasReacted }`;
// Who gave each reaction, for the comments asked by id, a hundred at a time
const REACTOR_NAMES = `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequestReviewComment { id reactionGroups { content reactors(first: ${REACTORS_NAMED}) { totalCount nodes { ... on Actor { login } } } } }
  }
}`;
// A pull request's review comments over REST, a hundred a page, for which
// of them have reactions
const REST_COMMENTS = (pr, page = 1) => `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/comments?per_page=100&page=${page}`;
const REST_PAGES = 30;
// A thread's first comments; one with more is finished by MORE_COMMENTS
const THREAD_COMMENTS = 20;
const THREAD = `id isResolved isOutdated subjectType path line originalLine startLine originalStartLine diffSide
          comments(first: ${THREAD_COMMENTS}) {
            pageInfo { hasNextPage endCursor }
            nodes { ${COMMENT} }
          }`;
// A pull request's review: its id, your pending review, and its threads a
// hundred at a time from $after
const REVIEW = `id
      viewerDidAuthor
      headRefOid
      reviews(states: PENDING, first: 10) { nodes { id viewerDidAuthor } }
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          ${THREAD}
        }
      }`;
const THREADS = `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  viewer { login avatarUrl }
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      ${REVIEW}
    }
  }
}`;
// A pull request's base branch and files along with its review, in one ask
const FILES = "files(first: 100, after: $files) { pageInfo { hasNextPage endCursor } nodes { path } }";
const PULL = `number baseRefName baseRefOid ${FILES} ${REVIEW}`;
const PULL_BY_NUMBER = `query($owner: String!, $repo: String!, $number: Int!, $after: String, $files: String) {
  viewer { login avatarUrl }
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { ${PULL} } }
}`;
// A branch's pull request: an open one first, as gh pr view picks it, else
// the latest one's number, which is asked again by number
const PULL_BY_BRANCH = `query($owner: String!, $repo: String!, $branch: String!, $after: String, $files: String) {
  viewer { login avatarUrl }
  repository(owner: $owner, name: $repo) {
    open: pullRequests(headRefName: $branch, states: OPEN, first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PULL} } }
    latest: pullRequests(headRefName: $branch, first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number } }
  }
}`;
// A pull request's files after the first hundred
const MORE_FILES = `query($owner: String!, $repo: String!, $number: Int!, $files: String) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { ${FILES} } }
}`;
// A thread's comments after its first THREAD_COMMENTS
const MORE_COMMENTS = `query($id: ID!, $after: String) {
  node(id: $id) {
    ... on PullRequestReviewThread {
      comments(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { ${COMMENT} }
      }
    }
  }
}`;
// The people who can be assigned in the repository
const PEOPLE = `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { assignableUsers(first: 100) { nodes { login name } } } }`;

// gh's arguments for a GraphQL call: strings as -f, numbers as -F, a list
// as one key[]= each
function graphqlArgs(query, variables) {
	const args = ["api", "graphql", "-f", `query=${query}`];
	for (const [key, value] of Object.entries(variables)) {
		if (value === undefined) continue;
		if (Array.isArray(value)) for (const item of value) args.push("-f", `${key}[]=${item}`);
		else args.push(typeof value === "number" ? "-F" : "-f", `${key}=${value}`);
	}
	return args;
}

// The REST ids of the pull request's review comments that have a reaction,
// or undefined when REST didn't answer
async function reactedIds(run, pr) {
	const ids = new Set();
	try {
		for (let page = 1; page <= REST_PAGES; page++) {
			const comments = JSON.parse(await run(["api", REST_COMMENTS(pr, page)]));
			if (!Array.isArray(comments)) return undefined;
			for (const c of comments) if (c && c.reactions && c.reactions.total_count > 0) ids.add(c.id);
			if (comments.length < 100) return ids;
		}
	} catch {
		return undefined;
	}
	return ids;
}

// What REST needs to name a comment GraphQL gave: its repository, database
// id and whether it's still pending, kept as each review loads
const NAMED = Symbol.for("dotfiles.shared.reviewNamed");
const named = (globalThis[NAMED] = globalThis[NAMED] || new Map());
function remember(pr, threads) {
	for (const t of threads)
		for (const c of (t.comments && t.comments.nodes) || []) if (c && c.id && c.databaseId) named.set(c.id, { owner: pr.owner, repo: pr.repo, db: c.databaseId, pending: c.state === "PENDING" });
}

// What's kept of the ids among `values`, for a process sending in this one's
// place, and that kept there
const namedOf = (values) => values.filter((v) => named.has(v)).map((v) => [v, named.get(v)]);
const useNamed = (entries) => entries.forEach(([id, what]) => named.set(id, what));

// Through REST when the comment's database id is known, so GraphQL's limit
// is kept for what only GraphQL does; through GraphQL otherwise, and when
// REST's own limit is used up
async function either(run, viaRest, viaGraphql) {
	if (viaRest) {
		try {
			return await viaRest();
		} catch (err) {
			// A request REST refuses as not valid goes through GraphQL, as it
			// went before REST was tried
			if (!isLimitError(err && err.message) && !/\(HTTP 422\)/.test((err && err.message) || "")) throw err;
		}
	}
	return viaGraphql();
}

// GitHub's reaction names as REST spells them
const REST_REACTIONS = { THUMBS_UP: "+1", THUMBS_DOWN: "-1", LAUGH: "laugh", HOORAY: "hooray", CONFUSED: "confused", HEART: "heart", ROCKET: "rocket", EYES: "eyes" };

// Each comment's reaction groups as GitHub's full query gave them, with who
// reacted: asked only for the comments with a reaction, all of them when
// REST couldn't say which. A group's count is 0 until its names are in.
async function addReactors(run, pr, threads) {
	const comments = threads.flatMap((t) => (t.comments && t.comments.nodes) || []).filter((c) => c && c.id);
	for (const c of comments) c.reactionGroups = (c.reactionGroups || []).map((g) => (g.reactors ? g : { ...g, reactors: { totalCount: 0, nodes: [] } }));
	const reacted = await reactedIds(run, pr);
	const ask = comments.filter((c) => !reacted || reacted.has(c.databaseId));
	const byId = new Map(comments.map((c) => [c.id, c]));
	for (let start = 0; start < ask.length; start += 100) {
		let data;
		try {
			data = await graphql(run, REACTOR_NAMES, { ids: ask.slice(start, start + 100).map((c) => c.id) });
		} catch {
			return;
		}
		for (const node of (data && data.nodes) || []) {
			const comment = node && byId.get(node.id);
			if (!comment) continue;
			const named = new Map((node.reactionGroups || []).map((g) => [g.content, g.reactors]));
			comment.reactionGroups = comment.reactionGroups.map((g) => (named.has(g.content) ? { ...g, reactors: named.get(g.content) } : g));
		}
	}
}

// GitHub's limit used up: failed at once until it resets, and gh's error
// told as when it does
async function graphql(run, query, variables) {
	const until = limitedUntil();
	if (until) throw new Error(limitMessage(until));
	const told = async (text) => new Error(await noteLimit(text, () => run(RESET_ARGS)));
	let out;
	try {
		out = JSON.parse(await run(graphqlArgs(query, variables)));
	} catch (err) {
		throw await told(err.message);
	}
	if (out.errors && out.errors.length) throw await told(out.errors.map((e) => e.message).join("; "));
	return out.data;
}

// The pull request's id, your pending review's id if you have one, every
// review thread with every comment, a hundred at a time, you: { login,
// avatarUrl }, and the commit its branch is at
async function loadReview(run, pr) {
	const data = await graphql(run, THREADS, { owner: pr.owner, repo: pr.repo, number: pr.number });
	return finishReview(run, pr, data.viewer, data.repository.pullRequest);
}

// A pull request, by its number or else its branch, asked in one go: info,
// { number, base, baseOid, head, files, owner, repo }, and its review as loadReview
// gives it. Fails when the branch has none.
async function loadPullRequest(run, { owner, repo, number, branch }) {
	let data = number
		? await graphql(run, PULL_BY_NUMBER, { owner, repo, number })
		: await graphql(run, PULL_BY_BRANCH, { owner, repo, branch });
	let pull = number ? data.repository.pullRequest : data.repository.open.nodes[0];
	if (!number && !pull && data.repository.latest.nodes[0]) {
		data = await graphql(run, PULL_BY_NUMBER, { owner, repo, number: data.repository.latest.nodes[0].number });
		pull = data.repository.pullRequest;
	}
	if (!pull) throw new Error(`no pull requests found for branch "${branch}"`);
	const files = pull.files.nodes.map((f) => f.path);
	let page = pull.files.pageInfo;
	while (page && page.hasNextPage) {
		const more = (await graphql(run, MORE_FILES, { owner, repo, number: pull.number, files: page.endCursor })).repository
			.pullRequest.files;
		files.push(...more.nodes.map((f) => f.path));
		page = more.pageInfo;
	}
	const info = { number: pull.number, base: pull.baseRefName, baseOid: pull.baseRefOid, head: pull.headRefOid, files, owner, repo };
	return { info, review: await finishReview(run, info, data.viewer, pull) };
}

// The repository's { owner, repo } on GitHub, from a remote's address, or
// undefined for one that isn't GitHub's
const repoFromRemote = parseRemote;

// The rest of a review whose first hundred threads came in pull: every thread
// with every comment
async function finishReview(run, pr, viewer, pull) {
	const threads = [...pull.reviewThreads.nodes];
	let page = pull.reviewThreads.pageInfo;
	while (page && page.hasNextPage) {
		const more = (await graphql(run, THREADS, { owner: pr.owner, repo: pr.repo, number: pr.number, after: page.endCursor }))
			.repository.pullRequest.reviewThreads;
		threads.push(...more.nodes);
		page = more.pageInfo;
	}
	await Promise.all(
		threads.map(async (thread) => {
			let more = thread.comments.pageInfo;
			while (more && more.hasNextPage) {
				const next = (await graphql(run, MORE_COMMENTS, { id: thread.id, after: more.endCursor })).node.comments;
				thread.comments.nodes.push(...next.nodes);
				more = next.pageInfo;
			}
		}),
	);
	await addReactors(run, pr, threads);
	remember(pr, threads);
	const pending = pull.reviews.nodes.find((r) => r.viewerDidAuthor);
	return {
		id: pull.id,
		pendingReview: pending && pending.id,
		threads,
		viewer,
		yours: !!pull.viewerDidAuthor,
		head: pull.headRefOid,
	};
}

// Your pending review, started when you have none yet: only a reply needs it
// started first, as GitHub has no one request that starts a review with one
async function pendingReview(run, review) {
	if (review.pendingReview) return review.pendingReview;
	const data = await graphql(
		run,
		`
			mutation ($id: ID!) {
				addPullRequestReview(input: { pullRequestId: $id }) {
					pullRequestReview {
						id
					}
				}
			}
		`,
		{ id: review.id },
	);
	review.pendingReview = data.addPullRequestReview.pullRequestReview.id;
	return review.pendingReview;
}

// Where a new thread goes: your pending review, else the pull request, which
// GitHub starts a pending review on with the thread in it, in the one request
const threadTarget = (review) => (review.pendingReview ? { review: review.pendingReview } : { pull: review.id });
// The thread as GitHub gives it back, the review it's in kept as yours. On
// lines it takes no comment on, GitHub answers with no thread and no error.
const REVIEW_OF = "started: comments(first: 1) { nodes { pullRequestReview { id } } }";
function threadAdded(review, data, where) {
	const answer = data.addPullRequestReviewThread?.thread;
	if (answer === null) throw new Error(`it takes no comment on ${where}, which may have changed on the pull request`);
	if (!answer) return answer;
	const { started, ...thread } = answer;
	review.pendingReview = started?.nodes?.[0]?.pullRequestReview?.id || review.pendingReview;
	return thread;
}

// A new thread in your pending review, on lines start-end of a side: the
// thread as GitHub gives it back
async function addToReview(run, review, { path, start, end, side, body }) {
	const multi = start < end;
	const data = await graphql(
		run,
		`
			mutation (
				$review: ID
				$pull: ID
				$path: String!
				$line: Int!
				$side: DiffSide!
				$startLine: Int
				$startSide: DiffSide
				$body: String!
			) {
				addPullRequestReviewThread(
					input: {
						pullRequestReviewId: $review
						pullRequestId: $pull
						path: $path
						line: $line
						side: $side
						startLine: $startLine
						startSide: $startSide
						body: $body
					}
				) {
					thread {
						${THREAD}
						${REVIEW_OF}
					}
				}
			}
		`,
		{ ...threadTarget(review), path, line: end, side, startLine: multi ? start : undefined, startSide: multi ? side : undefined, body },
	);
	return threadAdded(review, data, "these lines");
}

// A new thread on the whole file in your pending review, not on any line
async function addFileToReview(run, review, { path, body }) {
	const data = await graphql(
		run,
		`
			mutation ($review: ID, $pull: ID, $path: String!, $body: String!) {
				addPullRequestReviewThread(input: { pullRequestReviewId: $review, pullRequestId: $pull, path: $path, subjectType: FILE, body: $body }) {
					thread {
						${THREAD}
						${REVIEW_OF}
					}
				}
			}
		`,
		{ ...threadTarget(review), path, body },
	);
	return threadAdded(review, data, "this file");
}

// A reply, into your pending review when you have one, else posted at once:
// the comment as GitHub gives it back
async function reply(run, review, threadId, body) {
	const data = await graphql(
		run,
		`
			mutation ($thread: ID!, $review: ID, $body: String!) {
				addPullRequestReviewThreadReply(
					input: { pullRequestReviewThreadId: $thread, pullRequestReviewId: $review, body: $body }
				) {
					comment {
						${COMMENT}
					}
				}
			}
		`,
		{ thread: threadId, review: review.pendingReview, body },
	);
	return data.addPullRequestReviewThreadReply?.comment;
}

async function resolve(run, threadId, resolved) {
	const name = resolved ? "resolveReviewThread" : "unresolveReviewThread";
	await graphql(run, `mutation($id: ID!) { ${name}(input: { threadId: $id }) { thread { id } } }`, { id: threadId });
}

// Adds your reaction to a comment, or takes it away: content is one of
// GitHub's reactions, such as THUMBS_UP
async function react(run, commentId, content, add) {
	const name = add ? "addReaction" : "removeReaction";
	const known = named.get(commentId);
	const kind = REST_REACTIONS[content];
	const where = known && kind && `repos/${known.owner}/${known.repo}/pulls/comments/${known.db}/reactions`;
	await either(
		run,
		where &&
			(async () => {
				if (add) return run(["api", "-X", "POST", where, "-f", `content=${kind}`]);
				// Taken off over REST by finding yours of that kind by its id
				const [reactions, login] = await Promise.all([run(["api", `${where}?content=${encodeURIComponent(kind)}&per_page=100`]).then(JSON.parse), run(["api", "user", "-q", ".login"])]);
				const mine = (reactions || []).find((r) => r && r.user && r.user.login === String(login).trim());
				if (mine) await run(["api", "-X", "DELETE", `${where}/${mine.id}`]);
			}),
		() => graphql(run, `mutation($id: ID!, $content: ReactionContent!) { ${name}(input: { subjectId: $id, content: $content }) { reaction { content } } }`, { id: commentId, content }),
	);
}

// The comment as GitHub gives it back, edited
async function edit(run, commentId, body) {
	const data = await graphql(
		run,
		`
			mutation ($id: ID!, $body: String!) {
				updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) {
					pullRequestReviewComment {
						${COMMENT}
					}
				}
			}
		`,
		{ id: commentId, body },
	);
	return data.updatePullRequestReviewComment?.pullRequestReviewComment;
}

// A comment hidden with GitHub's reason (SPAM, ABUSE, OFF_TOPIC, OUTDATED,
// DUPLICATE or RESOLVED), or shown again
// Why a comment is hidden, as GitHub's Hide menu offers them
const HIDE_REASONS = [
	{ label: "Spam", reason: "SPAM" },
	{ label: "Abuse", reason: "ABUSE" },
	{ label: "Off topic", reason: "OFF_TOPIC" },
	{ label: "Outdated", reason: "OUTDATED" },
	{ label: "Duplicate", reason: "DUPLICATE" },
	{ label: "Resolved", reason: "RESOLVED" },
];

async function minimize(run, commentId, reason) {
	await graphql(
		run,
		`
			mutation ($id: ID!, $reason: ReportedContentClassifiers!) {
				minimizeComment(input: { subjectId: $id, classifier: $reason }) {
					minimizedComment {
						isMinimized
					}
				}
			}
		`,
		{ id: commentId, reason },
	);
}

async function unminimize(run, commentId) {
	await graphql(
		run,
		`
			mutation ($id: ID!) {
				unminimizeComment(input: { subjectId: $id }) {
					unminimizedComment {
						isMinimized
					}
				}
			}
		`,
		{ id: commentId },
	);
}

async function remove(run, commentId) {
	const known = named.get(commentId);
	const viaRest = known && !known.pending && (() => run(["api", "-X", "DELETE", `repos/${known.owner}/${known.repo}/pulls/comments/${known.db}`]));
	const viaGraphql = () =>
		removeThroughGraphql(run, commentId).catch((err) => {
			if (!alreadyGone(err, commentId)) throw err;
		});
	// REST's 404 doesn't say what wasn't found; GraphQL's answer does
	if (viaRest)
		return either(run, () => viaRest().catch((err) => (/\(HTTP 404\)/.test((err && err.message) || "") ? viaGraphql() : Promise.reject(err))), viaGraphql);
	return viaGraphql();
}

// GitHub has no comment by this id: it's already deleted
const alreadyGone = (err, id) => String((err && err.message) || "").includes(`Could not resolve to a node with the global id of '${id}'`);

async function removeThroughGraphql(run, commentId) {
	await graphql(
		run,
		`
			mutation ($id: ID!) {
				deletePullRequestReviewComment(input: { id: $id }) {
					pullRequestReview {
						id
					}
				}
			}
		`,
		{ id: commentId },
	);
}

// Submits your pending review as APPROVE, REQUEST_CHANGES or COMMENT, with
// an overall comment; with no pending review, one is made and submitted in
// the one request
async function submit(run, review, event, body) {
	const id = review.pendingReview;
	if (!id) {
		await graphql(
			run,
			`
				mutation ($pull: ID!, $event: PullRequestReviewEvent!, $body: String) {
					addPullRequestReview(input: { pullRequestId: $pull, event: $event, body: $body }) {
						pullRequestReview {
							id
						}
					}
				}
			`,
			{ pull: review.id, event, body: body || undefined },
		);
		return;
	}
	await graphql(
		run,
		`
			mutation ($id: ID!, $event: PullRequestReviewEvent!, $body: String) {
				submitPullRequestReview(input: { pullRequestReviewId: $id, event: $event, body: $body }) {
					pullRequestReview {
						id
					}
				}
			}
		`,
		{ id, event, body: body || undefined },
	);
	review.pendingReview = undefined;
}

// Your pending review deleted, with every comment in it
async function discard(run, review) {
	if (!review.pendingReview) return;
	await graphql(
		run,
		`
			mutation ($id: ID!) {
				deletePullRequestReview(input: { pullRequestReviewId: $id }) {
					pullRequestReview {
						id
					}
				}
			}
		`,
		{ id: review.pendingReview },
	);
	review.pendingReview = undefined;
}

// A review as GitHub's answer to an action leaves it, to show before the
// review is loaded again: undefined when the answer doesn't say enough
function withThread(review, thread) {
	if (!review || !review.threads || !thread || !thread.id || !thread.comments) return undefined;
	return { ...review, threads: [...review.threads, thread] };
}
function withReply(review, threadId, comment) {
	if (!review || !review.threads || !comment || !comment.id || !review.threads.some((t) => t.id === threadId)) return undefined;
	const threads = review.threads.map((t) =>
		t.id === threadId ? { ...t, comments: { ...t.comments, nodes: [...t.comments.nodes, comment] } } : t,
	);
	return { ...review, threads };
}
function withEdit(review, comment) {
	if (!review || !review.threads || !comment || !comment.id) return undefined;
	const has = (t) => t.comments.nodes.some((c) => c.id === comment.id);
	if (!review.threads.some(has)) return undefined;
	const threads = review.threads.map((t) =>
		has(t) ? { ...t, comments: { ...t.comments, nodes: t.comments.nodes.map((c) => (c.id === comment.id ? comment : c)) } } : t,
	);
	return { ...review, threads };
}

function withoutComment(review, commentId) {
	if (!review || !review.threads) return undefined;
	const has = (t) => t.comments.nodes.some((c) => c.id === commentId);
	const threads = review.threads
		.map((t) => (has(t) ? { ...t, comments: { ...t.comments, nodes: t.comments.nodes.filter((c) => c.id !== commentId) } } : t))
		.filter((t) => t.comments.nodes.length);
	return { ...review, threads };
}

// A comment posted at once through GitHub's REST API, as a thread of its
// own, shaped as the GraphQL threads are. GitHub's answer has no thread id,
// so it goes by the comment's until the review is loaded again
const POSTED = "posted:";
function postedThread(c) {
	if (!c || !c.node_id) return undefined;
	return {
		id: POSTED + c.node_id,
		isResolved: false,
		isOutdated: false,
		subjectType: c.subject_type === "file" ? "FILE" : "LINE",
		path: c.path,
		line: c.line,
		originalLine: c.original_line || c.line,
		startLine: c.start_line || null,
		originalStartLine: c.original_start_line || c.start_line || null,
		diffSide: c.side || "RIGHT",
		comments: {
			pageInfo: { hasNextPage: false },
			nodes: [
				{
					id: c.node_id,
					url: c.html_url,
					body: c.body,
					bodyHTML: c.body_html,
					createdAt: c.created_at,
					viewerCanUpdate: true,
					viewerCanDelete: true,
					state: "SUBMITTED",
					author: c.user && { login: c.user.login, avatarUrl: c.user.avatar_url },
					originalCommit: { oid: c.original_commit_id || c.commit_id },
					reactionGroups: [],
				},
			],
		},
	};
}
// A thread's id on GitHub: one shown from postedThread is found by its first
// comment once the review has been loaded again, undefined until then
function threadIdIn(review, id) {
	if (!String(id).startsWith(POSTED)) return id;
	const first = id.slice(POSTED.length);
	const thread = review && review.threads && review.threads.find((t) => t.comments.nodes[0] && t.comments.nodes[0].id === first);
	return thread && thread.id;
}

// The people who can be assigned in the repository, to @mention: { login, name }
async function people(run, pr) {
	const data = await graphql(run, PEOPLE, { owner: pr.owner, repo: pr.repo });
	return data.repository.assignableUsers.nodes;
}

// Every query this file sends, for the check that asks GitHub each one
const QUERIES = { THREADS, PULL_BY_NUMBER, PULL_BY_BRANCH, MORE_FILES, MORE_COMMENTS, PEOPLE, REACTOR_NAMES };
// Every REST read this file sends, for the same check
const REST = { REST_COMMENTS };

module.exports = {
	QUERIES,
	REST,
	addFileToReview,
	graphqlArgs,
	loadReview,
	loadPullRequest,
	repoFromRemote,
	people,
	pendingReview,
	addToReview,
	reply,
	resolve,
	react,
	edit,
	remove,
	minimize,
	HIDE_REASONS,
	unminimize,
	discard,
	submit,
	withThread,
	withReply,
	withEdit,
	withoutComment,
	postedThread,
	threadIdIn,
	namedOf,
	useNamed,
};
