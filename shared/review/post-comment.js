const { exec } = require("../gh");

// A comment on lines start-end of a side ("LEFT" or "RIGHT"), posted at once
// rather than into your review: GitHub's answer, with the comment's rendered
// body, or undefined when it can't be read. It goes at head, the commit the
// review was loaded at; when GitHub refuses that commit, as after a push
// since, the head is asked for and it goes once more there
// file: on the whole file, with no lines
async function postComment(run, pr, { start, end, side, body, head, file }) {
	const post = async (commit) => {
		const args = ["api", "-X", "POST", "-H", "Accept: application/vnd.github.full+json", `repos/{owner}/{repo}/pulls/${pr.number}/comments`];
		args.push("-f", `body=${body}`, "-f", `commit_id=${commit}`, "-f", `path=${pr.path}`);
		if (file) args.push("-f", "subject_type=file");
		else args.push("-F", `line=${end}`, "-f", `side=${side}`);
		if (!file && start < end) args.push("-F", `start_line=${start}`, "-f", `start_side=${side}`);
		const out = await run(args);
		try {
			return JSON.parse(out);
		} catch {
			return undefined;
		}
	};
	const headNow = async () => JSON.parse(await run(["pr", "view", String(pr.number), "--json", "headRefOid"])).headRefOid;
	if (!head) return post(await headNow()).catch(explainPending);
	// A push from this worktree since the review was loaded, such as from
	// its terminal, moves the branch's upstream, which git knows at once; then
	// the head is asked for, as GitHub takes a comment on the commit before
	// and shows it outdated
	const upstream = (await exec("git", ["rev-parse", "--verify", "--quiet", "@{upstream}"], pr.folder).catch(() => "")).trim();
	if (upstream && upstream !== head) head = await headNow().catch(() => head);
	try {
		return await post(head);
	} catch (err) {
		if (PENDING_REFUSAL.test(err.message) || !/commit|422/i.test(err.message)) explainPending(err);
		const now = await headNow().catch(() => head);
		if (now === head) explainPending(err);
		return post(now).catch(explainPending);
	}
}

// GitHub takes no comment on its own from you while your review is pending:
// a new one goes into the review
const PENDING_REFUSAL = /pull_request_review_id has already been taken|one pending review/i;
function explainPending(err) {
	if (PENDING_REFUSAL.test(err.message))
		throw new Error("you have a review in progress, so GitHub takes a new comment only into it. Use Add Review Comment, or finish your review first");
	throw err;
}

module.exports = { postComment };
