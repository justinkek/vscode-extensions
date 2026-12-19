// A pull request's overview, in an editor tab: its title, state, branches,
// description, checks, reviewers, labels and conversation, with a box to add
// to the conversation. It draws at once from what GitHub said last time,
// kept on disk, then as GitHub says now. Links open in the browser.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");
const { ago, dateTime } = require("./ago");
// How long ago, with the date and time on hover
const agoHtml = (time, now) => `<time title="${escapeHtml(dateTime(time))}">${escapeHtml(ago(time, now))}</time>`;
const { resolveConflicts } = require("./resolve-conflicts");
const { jobsOf } = require("../shared/background-jobs");
const { ask } = require("../shared/confirm");
const { FIND_CSS, findBoxHtml, findScript } = require("../shared/find-box");
const { TIP_CSS, TIP_SCRIPT } = require("../shared/tooltip");
const { avatarHtml, nameHtml, PEOPLE_CSS, PEOPLE_SCRIPT } = require("./people");
const { quiet } = require("../shared/github-limit");
const { refreshGate } = require("../shared/refresh-gap");
const { reactionName, reactedText } = require("../shared/reactions");
const { newIssueUrl } = require("../shared/comment-links");
const { CHECK_STATES, CHECK_STATE_CSS, checkState } = require("../shared/check-states");
const { commentBoxScript, colourRules, COMMENT_BOX_CSS, BOX_TOOLS_CSS, ATTACH_BUTTON, SUGGEST_BUTTON, WRITE_TABS, PREVIEW } = require("../shared/comment-box");
const { suggestionHtml, suggestionParts, lineBreaks } = require("../shared/suggestion");
const { withUploadedImages, uploadInBackground } = require("../shared/upload");
const { together } = require("./sends");
const { markdownColours } = require("../shared/theme");
const { SEND_GUARD_SCRIPT, answerTo } = require("../shared/send-guard");

const escapeHtml = (text) =>
	String(text == null ? "" : text)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

const STATES = {
	OPEN: ["Open", "open"],
	DRAFT: ["Draft", "draft"],
	MERGED: ["Merged", "merged"],
	CLOSED: ["Closed", "closed"],
};
const REVIEWS = {
	APPROVED: ["approved", "pass"],
	CHANGES_REQUESTED: ["requested changes", "fail"],
	COMMENTED: ["commented", "muted"],
	DISMISSED: ["dismissed", "muted"],
	REQUESTED: ["review requested", "pending"],
	PENDING: ["reviewing", "pending"],
};
// A check's mark, and a state's mark from its class (see shared/check-states.js)
const markOf = (state) => (checkState(state) || CHECK_STATES.skipped).mark;

// A deployment's state as GitHub's environments list words and marks it
const DEPLOYMENT_STATES = {
	success: [markOf("pass"), "pass", "Deployed"],
	failure: [markOf("fail"), "fail", "Failed"],
	pending: [markOf("pending"), "pending", "In progress"],
	inactive: [markOf("skipped"), "muted", "Inactive"],
};
const deploymentState = (d) => {
	const [, cls, label] = DEPLOYMENT_STATES[d.state] || DEPLOYMENT_STATES.pending;
	return `<span class="${cls}">${escapeHtml(label.toLowerCase())}</span>`;
};
const viewDeployment = (d) => (d.url ? ` <a class="view-deployment" href="${escapeHtml(d.url)}">View deployment</a>` : "");

// Where its branch was deployed, as GitHub's box above the merge box shows
// it: one line saying how the deployments went, opening to each
// environment's latest one with its state, when, by whom and its address
function deploymentsHtml(o, now) {
	const list = o.deployments || [];
	if (!list.length) return "";
	const has = (state) => list.some((d) => d.state === state);
	const [cls, says] = has("failure")
		? ["fail", "This branch has a failed deployment"]
		: has("pending")
			? ["pending", "This branch is being deployed"]
			: has("success")
				? ["pass", "This branch was successfully deployed"]
				: ["muted", "This branch's deployments are inactive"];
	const rows = list
		.map((d) => {
			const [mark, rowCls, label] = DEPLOYMENT_STATES[d.state] || DEPLOYMENT_STATES.pending;
			const when = d.at ? ` <span class="muted">${agoHtml(d.at, now)}${d.by ? ` by ${escapeHtml(d.by)}` : ""}</span>` : "";
			const log = d.log && d.log !== d.url ? ` <span class="muted">·</span> <a href="${escapeHtml(d.log)}">Log</a>` : "";
			return `<li class="${rowCls}"><span class="mark">${mark}</span><b>${escapeHtml(d.environment)}</b> <span class="${rowCls}">${escapeHtml(label)}</span>${when}${viewDeployment(d)}${log}</li>`;
		})
		.join("");
	const count = `${list.length} environment${list.length === 1 ? "" : "s"}`;
	return `<section class="deployments"><details data-key="deployments"><summary><span class="${cls}"><span class="mark">${markOf(cls)}</span>${escapeHtml(says)}</span> <span class="muted">Show environments (${count})</span></summary><ul class="status">${rows}</ul></details></section>`;
}

// A check's row: its mark and name, opening to what it concluded, its title
// and summary, a link to it on GitHub, and for a failed GitHub Actions run
// its failed steps' log and Re-run failed jobs
function checkHtml(c, open) {
	const failedRun = c.state === "fail" && c.runId;
	const rerun = open && failedRun ? `<button class="rerun" data-rerun="${escapeHtml(c.runId)}" data-name="${escapeHtml(c.name)}" title="Run ${escapeHtml(c.name)}'s failed jobs again on GitHub">Re-run failed jobs</button>` : "";
	const log = failedRun ? `<button class="log" data-log="${escapeHtml(c.runId)}" data-name="${escapeHtml(c.name)}" title="Open the log of ${escapeHtml(c.name)}'s failed steps in a tab">View failed log</button>` : "";
	const run = c.runId ? `<button class="open-run" data-open-run="${escapeHtml(c.runId)}" data-name="${escapeHtml(c.name)}" title="Open ${escapeHtml(c.name)}'s run, its jobs, steps and logs, in a tab">Details</button>` : "";
	const link = c.url ? `<a href="${escapeHtml(c.url)}">Open on GitHub</a>` : "";
	const detail =
		`<div class="detail"><div class="${c.state}">${escapeHtml(c.conclusion || "")}${c.title ? ` <span class="muted">· ${escapeHtml(c.title)}</span>` : ""}</div>` +
		(c.summary ? `<div class="summary">${escapeHtml(c.summary)}</div>` : "") +
		(run || link || rerun || log ? `<div class="links">${run}${link}${log}${rerun}</div>` : "") +
		`</div>`;
	return `<li class="check ${c.state}"><details data-key="check:${escapeHtml(c.name)}"><summary><span class="mark" title="${(checkState(c.state) || CHECK_STATES.skipped).word}">${markOf(c.state)}</span>${escapeHtml(c.name)}</summary>${detail}</details></li>`;
}


// GitHub's reactions, as the emoji its page shows
const REACTION_EMOJI = { THUMBS_UP: "👍", THUMBS_DOWN: "👎", LAUGH: "😄", HOORAY: "🎉", CONFUSED: "😕", HEART: "❤️", ROCKET: "🚀", EYES: "👀" };
// Why a comment is hidden, as GitHub's Hide menu offers them
const HIDE_REASONS = [
	{ label: "Spam", reason: "SPAM" },
	{ label: "Abuse", reason: "ABUSE" },
	{ label: "Off topic", reason: "OFF_TOPIC" },
	{ label: "Outdated", reason: "OUTDATED" },
	{ label: "Duplicate", reason: "DUPLICATE" },
	{ label: "Resolved", reason: "RESOLVED" },
];
// How GitHub labels a commenter who belongs to the repository
const ASSOCIATIONS = { OWNER: "Owner", MEMBER: "Member", COLLABORATOR: "Collaborator", CONTRIBUTOR: "Contributor", FIRST_TIME_CONTRIBUTOR: "First-time contributor", FIRST_TIMER: "First-time contributor" };

// The reactions under a comment or the description: each with how many,
// yours marked. Where you can react, each one is a button that adds yours or
// takes it off, and ☺ opens the eight GitHub offers.
function reactionsHtml(subject, reactions = [], canReact = false) {
	if (!canReact)
		return reactions.length ? `<div class="reactions">${reactions.map((r) => `<span class="reaction" title="${escapeHtml(reactedText(r))}">${REACTION_EMOJI[r.content] || escapeHtml(r.content)} ${r.count}</span>`).join("")}</div>` : "";
	const given = reactions
		.map((r) => {
			const emoji = REACTION_EMOJI[r.content] || escapeHtml(r.content);
			const title = `${reactedText(r)}\n${r.mine ? "Click to take your reaction off" : "Click to react with this too"}`;
			return `<button class="reaction${r.mine ? " mine" : ""}" data-react="${escapeHtml(r.content)}"${r.mine ? " data-mine" : ""} title="${escapeHtml(title)}" aria-pressed="${!!r.mine}">${emoji} ${r.count}</button>`;
		})
		.join("");
	const mine = new Set(reactions.filter((r) => r.mine).map((r) => r.content));
	const picker = Object.entries(REACTION_EMOJI)
		.map(([content, emoji]) => `<button data-react="${content}"${mine.has(content) ? ' data-mine class="mine"' : ""} title="React with ${reactionName(content)}" aria-label="${reactionName(content)}">${emoji}</button>`)
		.join("");
	return `<div class="reactions" data-subject="${escapeHtml(subject)}">${given}<span class="react-wrap"><button class="react-add" title="Add a reaction" aria-label="Add a reaction" aria-haspopup="true" aria-expanded="false">☺</button><span class="picker" role="group" aria-label="Reactions" hidden>${picker}</span></span></div>`;
}

// A comment's box: who wrote it and when, whether it's edited, their place in
// the repository, a ... menu of what you can do to it, its text, folded when
// it's long, and its reactions
// The ... menu, in GitHub's order: Copy link, Copy Markdown, Quote reply,
// Reference in new issue, then Open on GitHub, which GitHub's own page has
// no need of; below a line, Edit, Hide or Unhide, and Delete, each where you
// may
function commentMenu(c) {
	const issue = c.url && newIssueUrl(c);
	const first = [
		c.url && `<button class="copy-link" data-url="${escapeHtml(c.url)}" title="Copy a link to this comment on GitHub" role="menuitem">Copy link</button>`,
		`<button class="copy-markdown" title="Copy this comment's Markdown" role="menuitem">Copy Markdown</button>`,
		`<button class="quote-reply" data-author="${escapeHtml(c.author)}" title="Reply, quoting this comment" role="menuitem">Quote reply</button>`,
		issue && `<button class="reference-issue" data-url="${escapeHtml(issue)}" title="Open a new issue on GitHub quoting this comment" role="menuitem">Reference in new issue</button>`,
		c.url && `<button class="open-link" data-url="${escapeHtml(c.url)}" title="Open this comment on GitHub" role="menuitem">Open on GitHub</button>`,
	].filter(Boolean);
	const second = [
		c.canEdit && `<button class="edit-comment" title="Edit this comment" role="menuitem">Edit</button>`,
		c.canMinimize && (c.minimized ? `<button class="unhide-comment" title="Show this comment again" role="menuitem">Unhide</button>` : `<button class="hide-comment" title="Hide this comment, with a reason" role="menuitem">Hide</button>`),
		c.canDelete && `<button class="delete-comment" title="Delete this comment" role="menuitem">Delete</button>`,
	].filter(Boolean);
	const items = first.join("") + (second.length ? `<hr class="menu-line" role="separator">${second.join("")}` : "");
	return `<span class="more-wrap"><button class="more" title="More actions" aria-label="More actions" aria-haspopup="menu" aria-expanded="false">⋯</button><span class="menu" role="menu" hidden>${items}</span></span>`;
}

function commentHtml(c, now, { author, path: file } = {}) {
	const association = ASSOCIATIONS[c.association];
	const by = c.author === author && c.association !== "OWNER" ? `<span class="badge">Author</span>` : "";
	const body = `<div class="body markdown collapsible" data-key="${escapeHtml(c.id)}">${c.bodyHtml}</div>`;
	return (
		`<article class="comment" data-id="${escapeHtml(c.id)}">${avatarHtml({ login: c.author, avatar: c.avatar })}<div class="bubble">` +
		`<header>${nameHtml({ login: c.author, avatar: c.avatar })} <span class="muted">${agoHtml(c.at, now)}${c.edited ? " · edited" : ""}</span>` +
		(file ? `<code class="path">${escapeHtml(file)}</code>` : "") +
		`<span class="grow"></span>${c.pending ? `<span class="badge pending">Pending</span>` : ""}${by}${association ? `<span class="badge">${association}</span>` : ""}` +
		`${commentMenu(c)}</header>` +
		// A hidden comment shows only why, as GitHub's page does, until opened
		(c.minimized ? `<details class="minimized" data-key="hidden-${escapeHtml(c.id)}"><summary>This comment was marked as ${escapeHtml(c.minimized)}. <span class="link">Show comment</span></summary>${body}</details>` : body) +
		reactionsHtml(c.id, c.reactions, c.canReact) +
		`<div class="comment-error fail" role="alert"></div>` +
		`<textarea class="source" hidden>${escapeHtml(c.body)}</textarea></div></article>`
	);
}

// The lines a review comment's conversation is on, as GitHub's page shows
// them above it: the last lines of the diff GitHub keeps with the comment,
// up to the one commented on, each with its numbers and whether it was
// added or removed
function hunkLines(hunk) {
	const lines = String(hunk || "").replace(/\r\n/g, "\n").split("\n");
	const head = (lines[0] || "").match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
	if (!head) return [];
	let [left, right] = [Number(head[1]), Number(head[2])];
	const out = [];
	for (const line of lines.slice(1)) {
		if (line.startsWith("\\")) continue;
		const sign = line[0];
		const text = line.slice(1);
		if (sign === "-") out.push({ kind: "removed", left: left++, text });
		else if (sign === "+") out.push({ kind: "added", right: right++, text });
		else out.push({ kind: "same", left: left++, right: right++, text });
	}
	return out;
}
const SNIPPET_LINES = 4;
function snippetHtml(hunk) {
	const rows = hunkLines(hunk).slice(-SNIPPET_LINES);
	if (!rows.length) return "";
	const sign = { removed: "-", added: "+", same: " " };
	return (
		`<table class="hunk">` +
		rows.map((r) => `<tr class="${r.kind}"><td class="n">${r.left || ""}</td><td class="n">${r.right || ""}</td><td class="sign">${sign[r.kind]}</td><td class="code">${escapeHtml(r.text) || " "}</td></tr>`).join("") +
		`</table>`
	);
}
// The lines a conversation on the new side is on, as the file has them at
// the comment's commit, for Suggest Change to put in its box
function commentedLines(c) {
	const t = c.conversation;
	if (!t || t.side !== "right" || c.outdated || !t.line) return undefined;
	const rows = hunkLines(c.hunk).filter((r) => r.right);
	const lines = rows.filter((r) => r.right >= t.start && r.right <= t.line).map((r) => r.text);
	return lines.length === t.line - t.start + 1 ? lines : undefined;
}

// A review comment's conversation, as GitHub's Conversation tab draws it:
// the file and its lines above, the first comment and every reply under it,
// then a box to reply, with Attach File…, Suggest Change on lines of the new
// side, and Resolve or Unresolve Conversation. On an open conversation the
// box offers Resolve Conversation while it is empty, and Reply and Resolve
// once it has text, as the rendered Markdown page does
function threadHtml(c, replies, now, author) {
	const t = c.conversation;
	const lines = commentedLines(c);
	const resolve = t.canResolve && !c.resolved
		? `<button type="button" class="resolve-thread" data-on="1" title="Mark this conversation resolved on GitHub">Resolve Conversation</button>`
		: t.canUnresolve && c.resolved
			? `<button type="button" class="resolve-thread" title="Open this conversation again on GitHub">Unresolve Conversation</button>`
			: "";
	const replyResolve = t.canResolve && !c.resolved ? `<button type="button" class="reply-resolve" title="Reply, then mark this conversation resolved on GitHub">Reply and Resolve</button>` : "";
	const reply = t.canReply
		? `<form class="reply-box open"><div class="box">${WRITE_TABS}<textarea placeholder="Reply..." aria-label="Reply"></textarea>${PREVIEW}</div>` +
			`<div class="actions"><span class="thread-error fail" role="alert"></span>${ATTACH_BUTTON}${lines ? SUGGEST_BUTTON : ""}<span class="grow"></span>${resolve}${replyResolve}<button type="submit" class="primary reply-post" title="Reply (⌘Enter)">Reply</button></div></form>`
		: resolve
			? `<div class="actions"><span class="thread-error fail" role="alert"></span><span class="grow"></span>${resolve}</div>`
			: "";
	const attrs = lines ? ` data-start="${Number(t.start)}" data-end="${Number(t.line)}" data-lines="${escapeHtml(JSON.stringify(lines))}"` : "";
	return (
		`<div class="thread" data-thread="${escapeHtml(t.id)}"${attrs}>` +
		`<div class="thread-file"><code class="path">${escapeHtml(c.path || "")}</code>${c.outdated ? `<span class="badge outdated">Outdated</span>` : ""}</div>` +
		snippetHtml(c.hunk) +
		`<div class="thread-comments">${[c, ...replies].map((r) => commentHtml(r, now, { author })).join("")}</div>` +
		(t.more ? `<p class="muted more-replies"><a href="${escapeHtml(c.url || "")}">${t.more} more ${t.more === 1 ? "reply" : "replies"} on GitHub</a></p>` : "") +
		reply +
		`</div>`
	);
}

// A row of the timeline that isn't a comment: its mark, who did it, what
// they did, and when
const eventRow = (mark, cls, person, what, at, now, extra = "") =>
	`<div class="event"><span class="icon ${cls}">${mark}</span>${avatarHtml(person)}<span class="what">${nameHtml(person)} ${what} <span class="muted">${agoHtml(at, now)}</span></span>${extra}</div>`;

const code = (text) => `<code>${escapeHtml(text)}</code>`;
const link = (url, text) => (url ? `<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>` : escapeHtml(text));
const names = (list) => list.map((n) => `<b>${escapeHtml(n)}</b>`).join(list.length > 2 ? ", " : " and ").replace(/, (?=[^,]*$)/, ", and ");
const labelHtml = (l) => `<span class="label" style="--label: #${escapeHtml(l.color)}">${escapeHtml(l.name)}</span>`;

// What each event says, after who did it, and its mark: e.targets are the
// people, teams or labels of events of one kind run together
const EVENTS = {
	LabeledEvent: ["#", "muted", (e) => `added ${e.labels.map(labelHtml).join(" ")} label${e.labels.length === 1 ? "" : "s"}`],
	UnlabeledEvent: ["#", "muted", (e) => `removed ${e.labels.map(labelHtml).join(" ")} label${e.labels.length === 1 ? "" : "s"}`],
	AssignedEvent: ["@", "muted", (e) => (e.targets.length === 1 && e.targets[0] === e.actor ? "self-assigned this" : `assigned ${names(e.targets)}`)],
	UnassignedEvent: ["@", "muted", (e) => (e.targets.length === 1 && e.targets[0] === e.actor ? "removed their assignment" : `unassigned ${names(e.targets)}`)],
	ReviewRequestedEvent: ["◎", "muted", (e) => `requested a review from ${names(e.targets)}`],
	ReviewRequestRemovedEvent: ["◎", "muted", (e) => `removed the request for review from ${names(e.targets)}`],
	ReviewDismissedEvent: ["⊘", "muted", (e) => `dismissed ${names(e.targets)}'s review${e.message ? `: ${escapeHtml(e.message)}` : ""}`],
	HeadRefForcePushedEvent: ["⇅", "muted", (e) => `force-pushed the branch from ${code(e.before)} to ${code(e.after)}`],
	BaseRefForcePushedEvent: ["⇅", "muted", (e) => `force-pushed the base branch from ${code(e.before)} to ${code(e.after)}`],
	HeadRefDeletedEvent: ["⌫", "muted", (e) => `deleted the ${code(e.ref)} branch`],
	HeadRefRestoredEvent: ["↶", "muted", () => "restored the head branch"],
	BaseRefChangedEvent: ["⇄", "muted", (e) => `changed the base branch from ${code(e.from)} to ${code(e.to)}`],
	RenamedTitleEvent: ["✎", "muted", (e) => `changed the title <s>${escapeHtml(e.from)}</s> <b>${escapeHtml(e.to)}</b>`],
	MergedEvent: ["⑂", "merged", (e) => `merged commit ${e.commit ? link(e.commit.url, e.commit.short) : ""} into ${code(e.ref)}`],
	ClosedEvent: ["✕", "fail", () => "closed this"],
	ReopenedEvent: ["↺", "pass", () => "reopened this"],
	ReadyForReviewEvent: ["◉", "muted", () => "marked this pull request as ready for review"],
	ConvertToDraftEvent: ["◌", "muted", () => "marked this pull request as draft"],
	AutoMergeEnabledEvent: ["⏵", "muted", () => "enabled auto-merge"],
	AutoMergeDisabledEvent: ["⏸", "muted", () => "disabled auto-merge"],
	AddedToMergeQueueEvent: ["≡", "muted", () => "added this pull request to the merge queue"],
	RemovedFromMergeQueueEvent: ["≡", "muted", () => "removed this pull request from the merge queue"],
	MilestonedEvent: ["⚑", "muted", (e) => `added this to the <b>${escapeHtml(e.milestone)}</b> milestone`],
	DemilestonedEvent: ["⚑", "muted", (e) => `removed this from the <b>${escapeHtml(e.milestone)}</b> milestone`],
	LockedEvent: ["⊝", "muted", () => "locked this conversation"],
	UnlockedEvent: ["⊝", "muted", () => "unlocked this conversation"],
	CommentDeletedEvent: ["✕", "muted", () => "deleted a comment"],
	DeployedEvent: ["▲", "muted", (e) => `deployed to <b>${escapeHtml(e.environment)}</b>${e.deployment ? ` ${deploymentState(e.deployment)}${viewDeployment(e.deployment)}` : ""}`],
	CrossReferencedEvent: ["↗", "muted", (e) => `mentioned this in ${link(e.source.url, `#${e.source.number} ${e.source.title}`)}`],
	ReferencedEvent: ["↗", "muted", (e) => `added a commit that referenced this ${link(e.commit.url, e.commit.short)} <span class="muted">${escapeHtml(e.commit.headline || "")}</span>`],
};
// Events of these kinds by one person within a minute run together into one
// row, as GitHub's page shows them
const JOINED = { LabeledEvent: "label", UnlabeledEvent: "label", AssignedEvent: "target", UnassignedEvent: "target", ReviewRequestedEvent: "target", ReviewRequestRemovedEvent: "target" };

// What a review says it did, and its mark
const REVIEW_EVENTS = {
	APPROVED: ["✓", "pass", "approved these changes"],
	CHANGES_REQUESTED: ["±", "fail", "requested changes"],
	COMMENTED: ["◉", "muted", "reviewed"],
	DISMISSED: ["⊘", "muted", "reviewed"],
	PENDING: ["◌", "pending", "started a review"],
};

// The run of commits pushed together: who added how many, then one row each
function commitsHtml(commits, now) {
	const people = [...new Set(commits.flatMap((c) => c.authors.map((a) => a.login)).filter(Boolean))];
	const first = commits[0].authors[0] || {};
	const who = first.login || "someone";
	const others = people.length > 1 ? " and others" : "";
	const rows = commits
		.map((c) => {
			const avatars = c.authors.slice(0, 2).map((a) => avatarHtml(a)).join("");
			const checks = c.checks ? `<span class="dot ${c.checks}" title="${checkState(c.checks).checks}">${markOf(c.checks)}</span>` : `<span class="dot"></span>`;
			return `<li class="commit"><span class="avatars">${avatars}</span><span class="headline">${link(c.url, c.headline)}</span>${c.verified ? `<span class="verified">Verified</span>` : ""}${checks}<a class="sha" href="${escapeHtml(c.url)}">${escapeHtml(c.short)}</a></li>`;
		})
		.join("");
	const head = eventRow("↑", "muted", { ...first, login: who }, `${others ? `<span class="muted">and others</span> ` : ""}added ${commits.length} commit${commits.length === 1 ? "" : "s"}`, commits[commits.length - 1].at, now);
	return `<div class="commits">${head}<ul>${rows}</ul></div>`;
}

// A review: what it did, its overall comment, then each comment it left on
// a file
// A resolved or outdated review comment folded to one line, as GitHub's page
// folds it, with Show and Hide opening it in place
function foldedHtml(c, html) {
	if (!c.resolved && !c.outdated) return html;
	const what = c.resolved ? `${c.resolvedBy ? `<b>${escapeHtml(c.resolvedBy)}</b> marked` : "Marked"} this conversation as resolved.` : "This comment is on code that has since changed.";
	const kind = c.resolved ? "resolved" : "outdated";
	return (
		`<details class="folded ${kind}" data-key="fold-${escapeHtml(c.id)}"><summary title="Show or hide this ${kind} conversation"><span class="what">${what}</span>` +
		(c.path ? `<code class="path">${escapeHtml(c.path)}</code>` : "") +
		(c.outdated ? `<span class="badge outdated">Outdated</span>` : "") +
		`<span class="grow"></span><span class="link show">Show ${kind}</span><span class="link hide">Hide ${kind}</span></summary>${html}</details>`
	);
}

// threads: each conversation's comments after its first, by the
// conversation, for those whose first comment is on the page; a reply is
// drawn there, under the comment it answers, and not with its own review
function reviewHtml(r, now, author, threads = new Map()) {
	const [mark, cls, said] = REVIEW_EVENTS[r.state] || REVIEW_EVENTS.COMMENTED;
	const body = r.body && r.body.trim() ? commentHtml(r, now, { author }) : "";
	const comments = r.comments
		.filter((c) => !(c.thread && !c.conversation && threads.has(c.thread)))
		.map((c) => foldedHtml(c, c.conversation ? threadHtml(c, threads.get(c.thread) || [], now, author) : commentHtml(c, now, { author, path: c.path })))
		.join("");
	const more = r.more ? `<p class="muted more">${r.more} more comment${r.more === 1 ? "" : "s"} in this review on GitHub - ${link(r.url, "open it")}</p>` : "";
	// A review that only replied to conversations drawn elsewhere, with
	// nothing of its own to say, isn't shown again, as on GitHub
	if (!body && !comments && !more && r.comments.length && r.state === "COMMENTED") return "";
	return `<div class="review-item">${eventRow(mark, cls, { login: r.author, avatar: r.avatar }, said, r.at, now)}${body || comments ? `<div class="nested">${body}${comments}${more}</div>` : ""}</div>`;
}

// Each conversation's replies, in the order written, by the conversation,
// for every conversation whose first comment is on the page
function threadReplies(items) {
	const review = items.filter((i) => i.kind === "review").flatMap((i) => i.comments);
	const firsts = new Set(review.filter((c) => c.conversation).map((c) => c.thread));
	const replies = new Map([...firsts].map((id) => [id, []]));
	const given = new Map(review.filter((c) => c.conversation && c.replies).map((c) => [c.thread, c.replies]));
	for (const [id, list] of given) replies.set(id, [...list]);
	for (const c of review) if (c.thread && !c.conversation && replies.has(c.thread) && !replies.get(c.thread).some((r) => r.id === c.id)) replies.get(c.thread).push(c);
	for (const list of replies.values()) list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	return replies;
}

// The timeline as GitHub's page shows it: commits pushed together run as
// one block, events of one kind by one person within a minute run as one
// row, a merge's own closing isn't shown again, and where you last looked
// is marked with View changes
function timelineHtml(o, now) {
	const out = [];
	const items = o.timeline || o.comments || [];
	const threads = threadReplies(items);
	for (let i = 0; i < items.length; i++) {
		const item = items[i];
		if (item.kind === "commit") {
			const run = [item];
			while (items[i + 1] && items[i + 1].kind === "commit") run.push(items[++i]);
			out.push(commitsHtml(run, now));
		} else if (item.kind === "comment") out.push(commentHtml(item, now, { author: o.author }));
		else if (item.kind === "review") out.push(reviewHtml(item, now, o.author, threads));
		else if (item.kind === "marker") {
			const button = item.since ? `<button class="view-changes" data-since="${escapeHtml(item.since)}" title="Open the files changed since you last viewed it">View changes</button>` : "";
			out.push(`<div class="event marker"><span class="icon new">+</span><span class="what"><b>New changes since you last viewed</b></span>${button}</div>`);
		} else if (item.kind === "event" && EVENTS[item.event]) {
			const previous = items[i - 1];
			if (item.event === "ClosedEvent" && previous && previous.event === "MergedEvent") continue;
			const joined = { ...item, targets: item.target ? [item.target] : [], labels: item.label ? [item.label] : [] };
			const near = (next) => next && next.kind === "event" && next.event === item.event && next.actor === item.actor && Math.abs(Date.parse(next.at) - Date.parse(item.at)) < 60000;
			if (JOINED[item.event])
				while (near(items[i + 1])) {
					const next = items[++i];
					if (next.target && !joined.targets.includes(next.target)) joined.targets.push(next.target);
					if (next.label) joined.labels.push(next.label);
				}
			const [mark, cls, says] = EVENTS[item.event];
			out.push(eventRow(mark, cls, { login: item.actor, avatar: item.avatar }, says(joined), item.at, now));
		}
	}
	return out.join("");
}

// How big it is, as GitHub's tabs count it
function sizeHtml(o) {
	const parts = [];
	if (o.commitCount !== undefined) parts.push(`${o.commitCount} commit${o.commitCount === 1 ? "" : "s"}`);
	if (o.changedFiles !== undefined) parts.push(`${o.changedFiles} file${o.changedFiles === 1 ? "" : "s"} changed`);
	if (o.additions !== undefined) parts.push(`<span class="pass">+${o.additions}</span> <span class="fail">−${o.deletions}</span>`);
	return parts.length ? `<div class="size muted">${parts.join(" · ")}</div>` : "";
}

// What the overview says of its branches: what an open one wants to merge,
// when a merged one was merged, when a closed one was closed
function branchesHtml(o, now) {
	const open = o.state !== "MERGED" && o.state !== "CLOSED";
	const base =
		open && o.canEdit
			? `<button class="base" data-edit="base" title="Change the base branch" aria-label="${escapeHtml(o.base)}, change the base branch">${escapeHtml(o.base)}</button>`
			: `<code>${escapeHtml(o.base)}</code>`;
	const branches = `<code>${escapeHtml(o.head)}</code> into ${base}`;
	if (o.state === "MERGED") return `merged ${branches} <span class="muted">· ${agoHtml(o.merged || o.created, now)}</span>`;
	if (o.state === "CLOSED") return `wanted to merge ${branches} <span class="muted">· closed ${agoHtml(o.closed || o.created, now)}</span>`;
	return `wants to merge ${branches} <span class="muted">· opened ${agoHtml(o.created, now)}</span>`;
}

const METHOD_LABELS = { SQUASH: "Squash and merge", MERGE: "Create a merge commit", REBASE: "Rebase and merge" };
// What each merge method does, for the question Merge asks first
const MERGE_DETAILS = { SQUASH: "GitHub squashes its commits into one.", MERGE: "GitHub adds a merge commit.", REBASE: "GitHub adds its commits one by one." };

// Where its merge stands, as GitHub's merge box says it: each line a state
// and what it says
function mergeStatus(o) {
	const lines = [];
	if (o.conflict) lines.push(["fail", "This branch has conflicts that must be resolved"]);
	if (o.state === "DRAFT") lines.push(["muted", "This pull request is still a draft"]);
	const checks = { SUCCESS: ["pass", "All checks have passed"], FAILURE: ["fail", "Some checks were not successful"], ERROR: ["fail", "Some checks were not successful"], PENDING: ["pending", "Some checks haven't completed yet"], EXPECTED: ["pending", "Some checks haven't completed yet"] }[o.checksState];
	lines.push(checks || ["muted", "No checks"]);
	const review = { APPROVED: ["pass", "Changes approved"], CHANGES_REQUESTED: ["fail", "Changes requested"], REVIEW_REQUIRED: ["pending", "Review required"] }[o.reviewDecision];
	if (review) lines.push(review);
	if (o.mergeState === "BLOCKED" && !o.conflict) lines.push(["fail", "Merging is blocked by the branch's rules"]);
	if (o.canUpdateBranch && !o.conflict) lines.push(["pending", `This branch is out-of-date with ${o.base || "the base branch"}`]);
	if (o.autoMerge) lines.push(["pass", `Auto-merge is on, set by ${o.autoMerge.by}: it will ${(METHOD_LABELS[o.autoMerge.method] || "merge").toLowerCase()} once its requirements are met`]);
	return lines;
}

// Why its merge can't go ahead now, as GitHub's merge box words it, or
// undefined when it can: conflicts, failing checks, or the branch's rules
function blockedBy(o) {
	if (o.conflict) return "Resolve its conflicts before merging";
	if (["FAILURE", "ERROR"].includes(o.checksState)) return "Merging waits for its checks to pass";
	if (o.mergeState !== "BLOCKED") return undefined;
	if (o.reviewDecision === "CHANGES_REQUESTED") return "Merging waits for the changes asked for";
	if (o.reviewDecision === "REVIEW_REQUIRED") return "Merging waits for an approving review";
	return "The branch's rules block merging";
}

// Whether you may merge it past the branch's rules: GitHub says so for an
// admin of its branch protection, and a repository admin is who a ruleset
// lets past by default; never past conflicts
function canBypass(o) {
	return !o.conflict && (o.canAdmin || o.isAdmin);
}

// Where an open pull request stands, in one line under its title, as
// GitHub's header shows it: its checks, its review, and whether it can merge
function statusLine(o) {
	if (o.state !== "OPEN" && o.state !== "DRAFT") return "";
	const count = (state) => o.checks.filter((c) => c.state === state).length;
	const [failing, running] = [count("fail"), count("pending")];
	const parts = [];
	if (failing) parts.push(["fail", `${markOf("fail")} ${failing} failing check${failing === 1 ? "" : "s"}`]);
	else if (running) parts.push(["pending", `${markOf("pending")} ${running} check${running === 1 ? "" : "s"} running`]);
	else if (o.checks.length) parts.push(["pass", `${markOf("pass")} checks passed`]);
	const review = { APPROVED: ["pass", "approved"], CHANGES_REQUESTED: ["fail", "changes requested"], REVIEW_REQUIRED: ["pending", "review required"] }[o.reviewDecision];
	if (review) parts.push(review);
	if (o.state === "DRAFT") parts.push(["muted", "draft"]);
	else if (o.conflict) parts.push(["fail", "conflicts"]);
	else if (blockedBy(o)) parts.push(["fail", "blocked"]);
	else if (o.mergeState === "CLEAN") parts.push(["pass", "ready to merge"]);
	if (!parts.length) return "";
	return `<div class="statusline" role="status">${parts.map(([cls, text]) => `<span class="${cls}">${escapeHtml(text)}</span>`).join('<span class="muted"> · </span>')}</div>`;
}

// Below the conversation of an open pull request: a review box, which submits
// Markdown Diff's pending review on this window's branch, then a merge box as
// GitHub's. You can't approve or ask for changes on your
// own. A merged one offers to delete its branch while it's there; a closed
// one has neither.
function actionsHtml(o, { here, login, pending = 0, draft = "", now = Date.now() }) {
	// Where its branch was deployed sits right above the merge box, as on GitHub
	const deployed = deploymentsHtml(o, now);
	if (o.state === "MERGED") return deployed + (o.headRefId ? `<section class="merge"><div class="actions start"><button data-act="deleteBranch" title="Delete this pull request's branch on GitHub">Delete branch</button></div><div id="actError" class="fail" role="alert"></div></section>` : "");
	// A closed one can be opened again by whoever can change it
	if (o.state === "CLOSED") return deployed + (o.canEdit ? `<section class="merge"><div class="actions start"><button data-act="reopen" class="primary" title="Open this closed pull request again">Reopen pull request</button></div><div id="actError" class="fail" role="alert"></div></section>` : "");
	const own = !!login && o.author === login;
	const review =
		`<section class="review${pending ? " pending" : ""}"><h2>Review</h2>` +
		(here ? (pending ? `<div class="bar" role="status"><span class="count">${pending}</span>pending comment${pending === 1 ? "" : "s"}</div>` : `<p class="muted">No pending comments</p>`) : "") +
		`<div class="box">${WRITE_TABS}<textarea id="reviewText" placeholder="Overall comment (optional)" aria-label="Overall comment">${escapeHtml(draft)}</textarea>${PREVIEW}</div>` +
		`<div class="actions"><span id="reviewError" class="fail" role="alert"></span>${ATTACH_BUTTON}` +
		(here && pending ? `<button data-review="DISCARD" title="Delete your pending review and its comments">Discard review</button>` : "") +
		`<span class="grow"></span><button data-review="COMMENT" class="primary" title="Send your review as comments, neither approving nor asking for changes (⌘Enter)">Comment</button>` +
		(own ? "" : `<button data-review="APPROVE" title="Send your review, approving it">Approve</button><button data-review="REQUEST_CHANGES" title="Send your review, asking for changes before it merges">Request changes</button>`) +
		`</div></section>`;
	const status = mergeStatus(o)
		.map(([cls, text]) => `<li class="${cls}"><span class="mark">${markOf(cls)}</span>${escapeHtml(text)}</li>`)
		.join("");
	const methods = (o.methods && o.methods.length ? o.methods : ["MERGE"]).map((m) => `<option value="${m}">${METHOD_LABELS[m]}</option>`).join("");
	// A blocked merge is a plain button that can't be pressed, with why; an
	// admin can still merge past the branch's rules, but never past conflicts
	const blocked = blockedBy(o);
	// Waiting on checks or reviews, it can be set to merge by itself once
	// they're met, as GitHub's Enable auto-merge does; never past conflicts
	const auto = o.autoMerge
		? o.canStopAutoMerge
			? `<button data-act="disableAutoMerge" title="Stop it merging by itself once its checks and reviews are met">Disable auto-merge</button>`
			: ""
		: blocked && !o.conflict && o.canAutoMerge
			? `<button data-act="enableAutoMerge" class="primary" title="Merge by itself once its checks and reviews are met">Enable auto-merge</button>`
			: "";
	const merge = blocked
		? `<button data-act="merge" disabled data-blocked title="${escapeHtml(blocked)}">Merge pull request</button>` +
			auto
		: `<button data-act="merge" class="primary" title="Merge it into ${escapeHtml(o.base || "the base branch")} with the method picked">Merge pull request</button>${auto}`;
	const update =
		(o.canUpdateBranch && !o.conflict ? `<button data-act="updateBranch" title="Merge ${escapeHtml(o.base || "the base branch")} into this branch on GitHub">Update branch</button>` : "") +
		(o.conflict ? `<button data-act="resolveConflicts" title="Merge ${escapeHtml(o.base || "the base branch")} into this branch here, and open its conflicts in the merge editor">Resolve in VS Code</button>` : "");
	const controls =
		o.state === "DRAFT"
			? `<button data-act="ready" class="primary" title="Mark this draft ready, so reviewers are asked">Ready for review</button>${update}`
			: `<select id="method" aria-label="Merge method">${methods}</select>${merge}${update}` +
				(o.headRefId ? `<label class="delete"><input type="checkbox" id="deleteBranch" checked> Delete branch</label>` : "");
	const reason = blocked && o.state !== "DRAFT" ? `<div class="reason fail" role="note">${escapeHtml(blocked)}</div>` : "";
	// As on GitHub, who may merge past the branch's rules ticks a box that
	// turns the greyed Merge into Bypass rules and merge
	const bypass =
		blocked && o.state !== "DRAFT" && canBypass(o)
			? `<label class="bypass"><input type="checkbox" id="bypass"> Merge without waiting for requirements to be met (bypass rules)</label>`
			: "";
	return (
		review +
		deployed +
		`<section class="merge"><h2>Merge</h2><ul class="status">${status}</ul>` +
		`<div class="actions start">${controls}<span class="grow"></span>${o.state === "OPEN" && o.canEdit ? `<button data-act="convertToDraft" title="Mark it as still in progress">Convert to draft</button>` : ""}<button data-act="close" title="Close it without merging">Close pull request</button></div>${reason}${bypass}<div id="actError" class="fail" role="alert"></div></section>`
	);
}

// The page's body for an overview, now being the time its ages are counted
// from and branch this window's branch; login is who's signed in and pending
// the comments waiting in your review of this window's branch. The whole page
// names the pull request to its right-click menu, with its state and whether
// it's this window's branch, which pick the menu's entries.
function overviewBody(o, now, branch, { login, pending, draft } = {}) {
	const open = o.state === "OPEN" || o.state === "DRAFT";
	const menu = JSON.stringify({ webviewSection: "overview", number: o.number, url: o.url, state: o.state.toLowerCase(), here: open && !!branch && o.head === branch, preventDefaultContextMenuItems: true });
	const [stateLabel, stateClass] = STATES[o.state] || [o.state, "open"];
	const checks =
		(o.checks.length ? o.checks.map((c) => checkHtml(c, open)).join("") : `<li class="muted">No checks</li>`) +
		(o.checksMore ? `<li class="muted more-checks"><a href="${escapeHtml(`${o.url}/checks`)}">${o.checksMore} more ${o.checksMore === 1 ? "check" : "checks"} on GitHub</a></li>` : "");
	const reviewers = o.reviewers.length
		? o.reviewers
				.map((r) => {
					const [label, cls] = REVIEWS[r.state] || [r.state.toLowerCase(), "muted"];
					const before = r.previous && (REVIEWS[r.previous] || [r.previous.toLowerCase()])[0];
					// Someone who has reviewed can be asked again, as GitHub's ↻ does
					const again =
						open && !r.team && r.state !== "REQUESTED" && r.state !== "PENDING" && r.login !== o.author && r.login !== login
							? `<button class="icon rerequest" data-rerequest="${escapeHtml(r.login)}" title="Re-request review from ${escapeHtml(r.login)}" aria-label="Re-request review from ${escapeHtml(r.login)}">↻</button>`
							: "";
					// An approval or a request for changes can be dismissed by whoever
					// can write to the repository
					const dismiss =
						open && o.canDismiss && r.reviewId && [r.state, r.previous].some((state) => state === "APPROVED" || state === "CHANGES_REQUESTED")
							? `<button class="icon dismiss" data-dismiss="${escapeHtml(r.reviewId)}" data-login="${escapeHtml(r.login)}" title="Dismiss ${escapeHtml(r.login)}'s review" aria-label="Dismiss ${escapeHtml(r.login)}'s review">✕</button>`
							: "";
					return `<li>${r.team ? avatarHtml({ avatar: r.avatar }) : avatarHtml(r)}${r.team ? `<span class="who">${escapeHtml(r.login)}</span>` : nameHtml(r, "span")}<span class="${cls}">${escapeHtml(label)}</span>${before ? `<span class="muted"> · previously ${escapeHtml(before)}</span>` : ""}${again}${dismiss}</li>`;
				})
				.join("")
		: `<li class="muted">No reviewers</li>`;
	const labels = o.labels.map((l) => `<span class="label" style="--label: #${escapeHtml(l.color)}">${escapeHtml(l.name)}</span>`).join("");
	// An open one's reviewers and labels can be changed from the side column
	const edit = (what, title) => (open ? `<button class="edit" data-edit="${what}" title="${title}" aria-label="${title}">Edit</button>` : "");
	const timeline = timelineHtml(o, now);
	const assignees = (o.assignees || []).length ? o.assignees.map((a) => `<li>${avatarHtml(a)}${nameHtml(a, "span")}</li>`).join("") : `<li class="muted">No one assigned</li>`;
	const milestone = o.milestone ? link(o.milestone.url, o.milestone.title) : `<span class="muted">No milestone</span>`;
	// The issues it closes once merged, each with its state, and its
	// repository when it's another one's
	const issues = (o.linkedIssues || []).length
		? o.linkedIssues
				.map((i) => {
					const where = i.repo && o.url && !o.url.toLowerCase().includes(`/${i.repo.toLowerCase()}/`) ? i.repo : "";
					const cls = i.state === "open" ? "pass" : "muted";
					return `<li class="issue"><span class="mark ${cls}">${i.state === "open" ? "◉" : "✓"}</span>${link(i.url, `${where}#${i.number} ${i.title}`)} <span class="muted">${escapeHtml(i.state)}</span></li>`;
				})
				.join("")
		: `<li class="muted">Closes no issue</li>`;
	// Its title and description can be changed while it's open, by whoever
	// GitHub lets
	const editable = open && o.canEdit;
	const editForm = editable
		? `<form id="editForm" hidden><input id="editTitle" aria-label="Title" value="${escapeHtml(o.title)}">` +
			`<div class="box">${WRITE_TABS}<textarea id="editBody" placeholder="Add a description" aria-label="Description">${escapeHtml(o.body || "")}</textarea>${PREVIEW}</div>` +
			`<div class="actions"><span id="editError" class="fail" role="alert"></span>${ATTACH_BUTTON}<span class="grow"></span><button type="button" class="cancel-edit" title="Leave the title and description as they were (Escape)">Cancel</button><button type="submit" class="primary" id="saveEdit" title="Save (⌘Enter)">Save</button></div></form>`
		: "";
	return `<div class="overview" data-vscode-context="${escapeHtml(menu)}"><header class="top">
<h1>${escapeHtml(o.title)} <a class="number" href="${escapeHtml(o.url)}">#${o.number}</a>${editable ? ` <button class="edit-title" title="Edit the title and description">Edit</button>` : ""}</h1>
${editForm}
<div class="meta"><span class="state ${stateClass}">${stateLabel}</span>${open && o.conflict ? `<span class="state conflict">Merge conflict</span>` : ""}
${avatarHtml({ login: o.author, avatar: o.avatar })}${nameHtml({ login: o.author, avatar: o.avatar })} ${branchesHtml(o, now)}</div>
<div id="baseError" class="fail" role="alert"></div>
${sizeHtml(o)}
${statusLine(o)}
${labels ? `<div class="labels">${labels}</div>` : ""}
</header>
<div class="columns">
<main>
<section class="description"><div class="markdown">${o.bodyHtml || `<p class="muted">No description.</p>`}</div>${reactionsHtml(o.id, o.reactions, o.canReact && !!o.id)}<div class="comment-error fail" role="alert"></div></section>
<section class="conversation"><h2>Conversation</h2><div class="timeline">${timeline || `<p class="muted">No comments yet.</p>`}</div>
<form id="add"><div class="box">${WRITE_TABS}<textarea id="text" placeholder="Leave a comment" aria-label="Leave a comment"></textarea>${PREVIEW}</div><div class="actions"><span id="error" class="fail"></span>${ATTACH_BUTTON}<span class="grow"></span><button type="submit" id="post" title="Comment (⌘Enter)">Comment</button></div></form>
</section>
${actionsHtml(o, { here: open && !!branch && o.head === branch, login, pending, draft, now })}
</main>
<aside>
<h2>Reviewers${edit("reviewers", "Request or remove reviewers")}</h2><ul class="people">${reviewers}</ul>
<h2>Assignees${edit("assignees", "Assign or unassign people")}</h2><ul class="people">${assignees}</ul>
<h2>Labels${edit("labels", "Edit labels")}</h2><div class="labels side">${labels || `<span class="muted">None yet</span>`}</div>
<h2>Milestone</h2><div class="milestone">${milestone}</div>
<h2>Linked issues</h2><ul class="issues">${issues}</ul>
<h2>Checks${o.headOid ? `<button class="edit" data-all-runs title="Open every check of the last commit in a tab" aria-label="Show Checks">Show Checks</button>` : ""}</h2><ul class="checks">${checks}</ul>
<div id="sideError" class="fail"></div>
</aside>
</div></div>`;
}

// The people @ suggests, in GitHub's order: the pull request's author, its
// reviewers, who commented and whose commits it holds, then who can be
// assigned in the repository. A commit author with no GitHub account is left
// out, since its name isn't a login
function mentionPeople(o, assignable = []) {
	const people = new Map();
	const add = (login, avatar, name = "") => {
		if (!login || login === "ghost" || people.has(login.toLowerCase())) return;
		people.set(login.toLowerCase(), { login, name, avatar: avatar || "" });
	};
	if (o) {
		add(o.author, o.avatar);
		for (const r of o.reviewers || []) if (!r.team) add(r.login, r.avatar);
		for (const item of o.timeline || []) {
			if (item.kind === "comment" || item.kind === "review") add(item.author, item.avatar);
			for (const c of item.comments || []) add(c.author, c.avatar);
		}
		for (const item of o.timeline || []) if (item.kind === "commit") for (const a of item.authors || []) if (a.avatar && !a.git) add(a.login, a.avatar);
	}
	for (const p of assignable) {
		const had = people.get(String(p.login).toLowerCase());
		if (had) had.name = had.name || p.name || "";
		else add(p.login, p.avatar, p.name || "");
	}
	return [...people.values()];
}

// The boxes you write in, which list, undo and colour as the rendered
// Markdown page's comment boxes do (see shared/comment-box.js)
const COMMENT_BOXES = "#text, #reviewText, #editBody, .comment-edit textarea, .reply-box textarea";

// The find box's script on the overview and the Actions page: the page's
// text, closed sections' too, each opened when its match is gone to
const PAGE_FIND = (`const findHooks = { root: () => document.getElementById("page"), pinned: () => 0, unfold: () => {}, opens: "details" };\n` + findScript({ listen: true })).replace(/<\/script/gi, "<\\/script");

function overviewPage({ cspSource, nonce, style, script, body, colours = {}, reviewBox = false, drafts = {} }) {
	// The tabs, preview and Attach File… a comment box has, for the boxes the
	// page opens itself, such as a comment's edit
	const parts = `const BOX_PARTS = ${JSON.stringify({ tabs: WRITE_TABS, preview: PREVIEW, attach: ATTACH_BUTTON })};\n`;
	const boxes = (parts + SEND_GUARD_SCRIPT + commentBoxScript(COMMENT_BOXES, COMMENT_BOXES)).replace(/<\/script/gi, "<\\/script");
	return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} https: data:; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${style}"><style>${COMMENT_BOX_CSS}
${BOX_TOOLS_CSS}
${FIND_CSS}
${TIP_CSS}
${PEOPLE_CSS}
${CHECK_STATE_CSS}
${colourRules(colours)}</style></head>
<body${reviewBox ? " data-review-box" : ""}${Object.keys(drafts).length ? ` data-drafts="${escapeHtml(JSON.stringify(drafts))}"` : ""}><div id="stale" role="status" hidden><span class="stale-text"></span><button type="button" class="stale-retry">Retry</button></div><div id="page">${body}</div>${findBoxHtml()}<script nonce="${nonce}">${boxes}</script><script nonce="${nonce}" src="${script}"></script><script nonce="${nonce}">${PEOPLE_SCRIPT.replace(/<\/script/gi, "<\\/script")}</script><script nonce="${nonce}">${PAGE_FIND}</script><script nonce="${nonce}">${TIP_SCRIPT}</script></body></html>`;
}

// Preview: a comment box's text as its comment will show, rendered as VS
// Code renders Markdown, and a suggested change as the commented lines and
// the lines in their place, as the rendered Markdown page shows it
async function previewHtml(o, { body, thread }, render = (text) => vscode.commands.executeCommand("markdown.api.render", text)) {
	const first = o && thread ? (o.timeline || []).flatMap((i) => (i.kind === "review" ? i.comments : [])).find((c) => c.conversation && c.conversation.id === thread) : undefined;
	const lines = (first && commentedLines(first)) || [];
	const start = (first && first.conversation.start) || 1;
	try {
		const parts = await Promise.all(suggestionParts(body || "").map((p) => (p.suggestion ? suggestionHtml(lines, start, p.suggestion) : render(lineBreaks(p.text)))));
		return withUploadedImages(parts.join(""));
	} catch (err) {
		return `<p class="fail">Couldn't preview: ${escapeHtml(err.message)}</p>`;
	}
}

// What went wrong, from what was being done and GitHub's answer, or
// undefined when nothing did
const failed = (what, { error }) => (error ? `${what}: ${error}` : undefined);

// How long typing rests before GitHub is asked for the branches matching it
const SEARCH_MS = 250;

// A branch picked from the repository's: { name }, { error } when they can't
// be listed, or undefined. Past the hundred GitHub lists at once, it's asked
// again for those matching what's typed.
async function pickBranch(source, wanted, title) {
	const picker = vscode.window.createQuickPick();
	Object.assign(picker, { title, placeholder: "Pick the branch it merges into", busy: true });
	let turn = 0;
	let timer;
	let all;
	let more = false;
	const rows = (names, searched) => names.filter(wanted).map((name) => ({ label: name, name, alwaysShow: searched }));
	const search = async () => {
		const text = picker.value ? picker.value.trim() : "";
		const mine = ++turn;
		picker.busy = true;
		const found = await source.branchChoices(text).catch((err) => ({ error: err.message }));
		if (mine !== turn) return;
		picker.busy = false;
		picker.items = found.error ? [{ label: `Couldn't search the branches: ${found.error}`, alwaysShow: true }] : rows(found.branches, true);
	};
	const typed = () => {
		clearTimeout(timer);
		turn++;
		if (!all || !more) return;
		const text = picker.value.trim();
		picker.busy = !!text;
		if (text) timer = setTimeout(search, SEARCH_MS);
		else picker.items = rows(all);
	};
	try {
		return await new Promise((resolve) => {
			picker.onDidHide(() => resolve(undefined));
			picker.onDidAccept(() => {
				const [row] = picker.selectedItems;
				if (row && row.name) resolve({ name: row.name });
			});
			picker.onDidChangeValue(typed);
			picker.show();
			source.branchChoices("").then(
				(found) => {
					if (found.error) return resolve({ error: found.error });
					all = found.branches;
					more = found.more;
					picker.busy = false;
					picker.items = rows(all);
					if (picker.value) typed();
				},
				(err) => resolve({ error: err.message }),
			);
		});
	} finally {
		clearTimeout(timer);
		turn++;
		picker.dispose();
	}
}

// The scheme of a check's log tab, which can't be edited
const LOG_SCHEME = "pullRequests-log";

const SKELETON = `<header class="top"><div class="skeleton wide"></div><div class="skeleton"></div></header><div class="skeleton block"></div><div class="skeleton block"></div>`;

// Whether two texts are the same but for what a textarea does to one: its
// line endings made plain and a blank first line dropped
const plainText = (text) =>
	String(text || "")
		.replace(/\r\n?/g, "\n")
		.replace(/^\n/, "");
const sameText = (a, b) => plainText(a) === plainText(b);

// The text typed in the overview's boxes, per pull request (see prune.js)
const DRAFTS_KEY = "overviewDrafts";
const withoutUploads = (text) => String(text || "").replace(/!\[Uploading [^\]]*…\]\(\)/g, "");

// A draft's text told apart from what's typed since, without saying it
const digestOf = ({ text = "", title = "" } = {}) => crypto.createHash("sha1").update(JSON.stringify([withoutUploads(text), title])).digest("hex");

class Overviews {
	// source(): the GitHub source of the open repository, or undefined;
	// branch(): this window's branch; owner: login() and dir() of the list,
	// changed() once a pull request is merged, closed or reviewed, and the
	// review draft kept for the next window: draft(number) and
	// draftChanged(number, text)
	constructor(context, source, branch = () => undefined, owner = {}) {
		this.context = context;
		this.source = source;
		this.branch = branch;
		this.owner = { login: () => undefined, dir: () => undefined, changed: () => {}, baseChanged: () => {}, draft: () => "", draftChanged: () => {}, ...owner };
		this.panels = new Map();
		this.dir = path.join(context.globalStorageUri.fsPath, "overviews");
		// Check logs shown, by their tab's address, until the tab closes; one
		// opened again, as after a reload, asks GitHub again
		this.logs = new Map();
		this.logChanged = new vscode.EventEmitter();
		context.subscriptions.push(
			vscode.workspace.registerTextDocumentContentProvider(LOG_SCHEME, { onDidChange: this.logChanged.event, provideTextDocumentContent: (uri) => this.logText(uri) }),
			vscode.workspace.onDidCloseTextDocument((doc) => doc.uri.scheme === LOG_SCHEME && this.logs.delete(doc.uri.toString())),
		);
	}

	cacheFile(repo, number) {
		return path.join(this.dir, `${repo.replace("/", "_")}_${number}.json`);
	}

	saved(repo, number) {
		try {
			return JSON.parse(fs.readFileSync(this.cacheFile(repo, number), "utf8"));
		} catch {
			return undefined;
		}
	}

	save(repo, overview) {
		try {
			fs.mkdirSync(this.dir, { recursive: true });
			fs.writeFileSync(this.cacheFile(repo, overview.number), JSON.stringify(overview));
		} catch {}
	}

	keyOf(page) {
		return `${this.source().repo}#${page.overview.number}`;
	}

	// What's typed and not sent in the boxes of pull request `key`, by box:
	// { text, title }, kept for the next window
	drafts(key) {
		const state = this.context.globalState;
		const kept = (state && (state.get(DRAFTS_KEY) || {})[key]) || {};
		const held = this.held(key);
		return Object.fromEntries(
			Object.entries(kept)
				.filter(([box, draft]) => !held.some((m) => m.box === box && m.digest === digestOf(draft)))
				.map(([box, draft]) => [box, { ...draft, text: withoutUploads(draft.text) }]),
		);
	}

	// What's being sent from pull request `key` by a window that has gone:
	// its text stays out of its box until GitHub has answered
	held(key) {
		return jobsOf(this.context)
			.metas()
			.filter((m) => m.key === key);
	}

	// The review box's kept text
	reviewDraft(key, number) {
		const text = this.owner.draft(number) || "";
		return text && this.held(key).some((m) => m.box === "review" && m.digest === digestOf({ text })) ? "" : text;
	}

	// The draft of box as it's sent
	sending(key, box, draft) {
		const kept = box === "review" ? { text: this.owner.draft(Number(key.split("#")[1])) || "" } : (this.context?.globalState?.get(DRAFTS_KEY) || {})[key]?.[box];
		return { meta: { key, box, digest: digestOf(kept && kept.text ? kept : draft) }, copy: draft.text };
	}

	// What came of a send whose window had gone. Taken by GitHub, its text is
	// dropped, unless more was typed since; refused, it's back in its box,
	// and true says so.
	settle({ key, box, digest, base }, failed) {
		const number = Number(key.split("#")[1]);
		if (base) {
			const shown = this.panels.get(key);
			if (!failed) {
				this.owner.changed();
				Promise.resolve(this.owner.baseChanged(number, base)).catch(() => {});
			}
			if (shown && shown.refresh) Promise.resolve(shown.refresh()).catch(() => {});
			return false;
		}
		const review = box === "review";
		const kept = review ? { text: this.owner.draft(number) || "" } : ((this.context.globalState.get(DRAFTS_KEY) || {})[key] || {})[box];
		if (!kept || (digest && digestOf(kept) !== digest)) return false;
		const open = this.panels.get(key);
		if (!failed) {
			if (review) this.owner.draftChanged(number, "");
			else this.setDraft(key, box);
		} else if (open && !review) open.panel.webview.postMessage({ type: "drafts", drafts: { [box]: this.drafts(key)[box] } });
		if (open && open.refresh) Promise.resolve(open.refresh()).catch(() => {});
		return failed;
	}

	// The text kept of box, "review" for the review box's
	keptDraft(key, box) {
		const text = box === "review" && this.owner.draft(Number(key.split("#")[1]));
		return box === "review" ? text && { text } : (this.context.globalState?.get(DRAFTS_KEY) || {})[key]?.[box];
	}

	// What GitHub took from box, `text`, dropped, `sent` being what was kept as
	// it was sent; another window's text for the same box stays. More typed since stays, without what was sent before it; an edit,
	// which is saved whole, stays whole
	dropSent(key, box, sent, text) {
		const kept = this.keptDraft(key, box);
		if (!kept || !sent || sent.text.trim() !== String(text || "").trim()) return;
		const whole = box === "description" || box.startsWith("edit:");
		const same = digestOf(kept) === digestOf(sent);
		const left = same ? "" : !whole && kept.text.startsWith(sent.text) ? kept.text.slice(sent.text.length).trimStart() : kept.text;
		const rest = same || (!whole && !left) ? undefined : { ...kept, text: left };
		if (box === "review") this.owner.draftChanged(Number(key.split("#")[1]), rest ? rest.text : "");
		else this.setDraft(key, box, rest);
	}

	setDraft(key, box, draft) {
		const state = this.context.globalState;
		if (!state) return;
		const all = { ...(state.get(DRAFTS_KEY) || {}) };
		const boxes = { ...all[key] };
		if (!draft && !boxes[box]) return;
		if (draft) boxes[box] = draft;
		else delete boxes[box];
		if (Object.keys(boxes).length) all[key] = boxes;
		else delete all[key];
		state.update(DRAFTS_KEY, all);
	}

	// The overview in front asked for again, from Refresh in its title
	refreshActive() {
		const page = [...this.panels.values()].find((p) => p.panel.active);
		return page && page.refresh();
	}

	// Every open overview asked for again, as part of a shared Refresh
	refreshAll() {
		return Promise.all([...this.panels.values()].filter((p) => p.refresh).map((p) => p.refresh()));
	}

	// The overview of pull request `number`, in its own tab, opened again
	// when it's already open; in `column`, as beside the one in front. With
	// reviewBox, the page scrolls to its review box with the cursor in its
	// overall comment, as GitHub's Finish your review does
	async open(number, title, column = vscode.ViewColumn.Active, { reviewBox = false } = {}) {
		const source = this.source();
		if (!source) return;
		const key = `${source.repo}#${number}`;
		const open = this.panels.get(key);
		if (open) {
			open.panel.reveal(column);
			if (reviewBox) open.panel.webview.postMessage({ type: "reviewBox" });
			return open.refresh();
		}
		const media = vscode.Uri.joinPath(this.context.extensionUri, "media");
		const panel = vscode.window.createWebviewPanel("pullRequests.overview", `#${number}${title ? `: ${title}` : ""}`, column, {
			enableScripts: true,
			localResourceRoots: [media],
			retainContextWhenHidden: true,
		});
		panel.iconPath = vscode.Uri.joinPath(media, "this-pull-request.svg");
		const page = { panel, shown: undefined, closed: false };
		this.panels.set(key, page);
		panel.onDidDispose(() => ((page.closed = true), this.panels.delete(key)));
		const setDraft = (box, draft) => this.setDraft(key, box, draft);
		// Text left by a file that was still uploading when its window went
		const left = this.owner.draft(number) || "";
		if (withoutUploads(left) !== left) this.owner.draftChanged(number, withoutUploads(left));
		// A tab closed while GitHub was answering is sent nothing, and what
		// follows the answer, such as the list's refresh, still runs
		const post = (msg) => !page.closed && panel.webview.postMessage(msg);
		// The people @ suggests, sent again when the pull request's own change
		let peopleSent;
		const sendPeople = () => {
			const people = mentionPeople(page.overview, page.assignable);
			const sent = JSON.stringify(people);
			if (!people.length || sent === peopleSent) return;
			peopleSent = sent;
			post({ type: "people", people });
		};
		const draw = (overview) => {
			if (!overview || page.closed) return;
			const body = overviewBody(overview, Date.now(), this.branch(), { login: this.owner.login(), pending: page.pending, draft: this.reviewDraft(key, number) });
			if (body === page.shown) return;
			page.shown = body;
			page.overview = overview;
			panel.title = `#${overview.number}: ${overview.title}`;
			post({ type: "render", html: body });
		};
		panel.webview.html = overviewPage({
			reviewBox,
			drafts: this.drafts(key),
			cspSource: panel.webview.cspSource,
			nonce: crypto.randomBytes(16).toString("base64"),
			style: panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "overview.css")),
			script: panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "overview.js")),
			colours: (() => {
				try {
					return markdownColours(vscode);
				} catch {
					return {};
				}
			})(),
			body: (() => {
				const saved = this.saved(source.repo, number);
				if (!saved) return SKELETON;
				page.shown = overviewBody(saved, Date.now(), this.branch(), { login: this.owner.login(), draft: this.reviewDraft(key, number) });
				page.overview = saved;
				return page.shown;
			})(),
		});
		page.asked = refreshGate();
		let turns = 0;
		let drawnTurn = 0;
		page.refresh = async () => {
			page.asked.mark();
			const turn = ++turns;
			page.pending = await this.pending(number);
			const { overview, error } = await source.overview(number);
			// Answered after a later refresh, it's what GitHub had before that one
			if (turn < drawnTurn) return;
			if (!error) drawnTurn = turn;
			if (error) {
				if (!page.overview) post({ type: "render", html: `<p class="fail">Couldn't load #${number}: ${escapeHtml(error)}</p>` });
				// What's shown stays, said to be what GitHub had before
				else post({ type: "stale", error });
				return;
			}
			this.save(source.repo, overview);
			draw(overview);
			sendPeople();
			post({ type: "stale" });
		};
		// Coming back to the tab asks GitHub again, at most once every REFRESH_GAP_MS
		panel.onDidChangeViewState((e) => e.webviewPanel.visible && !quiet() && page.asked() && page.refresh());
		panel.webview.onDidReceiveMessage(async (msg) => {
			if (msg.type === "link" && /^https?:/i.test(msg.href)) return vscode.env.openExternal(vscode.Uri.parse(msg.href));
			if (msg.type === "copyLink" && /^https:\/\//.test(msg.url || "")) {
				await vscode.env.clipboard.writeText(msg.url);
				return vscode.window.setStatusBarMessage("Link copied", 3000);
			}
			if (msg.type === "copyMarkdown" && typeof msg.text === "string") {
				await vscode.env.clipboard.writeText(msg.text);
				return vscode.window.setStatusBarMessage("Markdown copied", 3000);
			}
			if (msg.type === "mentionQuery" && typeof msg.q === "string") return post({ type: "morePeople", q: msg.q, people: await this.mentionChoices(source, msg.q) });
			if (msg.type === "profile" && typeof msg.login === "string") return post({ type: "profile", login: msg.login, profile: await this.profile(source, msg.login) });
			if (msg.type === "reviewDraft") return this.owner.draftChanged(number, msg.text || "");
			if (msg.type === "retry") return page.refresh();
			// Escape in a changed edit: asked before what was typed goes
			if (msg.type === "dropEdit") {
				const what = msg.what === "description" ? "the title and description" : "this comment";
				const drop = await ask(vscode, `Discard your changes to ${what}?`, "Discard Changes");
				return post({ type: "dropEdit", what: msg.what, id: msg.id, drop });
			}
			if (msg.type === "boxDraft") return setDraft(String(msg.box), msg.text || msg.title !== undefined ? { text: String(msg.text || ""), ...(msg.title === undefined ? {} : { title: String(msg.title) }), ...(msg.base ? { base: msg.base } : {}) } : undefined);
			if (msg.type === "preview") return post({ type: "preview", id: msg.id, html: await previewHtml(page.overview, msg) });
			if (msg.type === "upload") return post({ type: "uploaded", id: msg.id, ...(await this.upload(msg)) });
			// A reply to a review comment's conversation, or the conversation
			// resolved or opened again: the answer goes back to its box
			if (msg.type === "replyThread" || msg.type === "resolveThread") {
				const sent = this.keptDraft(key, `reply:${msg.thread}`);
				const error = await this.onThread(page, msg);
				const replied = msg.type === "replyThread" && !!msg.replied;
				if (replied) this.dropSent(key, `reply:${msg.thread}`, sent, msg.body);
				if (replied || error === undefined) this.commentsChanged(page);
				post(answerTo(msg, { type: "threadActed", thread: msg.thread, kind: msg.type, error, ...(replied && error !== undefined ? { replied } : {}) }));
				if (error === undefined) await page.refresh();
				return;
			}
			if (msg.type === "viewChanges") return this.viewChanges(page.overview, msg.since);
			if (msg.type === "log") return this.showLog(msg.runId, msg.name, number);
			// A check's run, or every run of the last commit, on the Actions page
			if (msg.type === "openRun" || msg.type === "allRuns") {
				const o = page.overview;
				if (!o || !o.headOid) return;
				return vscode.commands.executeCommand("pullRequests.showActions", { sha: o.headOid, number: o.number, title: o.title, runId: msg.type === "openRun" ? Number(msg.runId) : undefined, job: msg.type === "openRun" ? msg.name : undefined });
			}
			if (msg.type === "editPullRequest") {
				const sent = this.keptDraft(key, "description");
				const error = await this.edit(page, msg);
				if (!error) this.dropSent(key, "description", sent, msg.body);
				post(answerTo(msg, { type: "edited", error }));
				if (error === undefined) {
					vscode.window.setStatusBarMessage(`#${number} saved`, 3000);
					await page.refresh();
					this.owner.changed();
				}
				return;
			}
			if (msg.type === "comment") {
				const id = page.overview && page.overview.id;
				const sent = this.keptDraft(key, "text");
				const [{ error }] = id ? await together(source, [["addComment", id, msg.body]], this.sending(key, "text", { text: msg.body })) : [{ error: "the pull request hasn't loaded yet" }];
				if (!error) this.dropSent(key, "text", sent, msg.body);
				post(answerTo(msg, { type: "posted", error: error && `GitHub didn't take the comment: ${error}` }));
				if (!error) {
					vscode.window.setStatusBarMessage("Comment posted", 3000);
					await page.refresh();
				}
			}
			// A conversation comment changed, deleted or reacted to: the
			// answer goes back to that comment's box
			if (["editComment", "deleteComment", "react", "minimize", "unminimize"].includes(msg.type)) {
				const sent = this.keptDraft(key, `edit:${msg.id}`);
				const error = await this.onComment(page, msg);
				if (error === undefined && msg.type === "editComment") this.dropSent(key, `edit:${msg.id}`, sent, msg.body);
				if (error === undefined && msg.type === "deleteComment") setDraft(`edit:${msg.id}`);
				if (error === undefined && this.onReviewComment(page, msg)) this.commentsChanged(page);
				post(answerTo(msg, { type: "commentActed", id: msg.id, subject: msg.subject, kind: msg.type, error }));
				if (error === undefined) await page.refresh();
				return;
			}
			if (["review", "discardReview", "merge", "mergeAdmin", "close", "ready", "deleteBranch", "rerun", "editReviewers", "editLabels", "editAssignees", "editBase", "rerequest", "enableAutoMerge", "disableAutoMerge", "updateBranch", "convertToDraft", "reopen", "dismissReview", "resolveConflicts"].includes(msg.type)) {
				const sent = this.keptDraft(key, "review");
				const error = await this.act(page, msg);
				const side = ["rerun", "editReviewers", "editLabels", "editAssignees", "rerequest", "dismissReview"].includes(msg.type);
				const box = ["review", "discardReview"].includes(msg.type) ? { box: "review", keep: msg.type === "discardReview" } : msg.type === "editBase" ? { box: "base" } : {};
				// The page's button says it's working until the page is drawn
				// again with GitHub's answer
				if (error === undefined) {
					// A review sent empties the kept draft
					if (msg.type === "review") this.dropSent(key, "review", sent, msg.body);
					try {
						await page.refresh();
					} catch {}
				}
				post(answerTo(msg, { type: "acted", error, ...(side ? { side } : {}), ...box }));
				if (error === undefined) this.owner.changed();
			}
		});
		await page.refresh();
		// The people @ suggests in the page's comment boxes (see
		// shared/comment-box.js): the pull request's own people first, then who
		// can be assigned, asked once per tab without holding up the page
		page.people = Promise.resolve(source.assigneeChoices ? source.assigneeChoices() : {})
			.then((choices) => {
				if (!choices.users) return;
				page.assignable = choices.users.map(({ login, name }) => ({ login, name: name || "" }));
				sendPeople();
			})
			.catch(() => {});
	}

	// The people of the repository who can be mentioned and match what was
	// typed after @, asked of GitHub once per repository and word
	async mentionChoices(source, q) {
		if (!source.mentionChoices || !/^[\w-]{1,39}$/.test(q)) return [];
		const key = `${source.repo}\n${q.toLowerCase()}`;
		this.mentions = this.mentions || new Map();
		if (!this.mentions.has(key)) {
			const asked = Promise.resolve(source.mentionChoices(q.toLowerCase()))
				.then((found) => {
					if (!found || !found.users) throw new Error((found && found.error) || "no people");
					return found.users;
				})
				.catch(() => (this.mentions.delete(key), []));
			this.mentions.set(key, asked);
		}
		return this.mentions.get(key);
	}

	// The name, bio, company and place GitHub has for a login, for the card
	// shown on its avatar, asked of GitHub once per login
	async profile(source, login) {
		if (!source.profile || !/^[\w-]{1,39}$/.test(login)) return {};
		const key = login.toLowerCase();
		this.profiles = this.profiles || new Map();
		if (!this.profiles.has(key))
			this.profiles.set(
				key,
				Promise.resolve(source.profile(login))
					.then((found) => (found && !found.error ? found : {}))
					.catch(() => ({})),
			);
		return this.profiles.get(key);
	}

	// What changed since the commit you last looked at: in VS Code, as one
	// diff of every file, when it's this window's branch and git has both
	// commits; otherwise GitHub's page of those changes
	async viewChanges(o, since) {
		if (!o || !since || !/^[0-9a-f]{7,40}$/i.test(since)) return;
		if (o.head === this.branch()) {
			let opened = false;
			try {
				opened = await vscode.commands.executeCommand("pullRequests.openChangesSince", since, o.headOid, o.number);
			} catch {}
			if (opened) return;
		}
		return vscode.env.openExternal(vscode.Uri.parse(`${o.url}/files/${since}..${o.headOid || ""}`));
	}

	// The comments waiting in your review, when the pull request is this
	// window's branch's, where Markdown Diff keeps the review
	async pending(number) {
		const dir = this.owner.dir();
		if (!dir) return 0;
		try {
			const state = await vscode.commands.executeCommand("reviewComments.reviewState", dir);
			return (state && state.number === number && state.pending) || 0;
		} catch {
			return 0;
		}
	}

	// What the review and merge boxes ask: undefined once done, null when you
	// said no, or what went wrong. Merging and closing are confirmed first.
	async act(page, msg) {
		const o = page.overview;
		const source = this.source();
		if (!o || !source) return "the pull request hasn't loaded yet";
		const here = o.head === this.branch();
		// Discard review, by Markdown Diff, which owns the pending review and
		// asks first
		if (msg.type === "discardReview") {
			if (!here) return "only the review on this window's branch can be discarded here";
			let chosen;
			try {
				chosen = await vscode.commands.executeCommand("reviewComments.finishReview", { folder: this.owner.dir(), discard: true });
			} catch (err) {
				return `GitHub didn't take the discard: ${err.message}`;
			}
			return chosen && chosen.discard ? undefined : null;
		}
		if (msg.type === "review") {
			const sending = this.sending(this.keyOf(page), "review", { text: msg.body });
			if (here) {
				let answer;
				try {
					answer = await vscode.commands.executeCommand("reviewComments.submitReview", { folder: this.owner.dir(), event: msg.event, body: msg.body, jobs: jobsOf(this.context).dir, meta: sending.meta });
				} catch (err) {
					answer = { error: err.message };
				}
				return failed("GitHub didn't take the review", answer || {});
			}
			return failed("GitHub didn't take the review", (await together(source, [["submitReview", o.id, msg.event, msg.body]], sending))[0]);
		}
		if (msg.type === "merge" || msg.type === "mergeAdmin") {
			const admin = msg.type === "mergeAdmin";
			if (admin ? !canBypass(o) : blockedBy(o)) return admin ? "only an admin can merge past the branch's rules" : blockedBy(o);
			const detail = [MERGE_DETAILS[msg.method] || MERGE_DETAILS.MERGE, admin && "It doesn't wait for the branch's rules.", msg.deleteBranch && o.headRefId && `Then GitHub deletes ${o.head}.`].filter(Boolean).join(" ");
			if (!(await ask(vscode, `Merge #${o.number} into ${o.base}?`, "Merge", detail))) return null;
			const steps = [admin ? ["mergeAdmin", o.number, msg.method || "MERGE"] : ["merge", o.id, msg.method], ...(msg.deleteBranch && o.headRefId ? [["deleteBranch", o.headRefId]] : [])];
			const [mergedAs, deleted] = await together(source, steps);
			const merged = failed("GitHub didn't merge it", mergedAs);
			if (merged) return merged;
			if (msg.deleteBranch && o.headRefId) {
				const kept = failed("Merged, but the branch wasn't deleted", deleted || {});
				// Merged all the same: the page shows it merged, with Delete
				// branch to try again and why it failed under it
				if (kept) {
					await page.refresh();
					this.owner.changed();
					return kept;
				}
			}
			vscode.window.setStatusBarMessage(`#${o.number} merged`, 3000);
			return undefined;
		}
		if (msg.type === "close") return failed("GitHub didn't close it", await source.close(o.id));
		if (msg.type === "ready") return failed("GitHub didn't mark it ready", await source.markReady(o.id));
		if (msg.type === "deleteBranch") return o.headRefId ? failed("GitHub didn't delete the branch", await source.deleteBranch(o.headRefId)) : "the branch is already gone";
		if (msg.type === "rerun") {
			if (!(await ask(vscode, `Re-run the failed jobs of ${msg.name || "this check"}?`, "Re-run", "GitHub starts the failed jobs again."))) return null;
			const error = failed("GitHub didn't re-run it", await source.rerunFailed(msg.runId));
			if (!error) vscode.window.setStatusBarMessage(`Re-running the failed jobs of ${msg.name || "the check"}`, 3000);
			return error;
		}
		if (msg.type === "enableAutoMerge") {
			if (o.conflict) return blockedBy(o);
			const how = (METHOD_LABELS[msg.method] || METHOD_LABELS.MERGE).toLowerCase();
			if (!(await ask(vscode, `Enable auto-merge for #${o.number}?`, "Enable Auto-Merge", `GitHub will ${how} once its checks and reviews are met.`))) return null;
			const error = failed("GitHub didn't turn on auto-merge", await source.enableAutoMerge(o.id, msg.method || "MERGE"));
			if (!error) vscode.window.setStatusBarMessage(`#${o.number} will merge once it can`, 3000);
			return error;
		}
		if (msg.type === "disableAutoMerge") {
			const error = failed("GitHub didn't turn off auto-merge", await source.disableAutoMerge(o.id));
			if (!error) vscode.window.setStatusBarMessage(`#${o.number} no longer merges by itself`, 3000);
			return error;
		}
		if (msg.type === "updateBranch") {
			if (!(await ask(vscode, `Update ${o.head} with the latest ${o.base}?`, "Update Branch", `GitHub merges ${o.base} into ${o.head}, adding a merge commit. Pull it here afterwards.`))) return null;
			const error = failed("GitHub didn't update the branch", await source.updateBranch(o.id));
			if (!error) vscode.window.setStatusBarMessage(`${o.head} is up to date with ${o.base}`, 3000);
			return error;
		}
		if (msg.type === "rerequest") {
			if (!msg.login) return "nobody to ask";
			const error = failed(`GitHub didn't ask ${msg.login} again`, await source.setReviewers(o.number, { add: { users: [msg.login], teams: [] }, remove: { users: [], teams: [] } }));
			if (!error) vscode.window.setStatusBarMessage(`Asked ${msg.login} to review again`, 3000);
			return error;
		}
		if (msg.type === "resolveConflicts") return resolveConflicts({ jobs: jobsOf(this.context), dir: this.owner.dir(), here, number: o.number, base: o.base, head: o.head });
		if (msg.type === "convertToDraft") {
			const error = failed("GitHub didn't make it a draft", await source.convertToDraft(o.id));
			if (!error) vscode.window.setStatusBarMessage(`#${o.number} is a draft`, 3000);
			return error;
		}
		if (msg.type === "reopen") {
			if (o.state !== "CLOSED") return "it isn't closed";
			const error = failed("GitHub didn't reopen it", await source.reopen(o.id));
			if (!error) vscode.window.setStatusBarMessage(`#${o.number} is open again`, 3000);
			return error;
		}
		if (msg.type === "dismissReview") {
			const reviewer = o.reviewers.find((r) => r.reviewId === msg.review);
			if (!reviewer || !o.canDismiss) return "this review can't be dismissed";
			const message = await vscode.window.showInputBox({ title: `Dismiss ${reviewer.login}'s review`, prompt: "Why is it dismissed? GitHub shows this on the pull request.", placeHolder: "A reason" });
			if (message === undefined) return null;
			if (!message.trim()) return "A reason is needed to dismiss a review";
			const error = failed("GitHub didn't dismiss the review", await source.dismissReview(reviewer.reviewId, message.trim()));
			if (!error) vscode.window.setStatusBarMessage(`${reviewer.login}'s review dismissed`, 3000);
			return error;
		}
		if (msg.type === "editAssignees") return this.editAssignees(o, source);
		if (msg.type === "editReviewers") return this.editReviewers(o, source);
		if (msg.type === "editBase") return this.editBase(page, source);
		if (msg.type === "editLabels") return this.editLabels(o, source);
		return "unknown action";
	}

	// A conversation comment's text changed, the comment deleted, or your
	// reaction added or taken off: undefined once done, null when
	// you said no or nothing changed, else what went wrong
	async onComment(page, msg) {
		const source = this.source();
		if (!page.overview || !source) return "the pull request hasn't loaded yet";
		if (msg.type === "react") {
			const subject = msg.subject || msg.id;
			if (!subject || !REACTION_EMOJI[msg.content]) return "unknown reaction";
			return failed(msg.add ? "GitHub didn't add the reaction" : "GitHub didn't take the reaction off", await source.react(subject, msg.content, !!msg.add));
		}
		// A conversation comment, a review, or a comment a review left on a file
		const comment = (page.overview.timeline || []).flatMap((i) => (i.kind === "review" ? [i, ...i.comments.flatMap((c) => [c, ...(c.replies || [])])] : [i])).find((i) => (i.kind === "comment" || i.kind === "review") && i.id === msg.id);
		if (!comment) return "this comment isn't on the page any more";
		if (msg.type === "minimize") {
			if (!comment.canMinimize) return "you can't hide this comment";
			const reason = await vscode.window.showQuickPick(HIDE_REASONS, { title: `Hide ${comment.author}'s comment`, placeHolder: "Why is it hidden?" });
			if (!reason) return null;
			const error = failed("GitHub didn't hide the comment", await source.minimize(comment.id, reason.reason));
			if (!error) vscode.window.setStatusBarMessage("Comment hidden", 3000);
			return error;
		}
		if (msg.type === "unminimize") {
			if (!comment.canMinimize) return "you can't show this comment";
			const error = failed("GitHub didn't show the comment again", await source.unminimize(comment.id));
			if (!error) vscode.window.setStatusBarMessage("Comment shown again", 3000);
			return error;
		}
		if (msg.type === "editComment") {
			if (!comment.canEdit || comment.kind !== "comment") return "you can't change this comment";
			const body = String(msg.body || "");
			if (!body.trim()) return "A comment needs some text";
			if (body === comment.body) return null;
			const { values, error: kept } = await this.overwriting(page, comment.id, { body }, { body: comment.body, ...msg.base });
			if (kept) return kept;
			if (!values) return null;
			const error = failed("GitHub didn't save the comment", (await together(source, [["editComment", comment.id, body]], this.sending(this.keyOf(page), `edit:${comment.id}`, { text: body })))[0]);
			if (!error) vscode.window.setStatusBarMessage("Comment saved", 3000);
			return error;
		}
		if (msg.type === "deleteComment") {
			if (!comment.canDelete || comment.kind !== "comment") return "you can't delete this comment";
			const error = failed("GitHub didn't delete the comment", await source.deleteComment(comment.id));
			if (!error) vscode.window.setStatusBarMessage("Comment deleted", 3000);
			return error;
		}
		return "unknown action";
	}

	// A review comment changed on this branch's pull request: Markdown Diff
	// loads them again, for its pages, list and text diffs showing beside this
	commentsChanged(page) {
		if (!page.overview || page.overview.head !== this.branch()) return;
		Promise.resolve(vscode.commands.executeCommand("reviewComments.refreshComments")).catch(() => {});
	}

	// Whether an action is on a comment a review left on a file
	onReviewComment(page, msg) {
		const id = msg.subject || msg.id;
		return ((page.overview && page.overview.timeline) || []).some((i) => i.kind === "review" && i.comments.some((c) => [c, ...(c.replies || [])].some((r) => r.id === id)));
	}

	// A reply to a review comment's conversation, or the conversation resolved
	// or unresolved: undefined once done, else what went wrong
	async onThread(page, msg) {
		const source = this.source();
		if (!page.overview || !source) return "the pull request hasn't loaded yet";
		const first = (page.overview.timeline || []).flatMap((i) => (i.kind === "review" ? i.comments : [])).find((c) => c.conversation && c.conversation.id === msg.thread);
		if (!first) return "this conversation isn't on the page any more";
		const t = first.conversation;
		if (msg.type === "replyThread") {
			if (!t.canReply) return "you can't reply to this conversation";
			const body = String(msg.body || "");
			if (!body.trim()) return "A reply needs some text";
			if (msg.resolve && !t.canResolve) return "you can't resolve this conversation";
			const steps = [["replyToThread", t.id, body], ...(msg.resolve ? [["resolveThread", t.id, true]] : [])];
			const [replied, resolved] = await together(source, steps, this.sending(this.keyOf(page), `reply:${t.id}`, { text: body }));
			const error = failed("GitHub didn't take the reply", replied || {});
			if (error) return error;
			// The reply is in, whatever comes of resolving
			msg.replied = true;
			// Reply and Resolve: the conversation is resolved once the reply is in
			if (msg.resolve) {
				const unresolved = failed("GitHub took the reply but didn't resolve the conversation", resolved || {});
				if (unresolved) return unresolved;
			}
			vscode.window.setStatusBarMessage(msg.resolve ? "Reply posted and conversation resolved" : "Reply posted", 3000);
			return undefined;
		}
		if (msg.on ? !t.canResolve : !t.canUnresolve) return msg.on ? "you can't resolve this conversation" : "you can't unresolve this conversation";
		const error = failed(msg.on ? "GitHub didn't resolve the conversation" : "GitHub didn't unresolve the conversation", await source.resolveThread(t.id, !!msg.on));
		if (!error) vscode.window.setStatusBarMessage(msg.on ? "Conversation resolved" : "Conversation unresolved", 3000);
		return error;
	}

	// A file pasted, dropped or attached in a comment box, uploaded with your
	// VS Code GitHub sign-in: its Markdown link, or why it failed
	async upload(msg) {
		const source = this.source();
		try {
			if (!source || !source.repositoryId) throw new Error("the pull request hasn't loaded yet");
			const session = await vscode.authentication.getSession("github", ["repo"], { createIfNone: true });
			const [owner, repo] = source.repo.split("/");
			// gh as the source runs it
			const run = async () => {
				const answer = await source.repositoryId();
				if (answer.error) throw new Error(answer.error);
				return String(answer.id);
			};
			const markdown = await uploadInBackground(source.together && jobsOf(this.context), { run, folder: source.dir, repo: { owner, repo }, token: session.accessToken, name: msg.name, type: msg.mime || "application/octet-stream", bytes: Buffer.from(msg.data || "", "base64") });
			vscode.window.setStatusBarMessage(`${msg.name} uploaded`, 3000);
			return { markdown };
		} catch (err) {
			return { markdown: "", error: `Couldn't upload ${msg.name}: ${err.message}` };
		}
	}

	// What an edit saves over GitHub's text as it is now: { values }, a part
	// you didn't change since `base`, what the edit began from, left as GitHub
	// has it. A part changed both there and here is asked about first. Without
	// values there's nothing to save; { error } when it's kept for editing or
	// GitHub couldn't be asked.
	async overwriting(page, id, mine, base) {
		const source = this.source();
		if (!source.currentText) return { values: mine };
		const now = await source.currentText(id);
		if (now.error) return { error: `GitHub couldn't be asked what it has now: ${now.error}` };
		const parts = Object.keys(mine);
		const values = { ...mine };
		for (const part of parts) if (sameText(mine[part], base[part])) values[part] = now[part];
		const unsaved = parts.filter((part) => !sameText(values[part], now[part]));
		const redraw = async () => {
			try {
				await page.refresh();
			} catch {}
		};
		if (!unsaved.length) {
			await redraw();
			return {};
		}
		const clashing = unsaved.filter((part) => !sameText(now[part], base[part]));
		if (!clashing.length) return { values };
		const what = !("title" in mine) ? "comment" : clashing.map((part) => (part === "body" ? "description" : part)).join(" and ");
		const detail = `The ${what} changed on GitHub after you started editing. Cancel goes back to your edit, with its text kept.`;
		if (await ask(vscode, `Overwrite the ${what} on GitHub?`, "Overwrite", detail)) return { values };
		// The page draws GitHub's text under the edit, to compare with
		await redraw();
		return { error: `Not saved: the ${what} changed on GitHub after you started editing` };
	}

	// Its title and description changed to what the edit form has:
	// undefined once done, null when nothing changed, else what went wrong
	async edit(page, msg) {
		const o = page.overview;
		const source = this.source();
		if (!o || !source) return "the pull request hasn't loaded yet";
		const title = String(msg.title || "").trim();
		if (!title) return "A title is needed";
		const body = String(msg.body || "");
		if (title === o.title && body === (o.body || "")) return null;
		const { values, error } = await this.overwriting(page, o.id, { title, body }, { title: o.title, body: o.body || "", ...msg.base });
		if (error) return error;
		return values ? failed("GitHub didn't save it", (await together(source, [["edit", o.id, values]], this.sending(this.keyOf(page), "description", { text: body, title: msg.title })))[0]) : null;
	}

	// A failed GitHub Actions run's log of its failed steps, in a tab of its
	// own that can't be edited
	async showLog(runId, name, number) {
		const source = this.source();
		if (!source || !runId) return;
		const answer = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `Loading the log of ${name || "the check"}…` }, () => source.failedLog(runId));
		if (answer.error) return void vscode.window.showErrorMessage(`Couldn't load the log of ${name || "the check"}: ${answer.error}`);
		if (!answer.log.trim()) return void vscode.window.showInformationMessage(`GitHub has no failed steps' log for ${name || "this check"} yet.`);
		const uri = vscode.Uri.from({ scheme: LOG_SCHEME, path: `/#${number} ${String(name || "check").replace(/[\/]/g, "-")}.log`, query: String(runId) });
		this.logs.set(uri.toString(), answer.log);
		this.logChanged.fire(uri);
		const doc = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(doc, { preview: true });
	}

	async logText(uri) {
		const kept = this.logs.get(uri.toString());
		if (kept !== undefined) return kept;
		const source = this.source();
		if (!source || !/^\d+$/.test(uri.query)) return "";
		const answer = await source.failedLog(uri.query);
		return answer.error ? `Couldn't load the log: ${answer.error}\n` : answer.log;
	}

	// The reviewers asked, picked again from those GitHub suggests, the
	// people who can be assigned and the teams; whoever's picked and wasn't
	// asked is asked, and whoever's unpicked isn't asked any more. Someone
	// who has already reviewed stays a reviewer, as on GitHub.
	async editReviewers(o, source) {
		const choices = await source.reviewerChoices(o.number);
		if (choices.error) return `Couldn't list the reviewers: ${choices.error}`;
		const asked = o.reviewers.filter((r) => r.state === "REQUESTED");
		const askedUsers = asked.filter((r) => !r.team).map((r) => r.login);
		const askedTeams = asked.filter((r) => r.team).map((r) => r.team);
		const reviewed = new Map(o.reviewers.filter((r) => r.state !== "REQUESTED" || r.previous).map((r) => [r.login, r.previous || r.state]));
		const users = choices.users.filter((u) => u.login !== o.author);
		for (const login of askedUsers) if (!users.some((u) => u.login === login)) users.unshift({ login });
		const teams = [...new Set([...askedTeams, ...choices.teams])];
		const items = [
			...users.map((u) => ({
				label: u.login,
				description: [u.suggested && "suggested", reviewed.has(u.login) && (REVIEWS[reviewed.get(u.login)] || [""])[0]].filter(Boolean).join(" · "),
				picked: askedUsers.includes(u.login),
				login: u.login,
			})),
			...teams.map((slug) => ({ label: `$(organization) ${slug}`, description: "team", picked: askedTeams.includes(slug), team: slug })),
		];
		const picked = await vscode.window.showQuickPick(items, { canPickMany: true, title: `Reviewers of #${o.number}`, placeHolder: "Pick who's asked to review" });
		if (!picked) return null;
		const pickedUsers = picked.filter((i) => i.login).map((i) => i.login);
		const pickedTeams = picked.filter((i) => i.team).map((i) => i.team);
		const add = { users: pickedUsers.filter((u) => !askedUsers.includes(u)), teams: pickedTeams.filter((t) => !askedTeams.includes(t)) };
		const remove = { users: askedUsers.filter((u) => !pickedUsers.includes(u)), teams: askedTeams.filter((t) => !pickedTeams.includes(t)) };
		if (![...add.users, ...add.teams, ...remove.users, ...remove.teams].length) return null;
		return failed("GitHub didn't change the reviewers", await source.setReviewers(o.number, { add, remove }));
	}

	// The people assigned, picked again from those who can be; it then has
	// exactly those
	async editAssignees(o, source) {
		const choices = await source.assigneeChoices();
		if (choices.error) return `Couldn't list who can be assigned: ${choices.error}`;
		const has = (o.assignees || []).map((a) => a.login);
		const users = choices.users.map((u) => u.login);
		for (const login of has) if (!users.includes(login)) users.unshift(login);
		const items = users.map((login) => ({ label: login, picked: has.includes(login) }));
		const picked = await vscode.window.showQuickPick(items, { canPickMany: true, title: `Assignees of #${o.number}`, placeHolder: "Pick who's assigned" });
		if (!picked) return null;
		const now = picked.map((i) => i.label);
		const add = now.filter((u) => !has.includes(u));
		const remove = has.filter((u) => !now.includes(u));
		if (!add.length && !remove.length) return null;
		return failed("GitHub didn't change the assignees", await source.setAssignees(o.number, { add, remove }));
	}

	// The labels picked again from the repository's: those ticked are added and
	// those unticked taken off, so a label someone else put on since stays
	async editLabels(o, source) {
		const choices = await source.labelChoices();
		if (choices.error) return `Couldn't list the labels: ${choices.error}`;
		const has = o.labels.map((l) => l.name);
		const known = choices.labels.map((l) => l.name);
		const labels = [...o.labels.filter((l) => !known.includes(l.name)), ...choices.labels];
		const items = labels.map((l) => ({ label: l.name, description: l.description, picked: has.includes(l.name) }));
		const picked = await vscode.window.showQuickPick(items, { canPickMany: true, title: `Labels of #${o.number}`, placeHolder: "Pick its labels" });
		if (!picked) return null;
		const names = picked.map((i) => i.label);
		const add = names.filter((n) => !has.includes(n));
		const remove = has.filter((n) => !names.includes(n));
		if (!add.length && !remove.length) return null;
		return failed("GitHub didn't change the labels", await source.setLabels(o.number, { add, remove }));
	}

	// The branch it merges into, picked from the repository's: its own branch
	// and the one it merges into now left out
	async editBase(page, source) {
		const o = page.overview;
		const picked = await pickBranch(source, (name) => name !== o.base && (o.fork || name !== o.head), `Base of #${o.number}, now ${o.base}`);
		if (!picked) return null;
		if (picked.error) return `Couldn't list the branches: ${picked.error}`;
		if (!(await ask(vscode, `Change the base of #${o.number} from ${o.base} to ${picked.name}?`, "Change Base", "GitHub may remove commits from its timeline, and review comments may become outdated."))) return null;
		const [answer] = await together(source, [["setBase", o.id, picked.name]], { meta: { key: this.keyOf(page), base: picked.name } });
		if (answer.error) return failed("GitHub didn't change the base branch", answer);
		vscode.window.setStatusBarMessage(`#${o.number} now merges into ${picked.name}`, 3000);
		Promise.resolve(this.owner.baseChanged(o.number, picked.name)).catch(() => {});
		return undefined;
	}

	// A pull request's state changed from a row's or an overview's right-click
	// menu, as its merge box would: made ready, a draft again, merged, closed
	// or reopened. It uses the open overview's copy of the pull request, or
	// asks GitHub for one, and draws the overview and the list again after.
	async fromMenu(number, type) {
		const source = this.source();
		if (!source || !number) return;
		const open = this.panels.get(`${source.repo}#${number}`);
		let page = open && open.overview ? open : undefined;
		if (!page) {
			const { overview, error } = await source.overview(number);
			if (error || !overview) return void vscode.window.showErrorMessage(`Couldn't load #${number}: ${error || "GitHub sent nothing"}`);
			page = { overview, refresh: async () => {} };
		}
		const o = page.overview;
		const msg = { type };
		if (type === "merge") {
			const blocked = blockedBy(o);
			if (blocked) return void vscode.window.showErrorMessage(`#${number} can't merge yet: ${blocked}`);
			const methods = o.methods && o.methods.length ? o.methods : ["MERGE"];
			const picked = await vscode.window.showQuickPick(
				methods.map((method) => ({ label: METHOD_LABELS[method] || method, method })),
				{ title: `Merge #${number} into ${o.base || "the base branch"}`, placeHolder: "Pick how it merges" },
			);
			if (!picked) return;
			msg.method = picked.method;
			msg.deleteBranch = !!o.headRefId;
		}
		const error = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `${MENU_WORK[type] || "Updating"} #${number}` }, () => this.act(page, msg));
		if (error === null) return;
		if (error) return void vscode.window.showErrorMessage(`#${number}: ${error}`);
		if (MENU_DONE[type]) vscode.window.setStatusBarMessage(`#${number} ${MENU_DONE[type]}`, 3000);
		if (open) await open.refresh();
		this.owner.changed();
	}
}

// What the status bar says while a right-click menu's change goes to GitHub,
// and once it's done; merging says its own
const MENU_WORK = { ready: "Marking ready", convertToDraft: "Converting to draft", merge: "Merging", close: "Closing", reopen: "Reopening" };
const MENU_DONE = { ready: "is ready for review", close: "is closed" };

module.exports = { PAGE_FIND, HIDE_REASONS, Overviews, mentionPeople, overviewBody, overviewPage, mergeStatus, actionsHtml, statusLine, blockedBy, timelineHtml, deploymentsHtml, commentHtml, threadHtml, hunkLines, commentedLines, previewHtml };
