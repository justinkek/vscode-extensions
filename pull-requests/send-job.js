// A pull request view's changes to GitHub, as a background job
// (shared/background-jobs.js): see sends.js
const { execFile } = require("child_process");
const { CHANGES, githubSource } = require("./source-github");
const { inTurn } = require("./sends");
const { limits, unsure } = require("../shared/upload-job");
const { trackRun } = require("../shared/github-limit");

const run = trackRun(
	(command, args, cwd) =>
		new Promise((resolve) => execFile(command, args, { cwd, maxBuffer: 16 * 1024 * 1024 }, (err, out, stderr) => resolve({ err: err && ((stderr || "").trim() || err.message), out: out || "" }))),
);

async function send({ repo, dir, steps, known }, context) {
	limits(context.dir);
	return { answers: await inTurn(githubSource({ run, dir, repo, known }), steps) };
}
const refusal = ({ answers }) => {
	for (const [n, answer] of answers.entries()) {
		const error = answer.error || (answer.refused && answer.refused.length && answer.refused[0][1]);
		if (error) return { n, error };
	}
};
// Its text went through once its first step did
send.failed = ({ answers }) => !!(answers[0] && answers[0].error);
send.unseen = (value, { steps }) => {
	const refused = refusal(value);
	return refused && `${CHANGES[steps[refused.n][0]]} failed: ${refused.error}`;
};
send.recover = unsure;

module.exports = { send };
