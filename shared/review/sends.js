// Everything a comment or a review changes on GitHub, each change with all its steps
// and uploads done by send-job.js in a process of its own, so a window
// reloading, switching folder or closing stops none of it. run is gh in a
// repository's folder, named by run.folder; without that, or a folder for the
// jobs, the change is made here. The same change asked for again while it's
// still going shares its answer rather than being made twice.
const crypto = require("crypto");
const { perform } = require("./send-job");
const { namedOf } = require("./review");
const { POLL_MS, keepUploaded, uploadInBackground } = require("../upload");
const { readLeft } = require("../github-limit");

// The path a send has always been started by, which a job and a window from
// before the move both know: the same send asked for by either is one job
const SEND_JOB = require.resolve("../../markdown-diff/send-job");
const LABELS = {
	addToReview: "Your review comment",
	addFileToReview: "Your review comment",
	postSingle: "Your comment",
	reply: "Your reply",
	resolve: "Resolving a conversation",
	react: "Your reaction",
	edit: "Your comment's edit",
	remove: "Deleting a comment",
	minimize: "Hiding a comment",
	unminimize: "Showing a comment again",
	submit: "Your review",
	discard: "Discarding your review",
	finish: "Your review",
};

const sha = (value) => crypto.createHash("sha1").update(JSON.stringify(value)).digest("hex");
// Every text in a value, however deep
const texts = (value) => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(texts) : []);

function sendsOf(jobs, review) {
	// op and its arguments; state, the review it's in, is left as the send
	// leaves it; copy, the text given back should it fail
	async function send(op, run, state, args, { copy = "", attach, find, load, jobs: theirs, meta } = {}) {
		const here = () => perform({ op, args }, { run, review, state, find, load, upload: attach && attach.upload });
		const store = theirs || jobs;
		if (!store || !run.folder) return here();
		const slim = state && { id: state.id, pendingReview: state.pendingReview, threads: undefined };
		const params = { op, folder: run.folder, state: slim, args, named: namedOf(texts(args)), attach: attach && { name: attach.name, type: attach.type, repo: { owner: attach.repo.owner, repo: attach.repo.repo } } };
		const digest = attach ? crypto.createHash("sha1").update(attach.bytes).digest("hex") : "";
		const inline = async () => ({ value: await here(), inline: true });
		const token = attach && !store.inlined() ? await attach.token() : "";
		// Only what this send changed, as another may have since
		const keep = (now) => now !== slim.pendingReview && (state.pendingReview = now);
		const sent = store.run({
			module: SEND_JOB,
			job: "send",
			params,
			lane: `send:${sha([digest, params])}`,
			join: true,
			repo: run.folder,
			label: LABELS[op],
			files: attach ? { data: attach.bytes } : {},
			secret: token,
			copy,
			meta,
			brief: true,
			inline,
			poll: POLL_MS,
		});
		const answer = await sent.catch((err) => {
			if (state && err.pendingReview) keep(err.pendingReview);
			throw err;
		});
		if (answer.inline) return answer.value;
		readLeft();
		if (answer.uploaded) keepUploaded(answer.uploaded, attach.type, attach.bytes);
		if (state) keep(answer.pendingReview);
		return answer.value;
	}
	const of = (comment) => {
		const { attach, ...rest } = comment;
		return [rest, { attach, copy: rest.body }];
	};
	const stateless = (op) => (run, ...args) => send(op, run, undefined, args, { copy: op === "edit" ? args[1] : "" });
	return {
		addToReview: (run, state, comment) => send("addToReview", run, state, ...wrap(of(comment))),
		addFileToReview: (run, state, comment) => send("addFileToReview", run, state, ...wrap(of(comment))),
		postSingle: (run, { folder, number, path, owner, repo }, comment) => {
			const [rest, more] = of(comment);
			return send("postSingle", run, undefined, [{ folder, number, path, owner, repo }, rest], more);
		},
		// { pr, thread, find, body, start, resolve, attach }: a reply, starting a
		// review for it first with start, and resolving its thread after, or
		// the reverse, with resolve: the thread's id on GitHub, the comment, and
		// as `unresolved` why the thread wasn't resolved after it
		reply: (run, state, { pr, thread, find, body, start, resolve, attach }) => send("reply", run, state, [{ pr: slimPr(pr), thread: now(review, state, thread), body, start: !!start, resolve }], { attach, copy: body, find }),
		resolve: (run, state, { pr, thread, find, resolved }) => send("resolve", run, undefined, [{ pr: slimPr(pr), thread: now(review, state, thread), resolved }], { find }),
		react: stateless("react"),
		edit: stateless("edit"),
		remove: stateless("remove"),
		minimize: stateless("minimize"),
		unminimize: stateless("unminimize"),
		submit: (run, state, event, body) => send("submit", run, state, [event, body], { copy: body }),
		discard: (run, state) => send("discard", run, state, []),
		// Your review loaded, then submitted or discarded; without pr, the
		// branch's pull request is found first
		finish: (run, { pr, load, event, body, discard }, more = {}) => send("finish", run, undefined, [{ pr: slimPr(pr), event, body, discard }], { copy: body, load, ...more }),
		// A file's Markdown link, uploaded with your GitHub sign-in's token
		async upload(run, pr, { name, type, bytes, token }) {
			return uploadInBackground(jobs, { run, folder: run.folder, repo: pr, name, type, bytes, token });
		},
	};
}
const wrap = ([rest, more]) => [[rest], more];
const slimPr = (pr) => pr && { owner: pr.owner, repo: pr.repo, number: pr.number };
// The thread's id as GitHub has it, when the review already says
const now = (review, state, id) => (state && state.threads && review.threadIdIn && review.threadIdIn(state, id)) || id;

module.exports = { sendsOf };
