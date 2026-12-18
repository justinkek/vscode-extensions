// Everything the pull request views ask of GitHub, through gh. Another host,
// such as GitLab, would be another file answering the same calls:
//   login()                 who is signed in, or ""
//   openPullRequests()      { list } of summary()s and how many are merged or closed, or { error }
//   recentMerged(count)     { list, more } of the `count` latest merged or closed mergedSummary()s and whether GitHub has more, or { error }
//   searchMerged(text)      { list } of merged or closed mergedSummary()s, or { error }
//   detail(number)          { detail } of one pull request's files and commits, or { error }
//   setViewed(id, file, on) {} once a file is marked viewed or not, or { error }
//   setViewedMany(id, files, on)  { refused } of [file, error] GitHub turned down, asking 50 files at a time
//   overview(number)        { overview } of one pull request's page, or { error }
//   addComment(id, body)    {} once a comment is added, or { error }
//   markReady(id)           {} once a draft is ready for review, or { error }
//   submitReview(id, event, body)  {} once a review is sent, or { error }
//   merge(id, method)       {} once merged with SQUASH, MERGE or REBASE, or { error }
//   close(id)               {} once closed without merging, or { error }
//   deleteBranch(refId)     {} once the head branch is deleted, or { error }
//   rerunFailed(runId)      {} once a GitHub Actions run's failed jobs are started again, or { error }
//   reviewerChoices(number) { users, teams } who can be asked to review, or { error }
//   setReviewers(number, { add, remove })  {} once reviewers are asked or no longer asked, or { error }
//   labelChoices()          { labels } the repository has, or { error }
//   setLabels(number, { add, remove })  {} once labels are put on and taken off, or { error }
//   branchChoices(text)     { branches, more } the repository has with `text` in their names, and whether GitHub has more, or { error }
//   setBase(id, branch)     {} once it merges into another branch, or { error }
//   currentText(id)         { title, body } of a pull request, or { body } of a conversation or review comment, as GitHub has it now, or { error }
//   edit(id, { title, body })  {} once its title and description are changed, or { error }
//   enableAutoMerge(id, method)  {} once it's set to merge by itself when it can, or { error }
//   disableAutoMerge(id)    {} once it no longer merges by itself, or { error }
//   updateBranch(id)        {} once the base branch is merged into its branch, or { error }
//   failedLog(runId)        { log } of a GitHub Actions run's failed steps, or { error }
//   actionRuns({ sha, branch })  { runs } of GitHub Actions for a commit, else a branch, or { error }
//   actionJobs(runId)       { jobs } of a run, each with its steps, or { error }
//   jobLog(jobId)           { log } of a finished job, each line led by its time, or { error }
//   rerunRun(runId)         {} once every job of a run is started again, or { error }
//   cancelRun(runId)        {} once a run in progress is cancelled, or { error }
//   editComment(id, body)   {} once a conversation or review comment's text is changed, or { error }
//   deleteComment(id)       {} once a conversation or review comment is deleted, or { error }
//   react(id, content, on)  {} once your reaction is added to, or taken off, a comment or the description, or { error }
//   convertToDraft(id)      {} once it's a draft again, or { error }
//   reopen(id)              {} once a closed one is open again, or { error }
//   assigneeChoices()       { users } who can be assigned, each { login, name }, or { error }
//   mentionChoices(q)       { users } who can be assigned matching q, each { login, name, avatar }, or { error }
//   profile(login)          { login, name, avatar, bio, company, location } for the card on an avatar, or { error }
//   setAssignees(number, { add, remove })  {} once people are assigned or no longer assigned, or { error }
//   minimize(id, reason)    {} once a comment is hidden as SPAM, ABUSE, OFF_TOPIC, OUTDATED, DUPLICATE or RESOLVED, or { error }
//   unminimize(id)          {} once a hidden comment shows again, or { error }
//   repositoryId()          { id } of the repository's number, for uploading a file into a comment, or { error }
//   replyToThread(id, body) {} once a reply is added to a review comment's conversation, or { error }
//   resolveThread(id, on)   {} once a review comment's conversation is resolved, or unresolved, or { error }
//   dismissReview(id, message)  {} once an approving or changes-requesting review is dismissed, or { error }
// `run(command, args, cwd, { maxBuffer })` runs a command and resolves { err, out }.

const { parseRemote, slug } = require("../shared/github");
const JOB_LOG_BYTES = 128 * 1024 * 1024;
const { limitedUntil, limitMessage, graphqlOnlyMessage, noteLimit, isLimitError, RESET_ARGS } = require("../shared/github-limit");
const { REACTORS_NAMED, reactionsFrom } = require("../shared/reactions");

const FILES = "files(first: 100, after: $after) { totalCount pageInfo { hasNextPage endCursor } nodes { viewerViewedState } }";
// Every open pull request with what its rows show, in one GraphQL call: the
// files' viewed state, the review decision and the checks' rollup are only
// in GitHub's GraphQL API. Who wrote the latest comments, and when, comes
// from REST instead (RECENT_COMMENTS): asked per pull request here it was
// most of the query's cost. GitHub charges for every pull request a page
// could hold, so they come 25 a page, a point each, and a repository with
// few open costs one point rather than four.
const LIST_PAGE = 25;
const LIST_PAGES = 4;
const QUERY = `query($owner: String!, $name: String!, $after: String, $page: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: ${LIST_PAGE}, after: $page, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id number title url headRefName headRefOid isDraft createdAt updatedAt reviewDecision mergeable
        author { login }
        reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } } } }
        latestReviews(first: 20) { nodes { author { login } state submittedAt } }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
        ${FILES}
      }
    }
    merged: pullRequests(states: [MERGED, CLOSED]) { totalCount }
  }
}`;
// The repository's newest conversation and review comments, a REST request
// each for every pull request at once, for counting the new ones
const RECENT_COMMENTS = (repo) => [`repos/${repo}/issues/comments?sort=created&direction=desc&per_page=100`, `repos/${repo}/pulls/comments?sort=created&direction=desc&per_page=100`];
// The REST comments by the pull request they're on, as { author: { login },
// createdAt }
function commentsByNumber(lists) {
	const by = new Map();
	for (const c of lists.flat()) {
		const url = (c && (c.pull_request_url || c.issue_url)) || "";
		const number = Number((url.match(/\/(?:pulls|issues)\/(\d+)$/) || [])[1]);
		if (!number) continue;
		if (!by.has(number)) by.set(number, []);
		by.get(number).push({ author: { login: c.user && c.user.login }, createdAt: c.created_at });
	}
	return by;
}
// The next page of one pull request's files, for one with more than 100
const MORE_FILES = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${FILES} } }
}`;
// The fields a merged or closed pull request's block shows
const MERGED_FIELDS = "number title url headRefName state createdAt updatedAt mergedAt closedAt author { login }";
// The most recently merged or closed, most recently updated first, as
// merging or closing updates one; sorted by when they were merged or closed
// after
const RECENT_MERGED = `query($owner: String!, $name: String!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: [MERGED, CLOSED], first: $first, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${MERGED_FIELDS} } }
  }
}`;
// GitHub's search, for the merged or closed pull requests matching what's
// typed
const SEARCH_MERGED = `query($q: String!) {
  search(query: $q, type: ISSUE, first: 30) { nodes { ... on PullRequest { ${MERGED_FIELDS} } } }
}`;
// One pull request by its number, for a search that is just a number
const BY_NUMBER = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${MERGED_FIELDS} } }
}`;
// One pull request's changed files, each with its change and whether you've
// marked it viewed, its commits, and its open review threads' files, for
// the This Pull Request views; past 100 files, a page at a time
const DETAIL_FILES = "files(first: 100, after: $after) { totalCount pageInfo { hasNextPage endCursor } nodes { path additions deletions changeType viewerViewedState } }";
// Its commits and review threads, the newest hundred; past them, a page at
// a time back to the oldest
const DETAIL_COMMITS =
	"commits(last: 100, before: $before) { pageInfo { hasPreviousPage startCursor } nodes { commit { oid messageHeadline committedDate author { name user { login } } statusCheckRollup { state } } } }";
const DETAIL_THREADS =
	"reviewThreads(last: 100, before: $before) { pageInfo { hasPreviousPage startCursor } nodes { id path isResolved comments(last: 10) { nodes { author { login } createdAt } } } }";
const DETAIL = `query PullRequestDetail($owner: String!, $name: String!, $number: Int!, $after: String, $before: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id number baseRefName baseRefOid headRefOid changedFiles isCrossRepository headRepository { nameWithOwner }
      ${DETAIL_FILES}
      ${DETAIL_COMMITS}
      ${DETAIL_THREADS}
      lastViewed: timelineItems(last: 1, itemTypes: [PULL_REQUEST_REVISION_MARKER]) { nodes { ... on PullRequestRevisionMarker { lastSeenCommit { oid } } } }
    }
  }
}`;
const MORE_DETAIL_FILES = `query PullRequestDetailFiles($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${DETAIL_FILES} } }
}`;
const MORE_DETAIL_COMMITS = `query PullRequestDetailCommits($owner: String!, $name: String!, $number: Int!, $before: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${DETAIL_COMMITS} } }
}`;
const MORE_DETAIL_THREADS = `query PullRequestDetailThreads($owner: String!, $name: String!, $number: Int!, $before: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${DETAIL_THREADS} } }
}`;
const MARK_VIEWED = `mutation($id: ID!, $path: String!) { markFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId } }`;
const UNMARK_VIEWED = `mutation($id: ID!, $path: String!) { unmarkFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId } }`;
// Files marked viewed or not in one request, one labelled field per file
const VIEWED_PER_REQUEST = 50;
const viewedMany = (count, viewed) =>
	`mutation($id: ID!, ${Array.from({ length: count }, (_, n) => `$p${n}: String!`).join(", ")}) { ${Array.from({ length: count }, (_, n) => `f${n}: ${viewed ? "markFileAsViewed" : "unmarkFileAsViewed"}(input: { pullRequestId: $id, path: $p${n} }) { clientMutationId }`).join(" ")} }`;
const RECENT_MERGED_SHOWN = 20;
// The latest comments kept per pull request, newest first
const COMMENTS_KEPT = 30;
const MORE_PAGES = 30;

// The repository's "owner/repo" on GitHub, from a remote's address, or
// undefined for one that isn't GitHub's
function repoFromRemote(remote) {
	const repo = parseRemote(remote);
	return repo ? slug(repo).toLowerCase() : undefined;
}

// How a pull request's checks went: "failing", "running", "passed", or
// undefined with none. A check run has a status and conclusion; a commit
// status a state; GraphQL's rollup one state for them all.
function checksOf(rollup) {
	if (rollup && !Array.isArray(rollup))
		return { FAILURE: "failing", ERROR: "failing", PENDING: "running", EXPECTED: "running", SUCCESS: "passed" }[rollup.state];
	const checks = rollup || [];
	if (!checks.length) return undefined;
	const failed = checks.some(
		(c) => ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(c.conclusion) || ["FAILURE", "ERROR"].includes(c.state),
	);
	if (failed) return "failing";
	const running = checks.some((c) => (c.status && c.status !== "COMPLETED") || ["PENDING", "EXPECTED"].includes(c.state));
	return running ? "running" : "passed";
}

const viewedIn = (files) => files.nodes.filter((f) => f && f.viewerViewedState === "VIEWED").length;

// A pull request as GitHub's GraphQL API gives it, in the shape `gh pr list`
// gives, with its files' count and how many of them you've marked viewed, and
// its latest conversation comments, review comments and replies as { author,
// at }
function fromGraphql(node) {
	const commit = node.commits && node.commits.nodes[0] && node.commits.nodes[0].commit;
	const threads = (node.reviewThreads && node.reviewThreads.nodes) || [];
	const written = [...((node.comments && node.comments.nodes) || []), ...threads.flatMap((t) => (t.comments && t.comments.nodes) || [])];
	return {
		...node,
		comments: written
			.map((c) => ({ author: c.author && c.author.login, at: c.createdAt }))
			.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
			.slice(0, COMMENTS_KEPT),
		reviewRequests: ((node.reviewRequests && node.reviewRequests.nodes) || []).map((r) => r.requestedReviewer || {}),
		statusCheckRollup: (commit && commit.statusCheckRollup) || undefined,
		files: node.files ? node.files.totalCount : undefined,
		viewed: node.files ? viewedIn(node.files) : undefined,
	};
}

// The review state from each reviewer's latest review, for a pull request
// GitHub gives no review decision: changes requested if anyone's latest
// asks for changes, otherwise approved if anyone's approves
function reviewOf(pr) {
	if (pr.reviewDecision) return pr.reviewDecision;
	const states = ((pr.latestReviews && pr.latestReviews.nodes) || []).map((r) => r && r.state);
	if (states.includes("CHANGES_REQUESTED")) return "CHANGES_REQUESTED";
	return states.includes("APPROVED") ? "APPROVED" : "";
}

// gh's answer trimmed to what the view shows, so the cache stays small
function summary(pr) {
	return {
		id: pr.id,
		number: pr.number,
		title: pr.title || "",
		url: pr.url,
		branch: pr.headRefName,
		head: pr.headRefOid,
		author: pr.author && pr.author.login,
		draft: !!pr.isDraft,
		created: pr.createdAt,
		updated: pr.updatedAt,
		review: reviewOf(pr),
		reviewers: (pr.reviewRequests || []).map((r) => r.login).filter(Boolean),
		checks: checksOf(pr.statusCheckRollup),
		conflict: pr.mergeable === "CONFLICTING",
		files: pr.files,
		viewed: pr.viewed,
		comments: pr.comments || [],
		reviews: ((pr.latestReviews && pr.latestReviews.nodes) || []).map((r) => ({ author: r.author && r.author.login, state: r.state, at: r.submittedAt })),
	};
}

// When a merged or closed pull request was merged, or else closed
const endedAt = (pr) => pr.merged || pr.closed || pr.updated;

// A merged or closed pull request trimmed to what its block shows
function mergedSummary(pr) {
	return {
		number: pr.number,
		title: pr.title || "",
		url: pr.url,
		branch: pr.headRefName,
		author: pr.author && pr.author.login,
		state: pr.state,
		created: pr.createdAt,
		updated: pr.updatedAt,
		merged: pr.mergedAt,
		closed: pr.closedAt,
	};
}

// GitHub lists a file turned into a symlink or a submodule, or back, twice:
// deleted, then added. Here it's one file, changed.
function oneEach(files) {
	const found = new Map();
	for (const file of files) {
		const other = found.get(file.path);
		const both = other && { ...other, change: "CHANGED", additions: other.additions + file.additions, deletions: other.deletions + file.deletions, viewed: other.viewed && file.viewed, dismissed: other.dismissed || file.dismissed };
		found.set(file.path, both || file);
	}
	return [...found.values()];
}

// A pull request's files and commits as the This Pull Request views show
// them: each file's path, change, lines added and taken out, whether you've
// marked it viewed, how many open review threads it has, and its threads'
// latest comments' authors and times, for its new-comment dot; each commit's
// id, subject, author, time and how its checks went, newest first
function detailOf(node) {
	const open = {};
	const threads = {};
	for (const thread of (node.reviewThreads && node.reviewThreads.nodes) || []) {
		if (!thread || !thread.path) continue;
		if (!thread.isResolved) open[thread.path] = (open[thread.path] || 0) + 1;
		const comments = ((thread.comments && thread.comments.nodes) || []).map((c) => ({ author: c.author && c.author.login, at: c.createdAt }));
		(threads[thread.path] = threads[thread.path] || []).push({ id: thread.id, comments });
	}
	return {
		id: node.id,
		number: node.number,
		base: node.baseRefName,
		baseOid: node.baseRefOid,
		headOid: node.headRefOid,
		// How many files it changes that GitHub doesn't list, as it stops at 3,000
		unlisted: Math.max(0, (node.changedFiles || 0) - node.files.nodes.length),
		// The fork its branch is in, "" for one since deleted
		fork: node.isCrossRepository ? (node.headRepository && node.headRepository.nameWithOwner) || "" : undefined,
		// The commit you last viewed it at on GitHub, as its "New changes since
		// you last viewed" mark has it
		lastSeenOid: (() => {
			const marker = node.lastViewed && node.lastViewed.nodes && node.lastViewed.nodes[0];
			return (marker && marker.lastSeenCommit && marker.lastSeenCommit.oid) || undefined;
		})(),
		files: oneEach(
			node.files.nodes.map((f) => ({
				path: f.path,
				change: f.changeType,
				additions: f.additions,
				deletions: f.deletions,
				viewed: f.viewerViewedState === "VIEWED",
				// Viewed, then changed by a later commit
				dismissed: f.viewerViewedState === "DISMISSED",
				comments: open[f.path] || 0,
				threads: threads[f.path] || [],
			})),
		),
		commits: ((node.commits && node.commits.nodes) || [])
			.map(({ commit: c }) => ({
				oid: c.oid,
				subject: c.messageHeadline,
				author: (c.author && ((c.author.user && c.author.user.login) || c.author.name)) || "",
				at: c.committedDate,
				checks: checksOf(c.statusCheckRollup),
			}))
			.reverse(),
	};
}

// Whether what gh said means it isn't signed in to GitHub
const signedOut = (error) => /gh auth login|not logged in|authentication required|HTTP 401|bad credentials|to get started with github cli|no oauth token/i.test(error || "");

// The GitHub search for merged or closed pull requests matching `text` in
// `repo`
const searchQuery = (repo, text) => `repo:${repo} is:pr is:closed ${text}`;

const parse = ({ err, out }, pick) => {
	if (err) return undefined;
	try {
		return pick(JSON.parse(out).data);
	} catch {
		return undefined;
	}
};

// What changes something on GitHub: what each is called when its window has
// gone and it failed
const CHANGES = {
	setViewed: "Marking a file viewed or not",
	setViewedMany: "Marking files viewed or not",
	addComment: "Your comment",
	markReady: "Marking a pull request ready",
	submitReview: "Your review",
	merge: "Merging a pull request",
	mergeAdmin: "Merging a pull request",
	close: "Closing a pull request",
	deleteBranch: "Deleting a branch",
	rerunFailed: "Re-running the failed jobs",
	setReviewers: "Changing the reviewers",
	edit: "Your edit",
	enableAutoMerge: "Enabling auto-merge",
	disableAutoMerge: "Disabling auto-merge",
	updateBranch: "Updating a branch",
	rerunRun: "Re-running a run",
	cancelRun: "Cancelling a run",
	editComment: "Your comment's edit",
	deleteComment: "Deleting a comment",
	react: "Your reaction",
	convertToDraft: "Converting to draft",
	reopen: "Reopening a pull request",
	minimize: "Hiding a comment",
	unminimize: "Showing a comment again",
	replyToThread: "Your reply",
	resolveThread: "Resolving or unresolving a conversation",
	dismissReview: "Dismissing a review",
	setAssignees: "Changing the assignees",
	setLabels: "Changing the labels",
	setBase: "Changing the base branch",
};

// `known`: what another process kept of the ids (see remembered)
function githubSource({ run, dir, repo, known = [] }) {
	const [owner, name] = repo.split("/");
	// GitHub's limit used up: answered at once until it resets, and gh's
	// error told as when it does
	// `only`: an action REST can't do, which says so while the limit is used up
	const graphql = async (query, fields = [], only = false) => {
		const until = limitedUntil();
		if (until) return { err: only ? graphqlOnlyMessage(until) : limitMessage(until), out: "" };
		const answer = await run("gh", ["api", "graphql", "-f", `query=${query}`, ...fields], dir);
		if (!answer.err) return answer;
		return { ...answer, err: await noteLimit(answer.err, async () => (await run("gh", RESET_ARGS, dir)).out) };
	};
	const here = ["-f", `owner=${owner}`, "-f", `name=${name}`];

	// What REST needs to name a GraphQL id, kept from the pages loaded: a
	// pull request's number, a comment's or review's database id, a thread's
	// first comment, the head branch's name
	const named = new Map(known);
	const keep = (id, what) => id && named.set(id, what);
	function remember(node) {
		if (!node || !node.id || !node.number) return;
		const number = node.number;
		keep(node.id, { kind: "pull", number });
		if (node.headRef && node.headRepository && String(node.headRepository.nameWithOwner || "").toLowerCase() === repo.toLowerCase())
			keep(node.headRef.id, { kind: "branch", branch: node.headRefName });
		const reviewComments = (list) => {
			for (const c of (list && list.nodes) || []) if (c && c.databaseId) keep(c.id, { kind: "reviewComment", number, db: c.databaseId });
		};
		for (const item of (node.timelineItems && node.timelineItems.nodes) || []) {
			if (!item || !item.databaseId) continue;
			if (item.__typename === "IssueComment") keep(item.id, { kind: "issueComment", number, db: item.databaseId });
			if (item.__typename === "PullRequestReview") {
				keep(item.id, { kind: "review", number, db: item.databaseId });
				reviewComments(item.comments);
			}
		}
		for (const r of [...((node.latestReviews && node.latestReviews.nodes) || []), ...((node.latestOpinionatedReviews && node.latestOpinionatedReviews.nodes) || [])]) if (r && r.databaseId) keep(r.id, { kind: "review", number, db: r.databaseId });
		for (const t of (node.reviewThreads && node.reviewThreads.nodes) || []) {
			const first = t && t.comments && t.comments.nodes && t.comments.nodes[0];
			if (first && first.databaseId) keep(t.id, { kind: "thread", number, db: first.databaseId });
			reviewComments(t && t.comments);
		}
	}
	// A REST call on the repository
	const rest = (method, path, fields = []) => run("gh", ["api", "-X", method, `repos/${repo}/${path}`, ...fields], dir);
	// Through REST when what it needs is known, so GraphQL's limit is kept
	// for what only GraphQL does; through GraphQL otherwise, and when REST's
	// own limit is used up. A request REST refuses as not valid (HTTP 422)
	// goes through GraphQL too, as it went before REST was tried: REST takes no
	// reply or comment on its own from you while your review is pending,
	// where GraphQL puts the reply into the review
	const either = async (restCall, graphqlCall) => {
		if (restCall) {
			const answer = await restCall();
			if (!answer.err) return {};
			if (!isLimitError(answer.err) && !/\(HTTP 422\)/.test(answer.err)) return { error: answer.err };
		}
		const answer = await graphqlCall();
		return answer.err ? { error: answer.err } : {};
	};
	const pullOf = (id) => {
		const what = named.get(id);
		return what && what.kind === "pull" ? what.number : undefined;
	};
	// GitHub's reaction names as REST spells them
	const REST_REACTIONS = { THUMBS_UP: "+1", THUMBS_DOWN: "-1", LAUGH: "laugh", HOORAY: "hooray", CONFUSED: "confused", HEART: "heart", ROCKET: "rocket", EYES: "eyes" };
	// Where a subject's reactions are over REST: a pull request's, a
	// conversation comment's or a review comment's; a review has none
	const reactionsPath = (id) => {
		const what = named.get(id);
		if (!what) return undefined;
		if (what.kind === "pull") return `issues/${what.number}/reactions`;
		if (what.kind === "issueComment") return `issues/comments/${what.db}/reactions`;
		if (what.kind === "reviewComment") return `pulls/comments/${what.db}/reactions`;
		return undefined;
	};
	let me;
	const myLogin = async () => (me = me || (await run("gh", ["api", "user", "-q", ".login"], dir)).out.trim());

	// A pull request's files past its first page, each page asked for in turn
	async function morePages(node, query, number) {
		let page = node.files;
		for (let pages = 0; page && page.pageInfo && page.pageInfo.hasNextPage && pages < MORE_PAGES; pages++) {
			page = parse(await graphql(query, [...here, "-F", `number=${number}`, "-f", `after=${page.pageInfo.endCursor}`]), (d) => d.repository.pullRequest.files);
			if (!page) break;
			node.files.nodes.push(...page.nodes);
		}
	}

	// A pull request's `key` list before its newest page, each older page
	// asked for in turn and put ahead of the ones already had
	async function earlierPages(node, key, query, number) {
		let page = node[key];
		for (let pages = 0; page && page.pageInfo && page.pageInfo.hasPreviousPage && pages < MORE_PAGES; pages++) {
			page = parse(await graphql(query, [...here, "-F", `number=${number}`, "-f", `before=${page.pageInfo.startCursor}`]), (d) => d.repository.pullRequest[key]);
			if (!page) break;
			node[key].nodes.unshift(...page.nodes);
		}
	}

	// The head commit's checks past their first hundred, each page asked for in turn
	async function moreChecks(node, number) {
		const rollup = node.commits && node.commits.nodes && node.commits.nodes[0] && node.commits.nodes[0].commit.statusCheckRollup;
		let page = rollup && rollup.contexts;
		for (let pages = 0; page && page.pageInfo && page.pageInfo.hasNextPage && pages < MORE_PAGES; pages++) {
			page = parse(await graphql(MORE_CHECKS, [...here, "-F", `number=${number}`, "-f", `after=${page.pageInfo.endCursor}`]), (d) => d.repository.pullRequest.commits.nodes[0].commit.statusCheckRollup.contexts);
			if (!page) break;
			rollup.contexts.nodes.push(...page.nodes);
		}
	}

	// A review thread's comments past their first hundred, each page asked for in turn
	async function moreThreadComments(thread) {
		let page = thread && thread.id && thread.comments;
		for (let pages = 0; page && page.pageInfo && page.pageInfo.hasNextPage && pages < MORE_PAGES; pages++) {
			page = parse(await graphql(MORE_THREAD_COMMENTS, ["-f", `id=${thread.id}`, "-f", `after=${page.pageInfo.endCursor}`]), (d) => d.node.comments);
			if (!page) break;
			thread.comments.nodes.push(...page.nodes);
		}
	}

	return {
		kind: "github",
		repo,
		dir,
		// What's kept of the ids among a step's arguments
		remembered: (values) => values.filter((v) => named.has(v)).map((v) => [v, named.get(v)]),
		async login() {
			return (await run("gh", ["api", "user", "-q", ".login"], dir)).out.trim();
		},
		async openPullRequests() {
			const [answer, ...recent] = await Promise.all([graphql(QUERY, here), ...RECENT_COMMENTS(repo).map((path) => run("gh", ["api", path], dir))]);
			const found = parse(answer, (d) => d.repository);
			const nodes = found && found.pullRequests && found.pullRequests.nodes;
			if (!nodes) return { error: answer.err || "gh gave no list" };
			// Past the first page, each next page asked for in turn
			let page = found.pullRequests.pageInfo;
			for (let pages = 1; page && page.hasNextPage && pages < LIST_PAGES; pages++) {
				const next = parse(await graphql(QUERY, [...here, "-f", `page=${page.endCursor}`]), (d) => d.repository.pullRequests);
				if (!next) break;
				nodes.push(...(next.nodes || []));
				page = next.pageInfo;
			}
			const written = commentsByNumber(
				recent.map(({ err, out }) => {
					try {
						return err ? [] : JSON.parse(out) || [];
					} catch {
						return [];
					}
				}),
			);
			for (const node of nodes) Object.assign(node, { comments: { nodes: written.get(node.number) || [] }, reviewThreads: undefined });
			for (const node of nodes) await morePages(node, MORE_FILES, node.number);
			return { list: nodes.map(fromGraphql).map(summary), mergedCount: found.merged ? found.merged.totalCount : undefined };
		},
		// GitHub can't sort by when they were merged or closed, so twice as
		// many as wanted are asked for by when they were updated, at most 100
		async recentMerged(count = RECENT_MERGED_SHOWN) {
			const first = Math.min(100, Math.max(40, count * 2));
			const answer = await graphql(RECENT_MERGED, [...here, "-F", `first=${first}`]);
			const nodes = parse(answer, (d) => d.repository.pullRequests.nodes);
			if (!nodes) return { error: answer.err || "gh gave no list" };
			const sorted = nodes.map(mergedSummary).sort((a, b) => Date.parse(endedAt(b)) - Date.parse(endedAt(a)));
			return { list: sorted.slice(0, count), more: sorted.length > count };
		},
		// The merged or closed pull requests GitHub finds for `text`, with the one
		// numbered `text` first when it's a number
		async searchMerged(text) {
			const number = (text.match(/^#?(\d+)$/) || [])[1];
			const [found, direct] = await Promise.all([
				graphql(SEARCH_MERGED, ["-f", `q=${searchQuery(repo, text)}`]),
				number && graphql(BY_NUMBER, [...here, "-F", `number=${number}`]),
			]);
			const nodes = parse(found, (d) => d.search.nodes);
			if (!nodes) return { error: found.err || "gh gave no results" };
			const byNumber = direct && parse(direct, (d) => d.repository.pullRequest);
			// Only merged or closed ones; a number can name an open one
			const list = [byNumber, ...nodes]
				.filter((n) => n && n.number && (n.mergedAt || n.state === "CLOSED"))
				.map(mergedSummary)
				.filter((pr, i, all) => all.findIndex((p) => p.number === pr.number) === i);
			return { list };
		},
		async detail(number) {
			const answer = await graphql(DETAIL, [...here, "-F", `number=${number}`]);
			const node = parse(answer, (d) => d.repository.pullRequest);
			if (!node || !node.id || !node.files) return { error: answer.err || "gh gave no pull request" };
			remember(node);
			await morePages(node, MORE_DETAIL_FILES, number);
			await earlierPages(node, "commits", MORE_DETAIL_COMMITS, number);
			await earlierPages(node, "reviewThreads", MORE_DETAIL_THREADS, number);
			return { detail: detailOf(node) };
		},
		async setViewed(id, file, viewed) {
			const answer = await graphql(viewed ? MARK_VIEWED : UNMARK_VIEWED, ["-f", `id=${id}`, "-f", `path=${file}`], true);
			return answer.err ? { error: answer.err } : {};
		},
		// One file asks as setViewed does; more go in one request per 50, and
		// GitHub's error for each labelled field says which file it refused
		async setViewedMany(id, files, viewed) {
			const refused = [];
			for (let start = 0; start < files.length; start += VIEWED_PER_REQUEST) {
				const chunk = files.slice(start, start + VIEWED_PER_REQUEST);
				if (chunk.length === 1) {
					const { error } = await this.setViewed(id, chunk[0], viewed);
					if (error) refused.push([chunk[0], error]);
					continue;
				}
				const answer = await graphql(viewedMany(chunk.length, viewed), ["-f", `id=${id}`, ...chunk.flatMap((file, n) => ["-f", `p${n}=${file}`])], true);
				if (!answer.err) continue;
				let body;
				try {
					body = JSON.parse(answer.out);
				} catch {
					body = undefined;
				}
				const errors = (body && body.errors) || [];
				const byField = new Map(errors.filter((e) => e.path && e.path[0]).map((e) => [e.path[0], e.message]));
				chunk.forEach((file, n) => {
					const error = byField.get(`f${n}`) || (body && body.data && body.data[`f${n}`] ? undefined : byField.size ? undefined : answer.err);
					if (error) refused.push([file, error]);
				});
			}
			return { refused };
		},
		async overview(number) {
			const answer = await graphql(OVERVIEW, [...here, "-F", `number=${number}`]);
			const node = parse(answer, (d) => d.repository.pullRequest);
			if (!node || !node.id) return { error: answer.err || "gh gave no pull request" };
			// The timeline past its first hundred items, each page asked for in turn
			let page = node.timelineItems;
			for (let pages = 0; page && page.pageInfo && page.pageInfo.hasNextPage && pages < MORE_PAGES; pages++) {
				page = parse(await graphql(MORE_TIMELINE, [...here, "-F", `number=${number}`, "-f", `after=${page.pageInfo.endCursor}`]), (d) => d.repository.pullRequest.timelineItems);
				if (!page) break;
				node.timelineItems.nodes.push(...page.nodes);
			}
			await earlierPages(node, "reviewThreads", MORE_OVERVIEW_THREADS, number);
			await moreChecks(node, number);
			for (const thread of (node.reviewThreads && node.reviewThreads.nodes) || []) await moreThreadComments(thread);
			remember(node);
			return { overview: overviewOf(node) };
		},
		async addComment(id, body) {
			const number = pullOf(id);
			return either(number && (() => rest("POST", `issues/${number}/comments`, ["-f", `body=${body}`])), () => graphql(ADD_COMMENT, ["-f", `id=${id}`, "-f", `body=${body}`]));
		},
		async markReady(id) {
			const answer = await graphql(MARK_READY, ["-f", `id=${id}`], true);
			return answer.err ? { error: answer.err } : {};
		},
		async submitReview(id, event, body) {
			const number = pullOf(id);
			return either(number && (() => rest("POST", `pulls/${number}/reviews`, ["-f", `event=${event}`, "-f", `body=${body || ""}`])), () =>
				graphql(SUBMIT_REVIEW, ["-f", `id=${id}`, "-f", `event=${event}`, "-f", `body=${body || ""}`]),
			);
		},
		async merge(id, method) {
			const number = pullOf(id);
			return either(number && (() => rest("PUT", `pulls/${number}/merge`, ["-f", `merge_method=${method.toLowerCase()}`])), () => graphql(MERGE, ["-f", `id=${id}`, "-f", `method=${method}`]));
		},
		// Merged past the branch's rules, as an admin can on GitHub; gh does
		// what the GraphQL merge can't
		async mergeAdmin(number, method) {
			const answer = await run("gh", ["pr", "merge", String(number), "--admin", `--${method.toLowerCase()}`, "-R", repo], dir);
			return answer.err ? { error: answer.err } : {};
		},
		async close(id) {
			const number = pullOf(id);
			return either(number && (() => rest("PATCH", `pulls/${number}`, ["-f", "state=closed"])), () => graphql(CLOSE, ["-f", `id=${id}`]));
		},
		// A branch already gone, as when the repository deletes one once it's
		// merged, counts as deleted
		async deleteBranch(refId) {
			const what = named.get(refId);
			const branch = what && what.kind === "branch" && what.branch;
			const { error } = await either(branch && (() => rest("DELETE", `git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`)), () => graphql(DELETE_BRANCH, ["-f", `id=${refId}`]));
			if (error && /Reference does not exist|Could not resolve to a node/i.test(error)) return {};
			return error ? { error } : {};
		},
		async rerunFailed(runId) {
			const answer = await run("gh", ["run", "rerun", String(runId), "--failed", "-R", repo], dir);
			return answer.err ? { error: answer.err } : {};
		},
		// Who can be asked: the people who can be assigned in the repository,
		// those GitHub suggests for this pull request first, and the owner's
		// teams when it's an organisation
		async reviewerChoices(number) {
			const [answer, teams] = await Promise.all([
				graphql(REVIEWER_CHOICES, [...here, "-F", `number=${number}`]),
				run("gh", ["api", `orgs/${owner}/teams`, "--paginate", "--jq", ".[].slug"], dir),
			]);
			const found = parse(answer, (d) => d.repository);
			if (!found) return { error: answer.err || "gh gave no reviewers" };
			const suggested = ((found.pullRequest && found.pullRequest.suggestedReviewers) || []).map((s) => s.reviewer && s.reviewer.login).filter(Boolean);
			const assignable = found.assignableUsers.nodes.map((u) => u.login);
			const users = [...new Set([...suggested, ...assignable])].map((login) => ({ login, suggested: suggested.includes(login) }));
			return { users, teams: teams.err ? [] : teams.out.split("\n").filter(Boolean) };
		},
		// Asked before the ones removed are taken off, so a window closing
		// part-way leaves one too many rather than none
		async setReviewers(number, { add = { users: [], teams: [] }, remove = { users: [], teams: [] } }) {
			const fields = ({ users, teams }) => [...users.flatMap((u) => ["-f", `reviewers[]=${u}`]), ...teams.flatMap((t) => ["-f", `team_reviewers[]=${t}`])];
			const endpoint = `repos/${repo}/pulls/${number}/requested_reviewers`;
			const any = ({ users, teams }) => users.length || teams.length;
			const send = (method, who) => run("gh", ["api", "-X", method, endpoint, ...fields(who)], dir);
			return addThenRemove({
				add: any(add) && (() => send("POST", add)),
				remove: any(remove) && (() => send("DELETE", remove)),
				took: (pull) => hasAll(pull.requested_reviewers, "login", add.users) && hasAll(pull.requested_teams, "slug", add.teams),
			});
		},
		async labelChoices() {
			const answer = await graphql(LABEL_CHOICES, here);
			const nodes = parse(answer, (d) => d.repository.labels.nodes);
			return nodes ? { labels: nodes.map((l) => ({ name: l.name, color: l.color, description: l.description || "" })) } : { error: answer.err || "gh gave no labels" };
		},
		async branchChoices(text = "") {
			const answer = await graphql(BRANCH_CHOICES, [...here, "-f", `q=${text}`]);
			const refs = parse(answer, (d) => d.repository.refs);
			return refs ? { branches: refs.nodes.map((r) => r.name), more: refs.pageInfo.hasNextPage } : { error: answer.err || "gh gave no branches" };
		},
		async setBase(id, branch) {
			const number = pullOf(id);
			return either(number && (() => rest("PATCH", `pulls/${number}`, ["-f", `base=${branch}`])), () => graphql(SET_BASE, ["-f", `id=${id}`, "-f", `base=${branch}`]));
		},
		async currentText(id) {
			const answer = await graphql(CURRENT_TEXT, ["-f", `id=${id}`]);
			const node = parse(answer, (d) => d.node);
			return node && typeof node.body === "string" ? { title: node.title, body: node.body } : { error: answer.err || "gh gave no text" };
		},
		async edit(id, { title, body }) {
			const number = pullOf(id);
			return either(number && (() => rest("PATCH", `pulls/${number}`, ["-f", `title=${title}`, "-f", `body=${body || ""}`])), () =>
				graphql(EDIT, ["-f", `id=${id}`, "-f", `title=${title}`, "-f", `body=${body || ""}`]),
			);
		},
		async enableAutoMerge(id, method) {
			const answer = await graphql(ENABLE_AUTO_MERGE, ["-f", `id=${id}`, "-f", `method=${method}`], true);
			return answer.err ? { error: answer.err } : {};
		},
		async disableAutoMerge(id) {
			const answer = await graphql(DISABLE_AUTO_MERGE, ["-f", `id=${id}`], true);
			return answer.err ? { error: answer.err } : {};
		},
		async updateBranch(id) {
			const number = pullOf(id);
			return either(number && (() => rest("PUT", `pulls/${number}/update-branch`)), () => graphql(UPDATE_BRANCH, ["-f", `id=${id}`]));
		},
		// The failed steps' lines, under a heading for each job and step, as
		// gh gives them: job, step and a timed line, split by tabs
		async failedLog(runId) {
			const answer = await run("gh", ["run", "view", String(runId), "--log-failed", "-R", repo], dir);
			if (answer.err) return { error: answer.err };
			return { log: tidyLog(answer.out) };
		},
		// GitHub Actions, asked for only once the Actions page opens: the runs
		// of a commit, else of a branch, newest first
		async actionRuns({ sha, branch }) {
			const which = sha ? `head_sha=${sha}` : `branch=${encodeURIComponent(branch || "")}`;
			const answer = await run("gh", ["api", `repos/${repo}/actions/runs?${which}&per_page=50`], dir);
			if (answer.err) return { error: answer.err };
			try {
				const listed = JSON.parse(answer.out);
				return { runs: listed.workflow_runs.map(actionRunOf), total: listed.total_count };
			} catch {
				return { error: "gh gave no runs" };
			}
		},
		async actionJobs(runId) {
			const answer = await run("gh", ["api", `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`], dir);
			if (answer.err) return { error: answer.err };
			try {
				const listed = JSON.parse(answer.out);
				return { jobs: listed.jobs.map(actionJobOf), total: listed.total_count };
			} catch {
				return { error: "gh gave no jobs" };
			}
		},
		// A job's whole log, each line led by its time; GitHub gives it once
		// the job has finished. gh refuses a log with colour codes in it
		// unless --allow-escape-sequences is passed
		async jobLog(jobId) {
			const answer = await run("gh", ["api", "--allow-escape-sequences", `repos/${repo}/actions/jobs/${jobId}/logs`], dir, { maxBuffer: JOB_LOG_BYTES });
			if (answer.err && /maxBuffer/i.test(String(answer.err))) return { error: `This job's log is over ${JOB_LOG_BYTES / 1024 / 1024} MB, too large to show here. Open on GitHub reads it in full.` };
			return answer.err ? { error: answer.err } : { log: answer.out };
		},
		async rerunRun(runId) {
			const answer = await run("gh", ["run", "rerun", String(runId), "-R", repo], dir);
			return answer.err ? { error: answer.err } : {};
		},
		async cancelRun(runId) {
			const answer = await run("gh", ["run", "cancel", String(runId), "-R", repo], dir);
			return answer.err ? { error: answer.err } : {};
		},
		async editComment(id, body) {
			const { db, folder, review } = commentKind(named.get(id), id);
			const viaGraphql = () => graphql(review ? EDIT_REVIEW_COMMENT : EDIT_COMMENT, ["-f", `id=${id}`, "-f", `body=${body}`]);
			const viaRest = async () => {
				const answer = await rest("PATCH", `${folder}/comments/${db}`, ["-f", `body=${body}`]);
				// REST finds no comment in your pending review; GraphQL does
				return answer.err && /\(HTTP 404\)/.test(answer.err) ? viaGraphql() : answer;
			};
			return either(db && viaRest, viaGraphql);
		},
		async deleteComment(id) {
			const { db, folder, review } = commentKind(named.get(id), id);
			const viaGraphql = async () => {
				const answer = await graphql(review ? DELETE_REVIEW_COMMENT : DELETE_COMMENT, ["-f", `id=${id}`]);
				// GitHub has no comment by this id: it's already deleted
				return answer.err && answer.err.includes(`Could not resolve to a node with the global id of '${id}'`) ? { ...answer, err: undefined } : answer;
			};
			const viaRest = async () => {
				const answer = await rest("DELETE", `${folder}/comments/${db}`);
				// REST's 404 doesn't say what wasn't found; GraphQL's answer does
				return answer.err && /\(HTTP 404\)/.test(answer.err) ? viaGraphql() : answer;
			};
			return either(db && viaRest, viaGraphql);
		},
		// Over REST, taking one off is finding your reaction of that kind
		// and deleting it by its id
		async react(id, content, on) {
			const where = reactionsPath(id);
			const kind = REST_REACTIONS[content];
			const viaRest =
				where &&
				kind &&
				(async () => {
					if (on) return rest("POST", where, ["-f", `content=${kind}`]);
					const listed = await run("gh", ["api", `repos/${repo}/${where}?content=${encodeURIComponent(kind)}&per_page=100`], dir);
					if (listed.err) return listed;
					let reactions;
					try {
						reactions = JSON.parse(listed.out);
					} catch {
						return { err: "gh gave no reactions" };
					}
					const login = await myLogin();
					const mine = (reactions || []).find((r) => r && r.user && r.user.login === login);
					return mine ? rest("DELETE", `${where}/${mine.id}`) : { out: "" };
				});
			const only = !where;
			return either(viaRest, () => graphql(on ? ADD_REACTION : REMOVE_REACTION, ["-f", `id=${id}`, "-f", `content=${content}`], only && named.get(id) && named.get(id).kind === "review"));
		},
		async convertToDraft(id) {
			const answer = await graphql(CONVERT_TO_DRAFT, ["-f", `id=${id}`], true);
			return answer.err ? { error: answer.err } : {};
		},
		async reopen(id) {
			const number = pullOf(id);
			return either(number && (() => rest("PATCH", `pulls/${number}`, ["-f", "state=open"])), () => graphql(REOPEN, ["-f", `id=${id}`]));
		},
		async minimize(id, reason) {
			const answer = await graphql(MINIMIZE, ["-f", `id=${id}`, "-f", `reason=${reason}`], true);
			return answer.err ? { error: answer.err } : {};
		},
		async unminimize(id) {
			const answer = await graphql(UNMINIMIZE, ["-f", `id=${id}`], true);
			return answer.err ? { error: answer.err } : {};
		},
		async repositoryId() {
			const answer = await run("gh", ["api", `repos/${repo}`, "--jq", ".id"], dir);
			const id = Number(String(answer.out || "").trim());
			return answer.err || !id ? { error: answer.err || "gh gave no repository number" } : { id };
		},
		async replyToThread(id, body) {
			const what = named.get(id);
			const thread = what && what.kind === "thread" && what;
			return either(thread && (() => rest("POST", `pulls/${thread.number}/comments/${thread.db}/replies`, ["-f", `body=${body}`])), () =>
				graphql(REPLY_TO_THREAD, ["-f", `id=${id}`, "-f", `body=${body}`]),
			);
		},
		async resolveThread(id, on) {
			const answer = await graphql(on ? RESOLVE_THREAD : UNRESOLVE_THREAD, ["-f", `id=${id}`], true);
			return answer.err ? { error: answer.err } : {};
		},
		async dismissReview(id, message) {
			const what = named.get(id);
			const review = what && what.kind === "review" && what;
			return either(review && (() => rest("PUT", `pulls/${review.number}/reviews/${review.db}/dismissals`, ["-f", `message=${message}`, "-f", "event=DISMISS"])), () =>
				graphql(DISMISS_REVIEW, ["-f", `id=${id}`, "-f", `message=${message}`]),
			);
		},
		async assigneeChoices() {
			const answer = await graphql(ASSIGNEE_CHOICES, here);
			const nodes = parse(answer, (d) => d.repository.assignableUsers.nodes);
			return nodes ? { users: nodes.map((u) => ({ login: u.login, name: u.name || "" })) } : { error: answer.err || "gh gave no people" };
		},
		async mentionChoices(q) {
			const answer = await graphql(MENTION_CHOICES, [...here, "-f", `q=${q}`]);
			const nodes = parse(answer, (d) => d.repository.assignableUsers.nodes);
			return nodes ? { users: nodes.map((u) => ({ login: u.login, name: u.name || "", avatar: u.avatarUrl || "" })) } : { error: answer.err || "gh gave no people" };
		},
		async profile(login) {
			const answer = await graphql(PROFILE, ["-f", `login=${login}`]);
			const user = parse(answer, (d) => d.user);
			return user ? { login: user.login, name: user.name || "", avatar: user.avatarUrl || "", bio: user.bio || "", company: user.company || "", location: user.location || "" } : { error: answer.err || "gh gave no one" };
		},
		async setAssignees(number, { add = [], remove = [] }) {
			const endpoint = `repos/${repo}/issues/${number}/assignees`;
			const send = (method, who) => run("gh", ["api", "-X", method, endpoint, ...who.flatMap((u) => ["-f", `assignees[]=${u}`])], dir);
			return addThenRemove({
				add: add.length && (() => send("POST", add)),
				remove: remove.length && (() => send("DELETE", remove)),
				took: (issue) => hasAll(issue.assignees, "login", add),
			});
		},
		async setLabels(number, { add = [], remove = [] }) {
			const endpoint = `repos/${repo}/issues/${number}/labels`;
			const added = add.length ? await run("gh", ["api", "-X", "POST", endpoint, ...add.flatMap((n) => ["-f", `labels[]=${n}`])], dir) : {};
			if (added.err) return { error: added.err };
			for (const name of remove) {
				const { err } = await run("gh", ["api", "-X", "DELETE", `${endpoint}/${encodeURIComponent(name)}`], dir);
				// Already taken off
				if (err && !/HTTP 404/.test(err)) return { error: err };
			}
			return {};
		},
	};
}

// Whether a list GitHub answered with has every name, whatever the case; true
// when the answer has no list
const hasAll = (nodes, key, names) => {
	if (!nodes) return true;
	const there = new Set(nodes.map((n) => String(n && n[key]).toLowerCase()));
	return names.every((name) => there.has(name.toLowerCase()));
};

// A list changed by adding first and removing after. GitHub takes only so
// many of each (one, on some plans), so an add it refused as not valid, or
// answered without, is sent again once the removed ones have made room.
async function addThenRemove({ add, remove, took }) {
	const added = add ? await add() : {};
	if (added.err && !(remove && /HTTP 422/.test(added.err))) return { error: added.err };
	if (!remove) return {};
	const removed = await remove();
	if (removed.err) return { error: removed.err };
	if (!add) return {};
	let all = !added.err;
	try {
		if (all) all = took(JSON.parse(added.out));
	} catch {}
	if (all) return {};
	const again = await add();
	return again.err ? { error: again.err } : {};
}

// A GitHub Actions run, job and step as the Actions page shows them
const actionRunOf = (r) => ({
	id: r.id,
	name: r.name || "",
	title: r.display_title || "",
	status: r.status || "",
	conclusion: r.conclusion || "",
	event: r.event || "",
	branch: r.head_branch || "",
	sha: r.head_sha || "",
	attempt: r.run_attempt || 1,
	url: r.html_url || "",
	createdAt: r.created_at || "",
	startedAt: r.run_started_at || r.created_at || "",
	updatedAt: r.updated_at || "",
	actor: (r.triggering_actor && r.triggering_actor.login) || (r.actor && r.actor.login) || "",
});
const actionJobOf = (j) => ({
	id: j.id,
	name: j.name || "",
	status: j.status || "",
	conclusion: j.conclusion || "",
	startedAt: j.started_at || "",
	completedAt: j.completed_at || "",
	url: j.html_url || "",
	steps: (j.steps || []).map((s) => ({ number: s.number, name: s.name || "", status: s.status || "", conclusion: s.conclusion || "", startedAt: s.started_at || "", completedAt: s.completed_at || "" })),
});

// A log as `gh run view --log-failed` gives it, each line "job<TAB>step<TAB>time
// text", as a heading for each job and step with its lines under it, without
// the times
function tidyLog(out) {
	const lines = [];
	let heading;
	for (const line of String(out || "").split("\n")) {
		const [job, step, ...rest] = line.split("\t");
		if (!rest.length) {
			if (line.trim()) lines.push(line);
			continue;
		}
		const now = `${job} › ${step}`;
		if (now !== heading) {
			if (heading) lines.push("");
			lines.push(`── ${now} ──`);
			heading = now;
		}
		lines.push(rest.join("\t").replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""));
	}
	return lines.join("\n");
}

// Who did something on the timeline, and the reactions under a comment
const ACTOR = "actor { login avatarUrl }";
const REACTIONS = `viewerCanReact reactionGroups { content viewerHasReacted reactors(first: ${REACTORS_NAMED}) { totalCount nodes { ... on Actor { login } } } }`;
// Every kind of item GitHub's own timeline shows, with what its row says
// What a deployment's row shows: where to, by whom, when, and how its latest
// status went, with the address it went to and its log
const DEPLOYMENT = "environment createdAt creator { login } latestStatus { state environmentUrl logUrl createdAt }";
const TIMELINE_NODES = `nodes {
  __typename
  ... on PullRequestCommit { commit { oid abbreviatedOid messageHeadline committedDate url authors(first: 3) { nodes { name email avatarUrl user { login avatarUrl } } } signature { isValid } statusCheckRollup { state } } }
  ... on IssueComment { id databaseId url body bodyHTML createdAt lastEditedAt authorAssociation viewerCanUpdate viewerCanDelete isMinimized minimizedReason viewerCanMinimize author { login avatarUrl } ${REACTIONS} }
  ... on PullRequestReview { id databaseId url state body bodyHTML submittedAt createdAt lastEditedAt authorAssociation isMinimized minimizedReason viewerCanMinimize author { login avatarUrl } ${REACTIONS} comments(first: 30) { totalCount nodes { id databaseId url path body bodyHTML diffHunk createdAt viewerCanUpdate viewerCanDelete isMinimized minimizedReason viewerCanMinimize author { login avatarUrl } } } }
  ... on LabeledEvent { createdAt ${ACTOR} label { name color } }
  ... on UnlabeledEvent { createdAt ${ACTOR} label { name color } }
  ... on AssignedEvent { createdAt ${ACTOR} assignee { ... on User { login } ... on Bot { login } } }
  ... on UnassignedEvent { createdAt ${ACTOR} assignee { ... on User { login } ... on Bot { login } } }
  ... on ReviewRequestedEvent { createdAt ${ACTOR} requestedReviewer { ... on User { login } ... on Team { name } ... on Bot { login } } }
  ... on ReviewRequestRemovedEvent { createdAt ${ACTOR} requestedReviewer { ... on User { login } ... on Team { name } ... on Bot { login } } }
  ... on ReviewDismissedEvent { createdAt ${ACTOR} dismissalMessage review { author { login } } }
  ... on HeadRefForcePushedEvent { createdAt ${ACTOR} beforeCommit { abbreviatedOid } afterCommit { abbreviatedOid } }
  ... on BaseRefForcePushedEvent { createdAt ${ACTOR} beforeCommit { abbreviatedOid } afterCommit { abbreviatedOid } }
  ... on HeadRefDeletedEvent { createdAt ${ACTOR} headRefName }
  ... on HeadRefRestoredEvent { createdAt ${ACTOR} }
  ... on BaseRefChangedEvent { createdAt ${ACTOR} previousRefName currentRefName }
  ... on RenamedTitleEvent { createdAt ${ACTOR} previousTitle currentTitle }
  ... on MergedEvent { createdAt ${ACTOR} mergeRefName commit { abbreviatedOid url } }
  ... on ClosedEvent { createdAt ${ACTOR} }
  ... on ReopenedEvent { createdAt ${ACTOR} }
  ... on ReadyForReviewEvent { createdAt ${ACTOR} }
  ... on ConvertToDraftEvent { createdAt ${ACTOR} }
  ... on AutoMergeEnabledEvent { createdAt ${ACTOR} }
  ... on AutoMergeDisabledEvent { createdAt ${ACTOR} }
  ... on AddedToMergeQueueEvent { createdAt ${ACTOR} }
  ... on RemovedFromMergeQueueEvent { createdAt ${ACTOR} }
  ... on MilestonedEvent { createdAt ${ACTOR} milestoneTitle }
  ... on DemilestonedEvent { createdAt ${ACTOR} milestoneTitle }
  ... on LockedEvent { createdAt ${ACTOR} }
  ... on UnlockedEvent { createdAt ${ACTOR} }
  ... on CommentDeletedEvent { createdAt ${ACTOR} }
  ... on DeployedEvent { createdAt ${ACTOR} deployment { ${DEPLOYMENT} } }
  ... on CrossReferencedEvent { createdAt ${ACTOR} willCloseTarget source { ... on Issue { number title url } ... on PullRequest { number title url } } }
  ... on ReferencedEvent { createdAt ${ACTOR} commit { abbreviatedOid url messageHeadline } }
  ... on PullRequestRevisionMarker { createdAt lastSeenCommit { oid abbreviatedOid } }
}`;
const TIMELINE = `timelineItems(first: 100, after: $after) { pageInfo { hasNextPage endCursor } ${TIMELINE_NODES} }`;
// The next page of a pull request's timeline, for one with more than 100 items
const MORE_TIMELINE = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${TIMELINE} } }
}`;
// Its review threads' states, the newest hundred; past them, a page at a
// time back to the oldest
const THREAD_COMMENT_NODES =
	"totalCount pageInfo { hasNextPage endCursor } nodes { id databaseId url path body bodyHTML diffHunk createdAt lastEditedAt authorAssociation viewerCanUpdate viewerCanDelete isMinimized minimizedReason viewerCanMinimize author { login avatarUrl } pullRequestReview { state } }";
const OVERVIEW_THREADS = `reviewThreads(last: 100, before: $before) { pageInfo { hasPreviousPage startCursor } nodes { id isResolved isOutdated viewerCanResolve viewerCanUnresolve viewerCanReply line startLine diffSide resolvedBy { login } comments(first: 100) { ${THREAD_COMMENT_NODES} } } }`;
// A review thread's comments past its first hundred
const MORE_THREAD_COMMENTS = `query($id: ID!, $after: String) {
  node(id: $id) { ... on PullRequestReviewThread { comments(first: 100, after: $after) { ${THREAD_COMMENT_NODES} } } }
}`;
const MORE_OVERVIEW_THREADS = `query($owner: String!, $name: String!, $number: Int!, $before: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${OVERVIEW_THREADS} } }
}`;
// Its head commit's checks, a hundred at a time
const CHECK_NODES = `totalCount pageInfo { hasNextPage endCursor } nodes {
        __typename
        ... on CheckRun { name conclusion status detailsUrl title summary checkSuite { app { slug } workflowRun { databaseId } } }
        ... on StatusContext { context state targetUrl description }
      }`;
// Its head commit's checks past the first hundred
const MORE_CHECKS = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100, after: $after) { ${CHECK_NODES} } } } } } } }
}`;
// One pull request's overview page: its description, checks, reviewers,
// labels, assignees, milestone and timeline
const OVERVIEW = `query($owner: String!, $name: String!, $number: Int!, $after: String, $before: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id number title url state isDraft createdAt mergedAt closedAt mergeable mergeStateStatus reviewDecision baseRefName headRefName headRefOid body bodyHTML viewerCanMergeAsAdmin
      viewerCanUpdate viewerCanUpdateBranch viewerCanEnableAutoMerge viewerCanDisableAutoMerge
      autoMergeRequest { mergeMethod enabledBy { login } }
      additions deletions changedFiles
      commitCount: commits { totalCount }
      assignees(first: 10) { nodes { login avatarUrl } }
      closingIssuesReferences(first: 10) { nodes { number title url state stateReason repository { nameWithOwner } } }
      ${REACTIONS}
      milestone { title url }
      ${TIMELINE}
      headRef { id }
      headRepository { nameWithOwner }
      ${OVERVIEW_THREADS}
      baseRepository { squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed viewerPermission }
      author { login avatarUrl }
      labels(first: 20) { nodes { name color } }
      latestReviews(first: 20) { nodes { id databaseId author { login avatarUrl } state submittedAt } }
      latestOpinionatedReviews(first: 20) { nodes { id databaseId author { login avatarUrl } state submittedAt } }
      reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login avatarUrl } ... on Team { name slug } } } }
      commits(last: 1) { nodes { commit { deployments(last: 20) { nodes { ${DEPLOYMENT} } } statusCheckRollup { state contexts(first: 100) { ${CHECK_NODES} } } } } }
    }
  }
}`;
const ADD_COMMENT = "mutation($id: ID!, $body: String!) { addComment(input: { subjectId: $id, body: $body }) { subject { id } } }";
const MARK_READY = "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { id } } }";
const SUBMIT_REVIEW =
	"mutation($id: ID!, $event: PullRequestReviewEvent!, $body: String!) { addPullRequestReview(input: { pullRequestId: $id, event: $event, body: $body }) { pullRequestReview { id } } }";
const MERGE = "mutation($id: ID!, $method: PullRequestMergeMethod!) { mergePullRequest(input: { pullRequestId: $id, mergeMethod: $method }) { pullRequest { id } } }";
const CLOSE = "mutation($id: ID!) { closePullRequest(input: { pullRequestId: $id }) { pullRequest { id } } }";
const DELETE_BRANCH = "mutation($id: ID!) { deleteRef(input: { refId: $id }) { clientMutationId } }";
const EDIT = "mutation($id: ID!, $title: String!, $body: String!) { updatePullRequest(input: { pullRequestId: $id, title: $title, body: $body }) { pullRequest { id } } }";
const SET_BASE = "mutation($id: ID!, $base: String!) { updatePullRequest(input: { pullRequestId: $id, baseRefName: $base }) { pullRequest { id } } }";
const ENABLE_AUTO_MERGE =
	"mutation($id: ID!, $method: PullRequestMergeMethod!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method }) { pullRequest { id } } }";
const DISABLE_AUTO_MERGE = "mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { id } } }";
const UPDATE_BRANCH = "mutation($id: ID!) { updatePullRequestBranch(input: { pullRequestId: $id, updateMethod: MERGE }) { pullRequest { id } } }";
const EDIT_COMMENT = "mutation($id: ID!, $body: String!) { updateIssueComment(input: { id: $id, body: $body }) { issueComment { id } } }";
const DELETE_COMMENT = "mutation($id: ID!) { deleteIssueComment(input: { id: $id }) { clientMutationId } }";
const EDIT_REVIEW_COMMENT = "mutation($id: ID!, $body: String!) { updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) { pullRequestReviewComment { id } } }";
const DELETE_REVIEW_COMMENT = "mutation($id: ID!) { deletePullRequestReviewComment(input: { id: $id }) { clientMutationId } }";

function commentKind(what, id) {
	const review = what ? what.kind === "reviewComment" : /^PRRC_/.test(String(id));
	return { review, folder: review ? "pulls" : "issues", db: what && (what.kind === "issueComment" || what.kind === "reviewComment") && what.db };
}
const ADD_REACTION = "mutation($id: ID!, $content: ReactionContent!) { addReaction(input: { subjectId: $id, content: $content }) { reaction { content } } }";
const REMOVE_REACTION = "mutation($id: ID!, $content: ReactionContent!) { removeReaction(input: { subjectId: $id, content: $content }) { reaction { content } } }";
const CONVERT_TO_DRAFT = "mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { id } } }";
const REOPEN = "mutation($id: ID!) { reopenPullRequest(input: { pullRequestId: $id }) { pullRequest { id } } }";
const MINIMIZE = "mutation($id: ID!, $reason: ReportedContentClassifiers!) { minimizeComment(input: { subjectId: $id, classifier: $reason }) { minimizedComment { isMinimized } } }";
const REPLY_TO_THREAD = "mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { id } } }";
const RESOLVE_THREAD = "mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }";
const UNRESOLVE_THREAD = "mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }";
const UNMINIMIZE = "mutation($id: ID!) { unminimizeComment(input: { subjectId: $id }) { unminimizedComment { isMinimized } } }";
const DISMISS_REVIEW = "mutation($id: ID!, $message: String!) { dismissPullRequestReview(input: { pullRequestReviewId: $id, message: $message }) { pullRequestReview { state } } }";
// Who can be assigned in the repository
const ASSIGNEE_CHOICES = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { assignableUsers(first: 100) { nodes { login name } } }
}`;
// Who can be mentioned in the repository, by what was typed after @
const MENTION_CHOICES = `query($owner: String!, $name: String!, $q: String!) {
  repository(owner: $owner, name: $name) { assignableUsers(first: 10, query: $q) { nodes { login name avatarUrl } } }
}`;
// What the card on a person's avatar shows of them
const PROFILE = `query($login: String!) {
  user(login: $login) { login name avatarUrl bio company location }
}`;
// A pull request's, a conversation comment's or a review comment's text,
// your pending review's comments too
const CURRENT_TEXT = `query($id: ID!) {
  node(id: $id) { ... on PullRequest { title body } ... on IssueComment { body } ... on PullRequestReviewComment { body } }
}`;
// Who a pull request's reviewers can be picked from, and the labels a
// repository has
const REVIEWER_CHOICES = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    assignableUsers(first: 100) { nodes { login } }
    pullRequest(number: $number) { suggestedReviewers { reviewer { login } } }
  }
}`;
const LABEL_CHOICES = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { labels(first: 100) { nodes { name color description } } }
}`;
// The branches a pull request can merge into, the latest committed to first
const BRANCH_CHOICES = `query($owner: String!, $name: String!, $q: String!) {
  repository(owner: $owner, name: $name) { refs(refPrefix: "refs/heads/", query: $q, first: 100, orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) { pageInfo { hasNextPage } nodes { name } } }
}`;
// What a check's state is, as its row says it when opened
const CONCLUSIONS = { pass: "Succeeded", fail: "Failed", pending: "In progress", skipped: "Skipped" };
// A check's summary is cut to this many characters
const SUMMARY_KEPT = 600;
// GitHub's merge methods, in the order its Merge button offers them
const MERGE_METHODS = [
	["SQUASH", "squashMergeAllowed"],
	["MERGE", "mergeCommitAllowed"],
	["REBASE", "rebaseMergeAllowed"],
];

// A check's state as one word: pass, fail, pending or skipped. A cancelled,
// timed out or unstarted check failed, as GitHub counts it
function checkState(node) {
	if (node.__typename === "StatusContext") return { SUCCESS: "pass", FAILURE: "fail", ERROR: "fail" }[node.state] || "pending";
	if (node.status !== "COMPLETED") return "pending";
	return { SUCCESS: "pass", NEUTRAL: "pass", SKIPPED: "skipped" }[node.conclusion] || "fail";
}

// A deployment's latest status as one word: success, failure, pending or
// inactive, as GitHub's environments list marks it
const DEPLOYMENT_STATES = { SUCCESS: "success", ACTIVE: "success", FAILURE: "failure", ERROR: "failure", INACTIVE: "inactive", DESTROYED: "inactive", ABANDONED: "inactive" };
function deploymentOf(d) {
	const status = d.latestStatus || {};
	return {
		environment: d.environment || "",
		state: DEPLOYMENT_STATES[status.state] || "pending",
		url: status.environmentUrl || "",
		log: status.logUrl || "",
		at: status.createdAt || d.createdAt || "",
		by: (d.creator && d.creator.login) || "",
	};
}

// Each environment's latest deployment, newest first: the head commit's
// deployments and those its timeline says it had
function deploymentsOf(node, timeline) {
	const head = node.commits && node.commits.nodes[0] && node.commits.nodes[0].commit.deployments;
	const all = [...((head && head.nodes) || []).map(deploymentOf), ...timeline.filter((i) => i.deployment).map((i) => i.deployment)];
	const latest = new Map();
	for (const d of all) {
		if (!d.environment) continue;
		const seen = latest.get(d.environment);
		if (!seen || Date.parse(d.at) > Date.parse(seen.at)) latest.set(d.environment, d);
	}
	return [...latest.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

// Each reviewer's review as GitHub counts it: a comment never replaces an
// approval or a request for changes, so where the latest opinionated review
// still approves or asks for changes it stands; otherwise the latest review
function reviewersOf(latest, opinionated) {
	const login = (r) => (r.author && r.author.login) || "ghost";
	const standing = new Map(((opinionated && opinionated.nodes) || []).filter((r) => r && (r.state === "APPROVED" || r.state === "CHANGES_REQUESTED")).map((r) => [login(r), r]));
	const rows = ((latest && latest.nodes) || []).filter(Boolean).map((r) => standing.get(login(r)) || r);
	for (const [who, r] of standing) if (!rows.some((row) => login(row) === who)) rows.push(r);
	return rows;
}

// GitHub's answer as the overview page draws it
function overviewOf(node) {
	const rollup = node.commits && node.commits.nodes[0] && node.commits.nodes[0].commit.statusCheckRollup;
	// Its timeline as GitHub's page shows it, oldest first; without one, its
	// conversation comments alone
	const timeline = node.timelineItems ? node.timelineItems.nodes.map(timelineItem).filter(Boolean) : (node.comments ? node.comments.nodes : []).map(commentOf);
	markThreads(timeline, node.reviewThreads);
	const reviewed = reviewersOf(node.latestReviews, node.latestOpinionatedReviews).map((r) => ({
		login: (r.author && r.author.login) || "ghost",
		avatar: r.author && r.author.avatarUrl,
		state: r.state,
		...(r.id ? { reviewId: r.id } : {}),
	}));
	const requested = (node.reviewRequests ? node.reviewRequests.nodes : [])
		.map((r) => r.requestedReviewer || {})
		.map((r) => ({ login: r.login || r.name, avatar: r.avatarUrl, state: "REQUESTED", ...(r.slug ? { team: r.slug } : {}) }))
		.filter((r) => r.login);
	// Asked again after reviewing: waiting to review, as on GitHub, with the
	// earlier review kept as what they said before
	const asked = new Map(requested.filter((r) => !r.team).map((r) => [r.login, r]));
	const reviewers = [
		...reviewed.map((r) => (asked.has(r.login) ? { ...r, avatar: r.avatar || asked.get(r.login).avatar, state: "REQUESTED", previous: r.state } : r)),
		...requested.filter((r) => r.team || !reviewed.some((d) => d.login === r.login)),
	];
	return {
		id: node.id,
		number: node.number,
		title: node.title,
		url: node.url,
		state: node.isDraft && node.state === "OPEN" ? "DRAFT" : node.state,
		conflict: node.mergeable === "CONFLICTING",
		created: node.createdAt,
		merged: node.mergedAt,
		closed: node.closedAt,
		// What its merge box shows: checks, review, GitHub's own merge state,
		// the methods the repository allows, and whether its branch is still there
		checksState: (rollup && rollup.state) || "",
		reviewDecision: node.reviewDecision || "",
		mergeState: node.mergeStateStatus || "",
		methods: MERGE_METHODS.filter(([, field]) => !node.baseRepository || node.baseRepository[field] !== false).map(([method]) => method),
		headRefId: (node.headRef && node.headRef.id) || "",
		canAdmin: !!node.viewerCanMergeAsAdmin,
		isAdmin: !!node.baseRepository && node.baseRepository.viewerPermission === "ADMIN",
		author: (node.author && node.author.login) || "ghost",
		avatar: node.author && node.author.avatarUrl,
		base: node.baseRefName,
		head: node.headRefName,
		fork: !!(node.headRepository && node.url && !node.url.toLowerCase().includes(`/${String(node.headRepository.nameWithOwner).toLowerCase()}/`)),
		bodyHtml: node.bodyHTML || "",
		body: node.body || "",
		// What you can change: its title and description, its branch brought
		// up to date with the base, and whether it merges by itself
		canEdit: !!node.viewerCanUpdate,
		canUpdateBranch: !!node.viewerCanUpdateBranch,
		canAutoMerge: !!node.viewerCanEnableAutoMerge,
		canStopAutoMerge: !!node.viewerCanDisableAutoMerge,
		// Who can write to the repository can dismiss a review
		canDismiss: !!node.baseRepository && ["WRITE", "MAINTAIN", "ADMIN"].includes(node.baseRepository.viewerPermission),
		autoMerge: node.autoMergeRequest ? { by: (node.autoMergeRequest.enabledBy && node.autoMergeRequest.enabledBy.login) || "someone", method: node.autoMergeRequest.mergeMethod } : undefined,
		labels: (node.labels ? node.labels.nodes : []).map((l) => ({ name: l.name, color: l.color })),
		reviewers,
		// Each check with what its row says when opened, and its GitHub
		// Actions run when it's one, whose failed jobs can be run again
		checks: ((rollup && rollup.contexts && rollup.contexts.nodes) || []).map((c) => {
			const state = checkState(c);
			const actions = c.checkSuite && c.checkSuite.app && c.checkSuite.app.slug === "github-actions" && c.checkSuite.workflowRun;
			return {
				name: c.name || c.context,
				state,
				url: c.detailsUrl || c.targetUrl || "",
				conclusion: CONCLUSIONS[state],
				title: c.title || c.description || "",
				summary: (c.summary || "").slice(0, SUMMARY_KEPT),
				runId: (actions && actions.databaseId) || undefined,
			};
		}),
		// Checks past the ones asked for, which only GitHub's page lists
		checksMore: Math.max(0, ((rollup && rollup.contexts && rollup.contexts.totalCount) || 0) - ((rollup && rollup.contexts && rollup.contexts.nodes) || []).length),
		headOid: node.headRefOid || "",
		commitCount: node.commitCount ? node.commitCount.totalCount : undefined,
		changedFiles: node.changedFiles,
		additions: node.additions,
		deletions: node.deletions,
		assignees: (node.assignees ? node.assignees.nodes : []).map((a) => ({ login: a.login, avatar: a.avatarUrl })),
		milestone: node.milestone ? { title: node.milestone.title, url: node.milestone.url } : undefined,
		// The issues it closes once merged, as GitHub's Development section lists them
		linkedIssues: (node.closingIssuesReferences ? node.closingIssuesReferences.nodes : []).map((i) => ({
			number: i.number,
			title: i.title,
			url: i.url,
			state: i.state === "CLOSED" ? (i.stateReason === "NOT_PLANNED" ? "not planned" : "closed") : "open",
			repo: i.repository && i.repository.nameWithOwner,
		})),
		// Reactions under its description, and whether you can add one
		canReact: !!node.viewerCanReact,
		reactions: reactionsOf(node),
		timeline,
		deployments: deploymentsOf(node, timeline),
		comments: timeline.filter((i) => i.kind === "comment"),
	};
}

// The reactions given, each with how many and whether one is yours
const reactionsOf = (c) => reactionsFrom(c.reactionGroups);

// A conversation or review comment as the overview draws it
const commentOf = (c) => ({
	kind: "comment",
	id: c.id,
	url: c.url,
	author: (c.author && c.author.login) || "ghost",
	avatar: c.author && c.author.avatarUrl,
	association: c.authorAssociation && c.authorAssociation !== "NONE" ? c.authorAssociation : undefined,
	edited: !!c.lastEditedAt,
	body: c.body,
	bodyHtml: c.bodyHTML,
	at: c.createdAt,
	reactions: reactionsOf(c),
	// What you can do to it: change or delete it, and react to it
	canEdit: !!c.viewerCanUpdate,
	canDelete: !!c.viewerCanDelete,
	canReact: !!c.viewerCanReact,
	// Hidden, and why, as GitHub words it; and whether you can hide or show it
	canMinimize: !!c.viewerCanMinimize,
	...(c.isMinimized ? { minimized: String(c.minimizedReason || "hidden").toLowerCase().replace(/_|-/g, " ") } : {}),
	...(c.path ? { path: c.path } : {}),
	...(c.diffHunk ? { hunk: c.diffHunk } : {}),
});

// Each review comment marked with its conversation's state, as GitHub folds
// a resolved or outdated one: resolved and by whom, or outdated. Each also
// names its conversation, as thread; the first comment of one carries what
// the conversation is, as conversation: its lines, side, and whether you can
// reply, resolve or unresolve it
function markThreads(timeline, threads) {
	const states = new Map();
	for (const t of (threads && threads.nodes) || []) {
		if (!t) continue;
		const state = { ...(t.isResolved ? { resolved: true, resolvedBy: (t.resolvedBy && t.resolvedBy.login) || "" } : {}), ...(t.isOutdated ? { outdated: true } : {}) };
		const nodes = ((t.comments && t.comments.nodes) || []).filter((c) => c && c.id);
		const replies = nodes.slice(1).map((c) => ({ ...commentOf(c), ...state, ...(t.id ? { thread: t.id } : {}), ...(c.pullRequestReview && c.pullRequestReview.state === "PENDING" ? { pending: true } : {}) }));
		nodes.forEach(({ id }, i) => {
			const marks = { ...state, ...(t.id ? { thread: t.id } : {}), ...(i === 0 && t.id ? { replies } : {}) };
			if (i === 0 && t.id)
				marks.conversation = {
					id: t.id,
					line: t.line || 0,
					start: t.startLine || t.line || 0,
					side: t.diffSide === "LEFT" ? "left" : "right",
					canReply: !!t.viewerCanReply,
					canResolve: !!t.viewerCanResolve,
					canUnresolve: !!t.viewerCanUnresolve,
					more: Math.max(0, ((t.comments && t.comments.totalCount) || 0) - nodes.length),
				};
			states.set(id, marks);
		});
	}
	for (const item of timeline) {
		if (item.kind !== "review") continue;
		for (const c of item.comments) if (states.has(c.id)) Object.assign(c, states.get(c.id));
	}
}

// What a commit's checks came to, in the words the page's colours use
const ROLLUP = { SUCCESS: "pass", FAILURE: "fail", ERROR: "fail", PENDING: "pending", EXPECTED: "pending" };

// One item of GitHub's timeline as the overview draws it, or undefined for a
// kind it doesn't show: a commit, a comment, a review with its comments, the
// mark of where you last looked, or an event with who did it and when
function timelineItem(n) {
	if (!n || !n.__typename) return undefined;
	const type = n.__typename;
	if (type === "PullRequestCommit") {
		const c = n.commit;
		// A commit author whose email isn't on a GitHub account has no user, and
		// shows the avatar GitHub draws for the email, with the commit's name
		const authors = ((c.authors && c.authors.nodes) || []).map((a) =>
			a.user ? { login: a.user.login, avatar: a.user.avatarUrl || a.avatarUrl } : { login: a.name, avatar: a.avatarUrl, git: true, name: a.name, email: a.email || "" },
		);
		return {
			kind: "commit",
			oid: c.oid,
			short: c.abbreviatedOid || c.oid.slice(0, 7),
			headline: c.messageHeadline,
			url: c.url,
			at: c.committedDate,
			authors,
			verified: !!(c.signature && c.signature.isValid),
			checks: (c.statusCheckRollup && ROLLUP[c.statusCheckRollup.state]) || "",
		};
	}
	if (type === "IssueComment") return commentOf(n);
	if (type === "PullRequestReview") {
		const comments = (n.comments && n.comments.nodes) || [];
		return {
			...commentOf(n),
			kind: "review",
			state: n.state,
			at: n.submittedAt || n.createdAt,
			comments: comments.map(commentOf),
			more: Math.max(0, ((n.comments && n.comments.totalCount) || 0) - comments.length),
		};
	}
	if (type === "PullRequestRevisionMarker") return { kind: "marker", at: n.createdAt, since: n.lastSeenCommit ? n.lastSeenCommit.oid : "" };
	const actor = n.actor || {};
	const event = { kind: "event", event: type, at: n.createdAt, actor: actor.login || "ghost", avatar: actor.avatarUrl };
	const who = (r) => (r ? r.login || r.name : "") || "someone";
	switch (type) {
		case "LabeledEvent":
		case "UnlabeledEvent":
			return { ...event, label: n.label ? { name: n.label.name, color: n.label.color } : { name: "a label", color: "888888" } };
		case "AssignedEvent":
		case "UnassignedEvent":
			return { ...event, target: who(n.assignee) };
		case "ReviewRequestedEvent":
		case "ReviewRequestRemovedEvent":
			return { ...event, target: who(n.requestedReviewer) };
		case "ReviewDismissedEvent":
			return { ...event, target: who(n.review && n.review.author), message: n.dismissalMessage || "" };
		case "HeadRefForcePushedEvent":
		case "BaseRefForcePushedEvent":
			return { ...event, before: (n.beforeCommit && n.beforeCommit.abbreviatedOid) || "", after: (n.afterCommit && n.afterCommit.abbreviatedOid) || "" };
		case "HeadRefDeletedEvent":
			return { ...event, ref: n.headRefName || "" };
		case "BaseRefChangedEvent":
			return { ...event, from: n.previousRefName, to: n.currentRefName };
		case "RenamedTitleEvent":
			return { ...event, from: n.previousTitle, to: n.currentTitle };
		case "MergedEvent":
			return { ...event, ref: n.mergeRefName, commit: n.commit ? { short: n.commit.abbreviatedOid, url: n.commit.url } : undefined };
		case "MilestonedEvent":
		case "DemilestonedEvent":
			return { ...event, milestone: n.milestoneTitle };
		case "DeployedEvent":
			return { ...event, environment: (n.deployment && n.deployment.environment) || "", ...(n.deployment ? { deployment: deploymentOf(n.deployment) } : {}) };
		case "CrossReferencedEvent":
			return n.source && n.source.number ? { ...event, source: { number: n.source.number, title: n.source.title, url: n.source.url }, closes: !!n.willCloseTarget } : undefined;
		case "ReferencedEvent":
			return n.commit ? { ...event, commit: { short: n.commit.abbreviatedOid, url: n.commit.url, headline: n.commit.messageHeadline } } : undefined;
		case "HeadRefRestoredEvent":
		case "ClosedEvent":
		case "ReopenedEvent":
		case "ReadyForReviewEvent":
		case "ConvertToDraftEvent":
		case "AutoMergeEnabledEvent":
		case "AutoMergeDisabledEvent":
		case "AddedToMergeQueueEvent":
		case "RemovedFromMergeQueueEvent":
		case "LockedEvent":
		case "UnlockedEvent":
		case "CommentDeletedEvent":
			return event;
		default:
			return undefined;
	}
}

// Every query this file sends, for the check that asks GitHub each one
const QUERIES = { QUERY, MORE_FILES, RECENT_MERGED, SEARCH_MERGED, BY_NUMBER, DETAIL, MORE_DETAIL_FILES, MORE_DETAIL_COMMITS, MORE_DETAIL_THREADS, MORE_TIMELINE, OVERVIEW, MORE_OVERVIEW_THREADS, MORE_CHECKS, MORE_THREAD_COMMENTS, ASSIGNEE_CHOICES, MENTION_CHOICES, PROFILE, REVIEWER_CHOICES, LABEL_CHOICES, BRANCH_CHOICES, CURRENT_TEXT };

// Every REST read this file sends, each built from { owner, repo, number },
// for the check that asks GitHub each one
const REST = {
	RECENT_ISSUE_COMMENTS: ({ owner, repo }) => RECENT_COMMENTS(`${owner}/${repo}`)[0],
	RECENT_REVIEW_COMMENTS: ({ owner, repo }) => RECENT_COMMENTS(`${owner}/${repo}`)[1],
};

module.exports = { QUERIES, REST, CHANGES, githubSource, reviewersOf, repoFromRemote, checksOf, fromGraphql, summary, mergedSummary, detailOf, oneEach, overviewOf, searchQuery, signedOut, tidyLog, RECENT_MERGED_SHOWN };
