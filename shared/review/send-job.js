// One change to GitHub with all its steps, run by the window or, as a
// background job (../background-jobs.js), in a process of its own
const review = require("./review");
const { exec } = require("../gh");
const { postComment } = require("./post-comment");
const { uploadHere } = require("../upload");
const { limits, runIn, unsure } = require("../upload-job");

// The thread's id on GitHub: one just posted is known only once the review
// has loaded again
async function threadOn(run, pr, id, find) {
	if (find) return find(id);
	const found = review.threadIdIn(String(id).startsWith("posted:") ? await review.loadReview(run, pr) : undefined, id);
	if (!found) throw new Error("GitHub doesn't list this comment yet; try again in a moment");
	return found;
}

const unresolvedText = (resolve, why) => `GitHub took the reply but didn't ${resolve ? "resolve" : "unresolve"} the conversation: ${why}`;

// The branch's review, or pr's
async function loaded(run, pr) {
	if (pr) return review.loadReview(run, pr);
	const repo = review.repoFromRemote(await exec("git", ["remote", "get-url", "origin"], run.folder));
	if (!repo) throw new Error("origin isn't on GitHub");
	const branch = (await exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], run.folder)).trim();
	return (await review.loadPullRequest(run, { ...repo, branch })).review;
}

async function perform({ op, args }, { run, review: api = review, state, find, load, upload }) {
	// A file's link goes after the text
	const attached = async (comment) => (upload ? { ...comment, body: [comment.body, await upload()].filter(Boolean).join("\n\n") } : comment);
	if (op === "addToReview" || op === "addFileToReview") return api[op](run, state, await attached(args[0]));
	if (op === "postSingle") return postComment(run, args[0], await attached(args[1]));
	if (op === "reply") {
		const { pr, thread, body, start, resolve } = args[0];
		const given = await attached({ body });
		const id = await threadOn(run, pr, thread, find);
		if (start) await api.pendingReview(run, state);
		const comment = await api.reply(run, state, id, given.body);
		// The reply is in, whatever comes of resolving
		const unresolved = resolve !== undefined && (await api.resolve(run, id, resolve).then(() => "", (err) => unresolvedText(resolve, err.message)));
		return unresolved ? { thread: id, comment, unresolved } : { thread: id, comment };
	}
	if (op === "resolve") return api.resolve(run, await threadOn(run, args[0].pr, args[0].thread, find), args[0].resolved);
	if (op === "finish") {
		const { pr, event, body, discard } = args[0];
		const now = load ? await load() : await loaded(run, pr);
		return discard ? api.discard(run, now) : api.submit(run, now, event, body);
	}
	if (op === "submit" || op === "discard") return api[op](run, state, ...args);
	return api[op](run, ...args);
}

async function send(params, { dir, secret, file }) {
	limits(dir);
	review.useNamed(params.named);
	const run = runIn(params.folder);
	const { state, attach } = params;
	let uploaded;
	const upload = attach && (async () => (uploaded = await uploadHere(run, attach.repo, { name: attach.name, type: attach.type, bytes: file("data"), token: secret })));
	try {
		const value = await perform(params, { run, state, upload });
		return { value, uploaded, pendingReview: state && state.pendingReview };
	} catch (err) {
		// A review started for it is yours all the same
		throw Object.assign(err, { pendingReview: state && state.pendingReview });
	}
}
send.recover = unsure;
send.unseen = ({ value }) => (value && value.unresolved) || undefined;

module.exports = { perform, send };
