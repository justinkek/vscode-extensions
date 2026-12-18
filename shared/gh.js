// gh and git run in a repository's folder, for the window and for the
// processes its sends run in, so with no need of vscode
const { execFile } = require("child_process");
const { guardText } = require("./github-limit");

// What GitHub said was wrong, from the answer gh prints when a request is
// refused, such as a 422's "pull_request_review_id has already been taken";
// nothing when the answer says no more than gh's own message
function githubReasons(out) {
	try {
		const answer = JSON.parse(out);
		return ((answer && answer.errors) || []).map((e) => (typeof e === "string" ? e : e && e.message)).filter(Boolean);
	} catch {
		return [];
	}
}
// What's sent is past what a command can be given, so the command never ran
const TOO_LONG = "This is too long to send: GitHub takes a comment of at most 65,536 characters.";
const tooLong = (err) => (err && err.code === "E2BIG" ? new Error(TOO_LONG) : err);
// A command's output, run in the repository's folder; it errors with the
// command's message, and GitHub's reasons when it gave any
function exec(file, args, cwd) {
	return new Promise((resolve, reject) => {
		try {
			execFile(file, args, { cwd, maxBuffer: 32 * 1024 * 1024 }, (err, out, stderr) => {
				if (!err) return resolve(out);
				if (err.code === "E2BIG") return reject(tooLong(err));
				const reasons = file === "gh" ? githubReasons(out) : [];
				const message = (stderr || err.message).trim();
				reject(new Error(reasons.length ? `${message}: ${reasons.join("; ")}` : message));
			});
		} catch (err) {
			reject(tooLong(err));
		}
	});
}
// Every answer's count of GitHub's limits kept
const ghExec = guardText((args, cwd) => exec("gh", args, cwd));

module.exports = { exec, ghExec };
