// Finish Review: what to do with your pending review, asked here only when
// the overview's review box can't take it (openFinishBox), for a pull request
// other than the one it shows. Comment, Approve or Request changes, then an optional overall
// comment; or Discard review, once you say so. On your own pull request GitHub
// takes only Comment. `vscode` is passed in, so a test's stand-in for it is
// the one asked. Resolves { event, body }, { discard: true } or undefined.
const { confirmDiscardReview } = require("../confirm");

async function askFinish(vscode, { yours, pending, draft } = {}) {
	const how = await vscode.window.showQuickPick(
		[
			{ label: "Comment", description: "Feedback without approving", event: "COMMENT" },
			...(yours
				? []
				: [
						{ label: "Approve", description: "Approve the changes", event: "APPROVE" },
						{ label: "Request changes", description: "Feedback that must be addressed before merging", event: "REQUEST_CHANGES" },
					]),
			{ label: "Discard review", description: "Delete your pending review and its comments", discard: true },
		],
		{ title: `Finish Review${pending ? ` (${pending} pending)` : ""}` },
	);
	if (!how) return undefined;
	if (how.discard) return (await confirmDiscardReview(vscode, pending)) ? { discard: true } : undefined;
	const body = await vscode.window.showInputBox({ title: `${how.label}: a comment on the whole review`, prompt: "Optional", value: draft || "", ignoreFocusOut: true });
	if (body === undefined) return undefined;
	return { event: how.event, body: body.trim() };
}

// Finish Review from a thread or a page opens the pull request's overview at
// its review box, when this window's pull request is that one: true when it
// opened, false when the asker should ask with askFinish instead
async function openFinishBox(vscode, { folder, number } = {}) {
	try {
		return !!(await vscode.commands.executeCommand("pullRequests.finishReview", { folder, number }));
	} catch {
		return false;
	}
}

// How many comments wait in a review's pending review
const pendingCount = (loaded) => ((loaded && loaded.threads) || []).flatMap((t) => t.comments.nodes).filter((c) => c.state === "PENDING").length;

module.exports = { askFinish, openFinishBox, pendingCount };
