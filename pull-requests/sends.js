// What the pull request views change on GitHub, each change with all its
// steps done by send-job.js in a process of its own (see
// shared/background-jobs.js), so a window reloading, switching folder or
// closing stops none of it
const crypto = require("crypto");
const { CHANGES } = require("./source-github");
const { readLeft } = require("../shared/github-limit");

const POLL_MS = 5;

// Steps, each [change, ...arguments], made one after another until one fails:
// their answers
async function inTurn(source, steps) {
	const answers = [];
	for (const [change, ...args] of steps) {
		const answer = await source[change](...args);
		answers.push(answer);
		if (answer.error) break;
	}
	return answers;
}

// Steps as one send: about.meta is what the next window settles it by, and
// about.copy the text given back should it fail
const together = (source, steps, about) => (source.together ? source.together(steps, about) : inTurn(source, steps));

// The source with its changes made in the background
function inBackground(source, jobs) {
	const sent = { ...source };
	// The changes as set on this source, for a window with nowhere to keep jobs
	const here = async (steps) => inTurn({ ...source, ...Object.fromEntries(steps.map(([change]) => [change, sent[change] === made[change] ? source[change].bind(source) : sent[change]])) }, steps);
	const made = {};
	sent.together = async (steps, { meta, copy } = {}) => {
		const params = { repo: source.repo, dir: source.dir, steps, known: source.remembered(steps.flat()) };
		const lane = `send:${crypto.createHash("sha1").update(JSON.stringify(params)).digest("hex")}`;
		const inline = async () => ({ answers: await here(steps), inline: true });
		try {
			const answer = await jobs.run({ module: require.resolve("./send-job"), job: "send", params, lane, join: true, repo: source.dir, label: CHANGES[steps[0][0]], copy, meta, brief: true, inline, poll: POLL_MS });
			if (!answer.inline) readLeft();
			return answer.answers;
		} catch (err) {
			const [change, , files] = steps[0];
			return [change === "setViewedMany" ? { refused: files.map((file) => [file, err.message]) } : { error: err.message }];
		}
	};
	// A file ticked, unticked and ticked again is marked in that order, each
	// mark made once the ones before it on the same file are
	const marking = new Map();
	const inOrder = (send) => async (id, files, viewed) => {
		const keys = files.map((file) => JSON.stringify([id, file]));
		const before = [...new Set(keys.map((key) => marking.get(key)).filter(Boolean))];
		const marked = before.length ? Promise.all(before).then(() => send(id, files, viewed)) : send(id, files, viewed);
		const over = marked.then(() => {}, () => {});
		for (const key of keys) marking.set(key, over);
		over.then(() => keys.forEach((key) => marking.get(key) === over && marking.delete(key)));
		return marked;
	};
	for (const change of Object.keys(CHANGES))
		if (source[change]) {
			const send = async (...args) => (await sent.together([[change, ...args]]))[0];
			sent[change] = made[change] = change === "setViewedMany" ? inOrder(send) : send;
		}
	return sent;
}

module.exports = { inBackground, together, inTurn };
