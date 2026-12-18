// Checks the GraphQL calls review.js makes through gh, with gh stood in for
const {
	graphqlArgs,
	loadReview,
	loadPullRequest,
	repoFromRemote,
	addToReview,
	addFileToReview,
	reply,
	resolve,
	react,
	edit,
	remove,
	submit,
	discard,
	withThread,
	withReply,
	withEdit,
	postedThread,
	threadIdIn,
} = require("../../shared/review/review");

const { checker } = require("../../test-support/fake-vscode");
const check = checker();

// gh: records each call's mutation name and variables, and answers
function fakeGh(answers = {}) {
	const calls = [];
	const run = async (args) => {
		// A REST read, as the review load asks which comments have reactions
		if (args[1] !== "graphql") return "[]";
		const query = args[args.indexOf("-f") + 1].slice("query=".length);
		const name = (query.match(/(\w+)\(\s*input/) || query.match(/^(query)/) || [])[1];
		const vars = {};
		for (let i = 4; i < args.length; i += 2) {
			const [k, ...v] = args[i + 1].split("=");
			vars[k] = v.join("=");
		}
		calls.push([name, vars]);
		return JSON.stringify({ data: answers[name] || {} });
	};
	return { run, calls };
}

(async () => {
	check(
		"strings go as -f and numbers as -F, missing ones left out",
		graphqlArgs("q", { a: "x", n: 2, none: undefined }),
		["api", "graphql", "-f", "query=q", "-f", "a=x", "-F", "n=2"],
	);

	const gh = fakeGh({
		query: {
			viewer: { login: "me", avatarUrl: "https://avatars.example/me" },
			repository: {
				pullRequest: {
					id: "PR1",
					reviews: { nodes: [{ id: "R0", viewerDidAuthor: false }] },
					reviewThreads: { nodes: [] },
				},
			},
		},
		addPullRequestReview: { addPullRequestReview: { pullRequestReview: { id: "R1" } } },
		addPullRequestReviewThread: {
			addPullRequestReviewThread: { thread: { id: "T5", comments: { nodes: [{ id: "C5" }] }, started: { nodes: [{ pullRequestReview: { id: "R1" } }] } } },
		},
	});
	const review = await loadReview(gh.run, { owner: "o", repo: "r", number: 7 });
	check(
		"loading finds the pull request and no pending review of yours",
		[review.id, review.pendingReview],
		["PR1", undefined],
	);
	check("loading also finds who you are, for your avatar by the reply box", review.viewer.login, "me");
	{
		// GitHub gives a hundred at a time: threads by page, and a long
		// thread's further comments by its id
		const comments = (ids, next) => ({ pageInfo: { hasNextPage: !!next, endCursor: next }, nodes: ids.map((id) => ({ id })) });
		const asked = [];
		const run = async (args) => {
			if (args[1] !== "graphql") return "[]";
			const vars = Object.fromEntries(args.slice(4).filter((a, i) => i % 2).map((a) => a.split("=")));
			asked.push(vars.after || vars.id ? `${vars.id || "threads"}@${vars.after || ""}` : "threads@");
			if (vars.id) return JSON.stringify({ data: { node: { comments: comments(["C3"]) } } });
			const page = vars.after
				? { pageInfo: { hasNextPage: false }, nodes: [{ id: "T2", comments: comments(["C1"], "c1") }] }
				: { pageInfo: { hasNextPage: true, endCursor: "t1" }, nodes: [{ id: "T1", comments: comments(["C0"]) }] };
			return JSON.stringify({ data: { viewer: {}, repository: { pullRequest: { id: "PR1", headRefOid: "h1", reviews: { nodes: [] }, reviewThreads: page } } } });
		};
		const paged = await loadReview(run, { owner: "o", repo: "r", number: 7 });
		check(
			"loading pages through every thread and every comment of a long thread",
			[asked, paged.threads.map((t) => [t.id, t.comments.nodes.map((c) => c.id)]), paged.head],
			[["threads@", "threads@t1", "T2@c1"], [["T1", ["C0"]], ["T2", ["C1", "C3"]]], "h1"],
		);
	}
	{
		// Who reacted is asked afterwards, only for the comments REST says
		// have a reaction: asked in the threads' query it cost 20 of its 21
		// points, however few comments there were
		const { queryCost } = require("../../shared/query-cost");
		const { QUERIES } = require("../../shared/review/review");
		check("the review's threads cost a point, not the 21 they cost with who reacted in them", [queryCost(QUERIES.THREADS), queryCost(QUERIES.PULL_BY_NUMBER), queryCost(QUERIES.PULL_BY_BRANCH)], [1, 1, 1]);
		const asked = [];
		const comment = (id, databaseId, groups) => ({ id, databaseId, reactionGroups: groups });
		const run = async (args) => {
			if (args[1] !== "graphql") {
				asked.push(args.join(" "));
				return JSON.stringify([
					{ id: 11, reactions: { total_count: 0 } },
					{ id: 12, reactions: { total_count: 3 } },
				]);
			}
			const query = args[3];
			if (/nodes\(ids/.test(query)) {
				asked.push(`names ${args.filter((a) => a.startsWith("ids[]=")).join(" ")}`);
				return JSON.stringify({ data: { nodes: [{ id: "RX2", reactionGroups: [{ content: "THUMBS_UP", reactors: { totalCount: 3, nodes: [{ login: "ana" }, { login: "bo" }] } }] }] } });
			}
			asked.push("threads");
			const nodes = [comment("RX1", 11, [{ content: "THUMBS_UP", viewerHasReacted: false }]), comment("RX2", 12, [{ content: "THUMBS_UP", viewerHasReacted: true }, { content: "HEART", viewerHasReacted: false }])];
			return JSON.stringify({ data: { viewer: {}, repository: { pullRequest: { id: "PR1", headRefOid: "h1", reviews: { nodes: [] }, reviewThreads: { pageInfo: {}, nodes: [{ id: "T1", comments: { pageInfo: {}, nodes } }] } } } } });
		};
		const loaded = await loadReview(run, { owner: "o", repo: "r", number: 7 });
		check(
			"which comments have a reaction is one REST request, and only those comments' reactors are asked of GraphQL",
			asked,
			["threads", "api repos/o/r/pulls/7/comments?per_page=100&page=1", "names ids[]=RX2"],
		);
		const { reactionsFrom } = require("../../shared/reactions");
		check(
			"each comment's reactions come out as the one query gave them: counts, names and yours",
			loaded.threads[0].comments.nodes.map((c) => reactionsFrom(c.reactionGroups)),
			[[], [{ content: "THUMBS_UP", count: 3, who: ["ana", "bo"], mine: true }]],
		);
		const failing = async (args) => {
			if (args[1] !== "graphql") throw new Error("HTTP 500");
			return run(args);
		};
		asked.length = 0;
		await loadReview(failing, { owner: "o", repo: "r", number: 7 });
		check("when REST can't say which have reactions, every comment's reactors are asked", asked, ["threads", "names ids[]=RX1 ids[]=RX2"]);
	}

	const first = await addToReview(gh.run, review, { path: "a.md", start: 3, end: 5, side: "RIGHT", body: "Hm" });
	check(
		"a first review comment starts your pending review with the thread on its lines in it, in one request",
		[gh.calls.slice(1).map(([name, vars]) => [name, vars.pull, vars.review, vars.line, vars.startLine, vars.startSide]), review.pendingReview, first],
		[[["addPullRequestReviewThread", "PR1", undefined, "5", "3", "RIGHT"]], "R1", { id: "T5", comments: { nodes: [{ id: "C5" }] } }],
	);
	gh.calls.length = 0;
	const other = { id: "PR1" };
	await addFileToReview(gh.run, other, { path: "a.md", body: "The whole file" });
	check(
		"so does a first comment on the whole file",
		[gh.calls.map(([name, vars]) => [name, vars.pull, vars.review, vars.line]), other.pendingReview],
		[[["addPullRequestReviewThread", "PR1", undefined, undefined]], "R1"],
	);
	gh.calls.length = 0;
	const untaken = fakeGh({ addPullRequestReviewThread: { addPullRequestReviewThread: { thread: null } } });
	const refused = (sent) => sent.then(() => "taken", (err) => err.message.slice(0, 33));
	check(
		"a comment GitHub answers with no thread, as on lines no longer in the diff, isn't taken as posted",
		[await refused(addToReview(untaken.run, { id: "PR1" }, { path: "a.md", start: 3, end: 5, side: "RIGHT", body: "Hm" })), await refused(addFileToReview(untaken.run, { id: "PR1", pendingReview: "R1" }, { path: "a.md", body: "Hm" }))],
		["it takes no comment on these line", "it takes no comment on this file,"],
	);
	await addToReview(gh.run, review, { path: "a.md", start: 9, end: 9, side: "LEFT", body: "One line" });
	check(
		"the next one goes into the same review, a single line with no start",
		gh.calls.map(([name, vars]) => [name, vars.review, vars.pull, vars.startLine, vars.side]),
		[["addPullRequestReviewThread", "R1", undefined, undefined, "LEFT"]],
	);

	gh.calls.length = 0;
	await addFileToReview(gh.run, review, { path: "a.md", body: "The whole file" });
	check(
		"a comment on the whole file goes into the same review on no line",
		gh.calls.map(([name, vars]) => [name, vars.review, vars.path, vars.line, vars.side, vars.body]),
		[["addPullRequestReviewThread", "R1", "a.md", undefined, undefined, "The whole file"]],
	);

	gh.calls.length = 0;
	await reply(gh.run, review, "T1", "Yes");
	await resolve(gh.run, "T1", true);
	await resolve(gh.run, "T1", false);
	await edit(gh.run, "C1", "Fixed");
	await remove(gh.run, "C2");
	await react(gh.run, "C3", "ROCKET", true);
	await react(gh.run, "C3", "ROCKET", false);
	check(
		"reply (into the pending review), resolve, unresolve, edit, delete, and adding and removing a reaction",
		gh.calls.map(([name, vars]) => [name, vars.review || vars.id || vars.thread]),
		[
			["addPullRequestReviewThreadReply", "R1"],
			["resolveReviewThread", "T1"],
			["unresolveReviewThread", "T1"],
			["updatePullRequestReviewComment", "C1"],
			["deletePullRequestReviewComment", "C2"],
			["addReaction", "C3"],
			["removeReaction", "C3"],
		],
	);

	gh.calls.length = 0;
	await submit(gh.run, review, "APPROVE", "Looks good");
	check(
		"submitting sends the review with its verdict and comment, and it's no longer pending",
		[gh.calls.map(([name, vars]) => [name, vars.id, vars.event, vars.body]), review.pendingReview],
		[[["submitPullRequestReview", "R1", "APPROVE", "Looks good"]], undefined],
	);

	gh.calls.length = 0;
	await submit(gh.run, review, "REQUEST_CHANGES", "Please split it");
	check(
		"with no review pending, one is made and submitted in one request, and none is left pending",
		[gh.calls.map(([name, vars]) => [name, vars.pull, vars.event, vars.body]), review.pendingReview],
		[[["addPullRequestReview", "PR1", "REQUEST_CHANGES", "Please split it"]], undefined],
	);

	gh.calls.length = 0;
	review.pendingReview = "R2";
	await discard(gh.run, review);
	await discard(gh.run, review);
	check(
		"discarding deletes your pending review once, and it's no longer pending",
		[gh.calls.map(([name, vars]) => [name, vars.id]), review.pendingReview],
		[[["deletePullRequestReview", "R2"]], undefined],
	);

	// A branch's pull request, asked in one go, with GitHub answering by the
	// query asked: the open one, files past the first hundred, the latest one
	const pull = (number, files, more) => ({
		number,
		baseRefName: "main",
		headRefOid: "abc123",
		id: "PR" + number,
		viewerDidAuthor: false,
		files: { pageInfo: { hasNextPage: !!more, endCursor: more ? "F1" : null }, nodes: files.map((path) => ({ path })) },
		reviews: { nodes: [] },
		reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [{ id: "T1", comments: { nodes: [] } }] },
	});
	const github = (answer) => {
		const asked = [];
		const run = async (args) => {
			const query = args[3];
			asked.push(query.includes("headRefName") ? "branch" : query.includes("baseRefName") ? "number" : "files");
			return JSON.stringify({ data: answer(query, args) });
		};
		return { run, asked };
	};
	let one = github((q) =>
		q.includes("headRefName")
			? { viewer: { login: "me" }, repository: { open: { nodes: [pull(7, ["a.md"], true)] }, latest: { nodes: [{ number: 7 }] } } }
			: { repository: { pullRequest: { files: { pageInfo: { hasNextPage: false }, nodes: [{ path: "b.md" }] } } } },
	);
	const loaded = await loadPullRequest(one.run, { owner: "o", repo: "r", branch: "feature" });
	check(
		"a branch's pull request comes with its files and review in one ask, files past the first hundred after it",
		[loaded.info, loaded.review.threads.length, loaded.review.viewer.login, one.asked],
		[{ number: 7, base: "main", head: "abc123", files: ["a.md", "b.md"], owner: "o", repo: "r" }, 1, "me", ["branch", "files"]],
	);
	one = github((q) =>
		q.includes("headRefName")
			? { repository: { open: { nodes: [] }, latest: { nodes: [{ number: 5 }] } } }
			: { viewer: { login: "me" }, repository: { pullRequest: pull(5, ["c.md"]) } },
	);
	check(
		"with no open pull request, the branch's latest one is asked for by its number",
		[(await loadPullRequest(one.run, { owner: "o", repo: "r", branch: "feature" })).info.number, one.asked],
		[5, ["branch", "number"]],
	);
	one = github(() => ({ repository: { open: { nodes: [] }, latest: { nodes: [] } } }));
	check(
		"a branch with no pull request fails",
		await loadPullRequest(one.run, { owner: "o", repo: "r", branch: "feature" }).then(
			() => "loaded",
			(err) => err.message,
		),
		'no pull requests found for branch "feature"',
	);
	check(
		"the repository comes from origin's address, GitHub's only",
		["git@github.com:o/r.git", "https://github.com/o/r", "https://github.com/o/r.git/", "https://gitlab.com/o/r.git"].map(
			repoFromRemote,
		),
		[{ owner: "o", repo: "r" }, { owner: "o", repo: "r" }, { owner: "o", repo: "r" }, undefined],
	);

	// What GitHub gives back for an action, put into the review to show
	// before it's loaded again
	const node = (id, body) => ({ id, body, state: "SUBMITTED", author: { login: "me" } });
	const answers = fakeGh({
		addPullRequestReviewThread: { addPullRequestReviewThread: { thread: { id: "T2", comments: { nodes: [node("C7", "New")] } } } },
		addPullRequestReviewThreadReply: { addPullRequestReviewThreadReply: { comment: node("C8", "Reply") } },
		updatePullRequestReviewComment: { updatePullRequestReviewComment: { pullRequestReviewComment: node("C1", "Edited") } },
	});
	const before = { id: "PR1", pendingReview: "R1", threads: [{ id: "T1", comments: { nodes: [node("C1", "First")] } }] };
	const added = await addToReview(answers.run, before, { path: "a.md", start: 2, end: 2, side: "RIGHT", body: "New" });
	const replied = await reply(answers.run, before, "T1", "Reply");
	const edited = await edit(answers.run, "C1", "Edited");
	check(
		"a review comment, reply and edit each give back what GitHub made of it",
		[added.id, replied.id, edited.body],
		["T2", "C8", "Edited"],
	);
	const bodies = (r) => r.threads.map((t) => [t.id, t.comments.nodes.map((c) => c.body)]);
	check(
		"and each goes into the review in its place: a new thread, a reply at the end of its thread, an edit over the comment",
		[bodies(withThread(before, added)), bodies(withReply(before, "T1", replied)), bodies(withEdit(before, edited))],
		[
			[
				["T1", ["First"]],
				["T2", ["New"]],
			],
			[["T1", ["First", "Reply"]]],
			[["T1", ["Edited"]]],
		],
	);
	check("the review it started from stays as it was", bodies(before), [["T1", ["First"]]]);
	check(
		"an answer that says too little leaves nothing to show",
		[withThread(before, undefined), withReply(before, "T9", replied), withEdit(before, node("C9", "x")), withThread(undefined, added)],
		[undefined, undefined, undefined, undefined],
	);
	const posted = postedThread({
		node_id: "PRRC_1",
		html_url: "https://github.com/o/r/pull/7#discussion_r1",
		body: "Posted",
		body_html: "<p>Posted</p>",
		created_at: "2026-11-05T10:00:00Z",
		path: "a.md",
		line: 5,
		start_line: 4,
		side: "RIGHT",
		commit_id: "abc123",
		user: { login: "me", avatar_url: "https://avatars.example/me" },
	});
	check(
		"a comment posted at once through the REST API reads as a thread, by its comment's id until GitHub lists its own",
		[posted.id, posted.path, posted.line, posted.startLine, posted.diffSide, posted.comments.nodes[0].id, posted.comments.nodes[0].bodyHTML, posted.comments.nodes[0].author],
		["posted:PRRC_1", "a.md", 5, 4, "RIGHT", "PRRC_1", "<p>Posted</p>", { login: "me", avatarUrl: "https://avatars.example/me" }],
	);
	check(
		"a comment posted at once on the whole file reads as a thread on the file, and one on lines as on its lines",
		[postedThread({ node_id: "PRRC_2", path: "a.md", subject_type: "file", line: null }).subjectType, posted.subjectType],
		["FILE", "LINE"],
	);
	const listed = { threads: [{ id: "PRRT_9", comments: { nodes: [{ id: "PRRC_1" }] } }] };
	check(
		"its thread's id is found by its first comment once the review is loaded again, and other ids stay as they are",
		[threadIdIn(listed, posted.id), threadIdIn(before, posted.id), threadIdIn(before, "T1")],
		["PRRT_9", undefined, "T1"],
	);

	check.done();
})();
