// The repository's open pull requests in a side bar page, grouped into
// Ready, Ready · Later, Draft and Draft · Later, with its most recently merged or closed ones in a Merged
// and closed group under
// them, the open folder's own marked with ⎇ and drawn in blue,
// each as a block whose second line shows a bar as far along as you've
// viewed its files, when it was last updated, how long it has been open and
// who opened it, sorted by the order picked from the view's sort button. The last list gh
// gave for the repository shows at once, kept per repository so every
// worktree and window shares it, and gh is asked again in the background when
// the view shows, the window comes back into focus, or Refresh is pressed.
// The search box at the top filters the open ones by number, title or author
// and asks GitHub for the merged or closed ones that match, once typing
// pauses.
//
// This Pull Request's title line counts the comments waiting in Markdown
// Diff's pending review (pending-review.js), and Open Overview opens a pull
// request's own overview page (overview.js), whose review box submits it. When gh isn't signed in,
// every view says so, with Sign in and Retry.
require("../shared/tool-path").addToolDirs();
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { refreshGate, FOCUS_GAP_MS } = require("../shared/refresh-gap");
const { Seen, seenFile, seenKey, since, newCount } = require("../shared/seen");
const { prune, markUsed } = require("./prune");
const { orderKey, laterKey, laterOpenKey, arrange, byOrder, move, laterOf, laterKept, laterOpen } = require("./order");
// The groups you put in your own order: Ready and Draft, each with a Later
// group under it kept on this Mac
const ORDERED_GROUPS = ["ready", "ready-later", "draft", "draft-later"];
const LATER_GROUPS = ["ready-later", "draft-later"];
const { ago, at } = require("./ago");
const { newsOf, newsText } = require("./news");
const { ThisPullRequest } = require("./this-pull-request");
const { Overviews } = require("./overview");
const { sharedRefresh } = require("./refresh-all");
const { inBackground } = require("./sends");
const { jobsOf, watchJobs } = require("../shared/background-jobs");
const { FIND_COMMANDS } = require("../shared/find-box");
const { TIP_CSS, TIP_SCRIPT } = require("../shared/tooltip");
const { SEND_GUARD_SCRIPT, answerTo } = require("../shared/send-guard");
const { ActionRuns } = require("./actions");
const { PendingReview } = require("./pending-review");
const { githubSource, repoFromRemote, checksOf, summary, fromGraphql, searchQuery, signedOut } = require("./source-github");
const { inOverlay, revealOverlay, useOverlayStore } = require("../shared/overlay");
const { trackRun, useLimitStore, quiet } = require("../shared/github-limit");
const { limitItem } = require("./limit-item");
const { checkState, CHECK_STATE_CSS } = require("../shared/check-states");
const { fileCommands } = require("./file-commands");

// The list's page in VS Code's floating overlay, from Cmd+5
const OVERLAY_TYPE = "pullRequests.overlay";
// What the page asks that leaves the list, which closes the overlay first
const LEAVES_LIST = new Set(["open", "openOverview", "openOnGitHub", "showMerged", "openMerged", "backToBranch", "createPullRequest"]);

// What a view says when gh isn't signed in, and its buttons
const SIGNED_OUT = "GitHub CLI isn't signed in.";
const SIGN_IN_ACTIONS = [
	{ action: "signIn", label: "Sign in", primary: true },
	{ action: "retry", label: "Retry" },
];

// How long typing has to pause before the search runs
const SEARCH_DELAY = 300;
const LOGIN_KEY = "login";
const MERGED_OPEN_KEY = "mergedOpen";
const SORT_KEY = "sort";
const COLLAPSED_GROUPS_KEY = "collapsedGroups";
// The reviews already told of, per pull request, so each is told once
const REVIEWS_TOLD_KEY = "reviewsTold";
// The head commit each pull request was at when you last opened it here,
// or first saw it, for "pushed since you looked"
const SEEN_HEADS_KEY = "seenHeads";
// What a review says, as its notice words it
const REVIEW_NOTICES = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes on", COMMENTED: "reviewed" };
const REVIEWS_TOLD_KEPT = 50;
const cacheKey = (repo) => `pullRequests:${repo}`;
const mergedCacheKey = (repo) => `pullRequestsMerged:${repo}`;
// How many merged pull requests the Merged group shows, and how many more
// each press of Load more adds
const MERGED_FIRST = 5;
const MERGED_MORE = 10;
// A folder's repository and branch as its last window found them, so a new
// window draws the saved list in the views' first frame, before git answers
const folderKey = (dir) => `pullRequestsFolder:${dir}`;
// How long a window about to reload into a worktree waits for its pull
// request's files and commits before going anyway
const PREPARE_WAIT_MS = 5 * 1000;

function runCommand(command, args, cwd, { maxBuffer = 16 * 1024 * 1024 } = {}) {
	return new Promise((resolve) =>
		execFile(command, args, { cwd, maxBuffer }, (err, out, stderr) =>
			resolve({ err: err && ((stderr || "").trim() || err.message), out: out || "" }),
		),
	);
}

// Every gh answer's count of GitHub's limits kept, for the status bar and
// the background refreshes
const run = trackRun(runCommand);

// The repository's "owner/repo" on GitHub, from origin, which every worktree
// of it shares. Undefined outside a GitHub repository.
async function repoOf(dir) {
	const { out } = await run("git", ["-C", dir, "remote", "get-url", "origin"]);
	return repoFromRemote(out);
}

async function branchOf(dir) {
	const { out } = await run("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"]);
	return out.trim();
}

// Whether a branch is origin's default one, or main or master when git
// doesn't say which that is
async function onDefaultBranch(dir, branch) {
	const { out } = await run("git", ["-C", dir, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
	const named = out.trim().replace(/^origin\//, "");
	return named ? branch === named : branch === "main" || branch === "master";
}

// Whether a pull request has every word typed in its number, title or author
function matches(pr, text) {
	const haystack = `#${pr.number} ${pr.title} ${pr.author || ""}`.toLowerCase();
	return text
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean)
		.every((word) => haystack.includes(word));
}

// The share of its files you've marked viewed, 0 to 100, or undefined
// without files
const percentOf = (pr) => (pr.files ? Math.floor(((pr.viewed || 0) / pr.files) * 100) : undefined);

// "5/12 viewed", or nothing without files
function viewedText(pr) {
	return pr.files ? `${pr.viewed || 0}/${pr.files} viewed` : "";
}

// The orders a group's pull requests can be sorted in; one without files
// sorts after the rest by how much of it is viewed
const byUpdated = (a, b) => Date.parse(b.updated) - Date.parse(a.updated);
const byPercent = (direction) => (a, b) => {
	const [x, y] = [percentOf(a), percentOf(b)];
	if (x === undefined || y === undefined) return (x === undefined) - (y === undefined) || byUpdated(a, b);
	return direction * (x - y) || byUpdated(a, b);
};
const SORTS = [
	{ id: "updated", label: "Recently updated", detail: "Latest activity first", compare: byUpdated },
	{ id: "done", label: "Closest to done", detail: "Most files viewed first", compare: byPercent(-1) },
	{ id: "least", label: "Least reviewed", detail: "Fewest files viewed first", compare: byPercent(1) },
	{ id: "oldest", label: "Oldest open", detail: "Longest open first", compare: (a, b) => Date.parse(a.created) - Date.parse(b.created) },
	{ id: "number", label: "PR number", detail: "Newest first", compare: (a, b) => b.number - a.number },
	{ id: "yours", label: "Your order", detail: "Drag them, or press Alt+Up or Alt+Down; new ones go to the bottom" },
];

// Each author's GitHub picture, drawn round as the Pull Requests extension
// draws it: fetched once into the extension's storage and read from there,
// with the plain icon until it's there or when it can't be fetched
class Avatars {
	constructor(dir, changed) {
		Object.assign(this, { dir, changed, asked: new Set() });
	}
	file(login) {
		return path.join(this.dir, `${login}.svg`);
	}
	// The picture's file, or undefined while it's fetched
	get(login) {
		if (!login || /\[bot\]$|^app\//.test(login)) return undefined;
		if (fs.existsSync(this.file(login))) return vscode.Uri.file(this.file(login));
		if (!this.asked.has(login)) {
			this.asked.add(login);
			this.fetch(login).catch(() => this.asked.delete(login));
		}
		return undefined;
	}
	async fetch(login) {
		const res = await fetch(`https://avatars.githubusercontent.com/${encodeURIComponent(login)}?s=48`);
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const type = (res.headers.get("content-type") || "image/png").split(";")[0];
		const data = Buffer.from(await res.arrayBuffer()).toString("base64");
		fs.mkdirSync(this.dir, { recursive: true });
		fs.writeFileSync(
			this.file(login),
			`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><clipPath id="c"><circle cx="8" cy="8" r="8"/></clipPath><image width="16" height="16" clip-path="url(#c)" href="data:${type};base64,${data}"/></svg>`,
		);
		this.changed();
	}
}

const REVIEW = { APPROVED: "approved", CHANGES_REQUESTED: "changes requested", REVIEW_REQUIRED: "awaiting review" };
// The review words' class on a block, which colours approved and changes
// requested
const REVIEW_CLASSES = { APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "awaiting" };
const reviewHtml = (review, query) => (REVIEW[review] ? ` · <span class="review ${REVIEW_CLASSES[review]}">${marked(REVIEW[review], query)}</span>` : "");
// How a block's checks went, as a mark at its end (see shared/check-states.js)
const CHECK_MARKS = Object.fromEntries(["failing", "running", "passed"].map((k) => [k, [checkState(k).mark, checkState(k).checks]]));
// A pull request's state, as an icon before its checks' mark, and what its
// tooltip says
const STATES = {
	open: "Open",
	draft: "Draft",
	conflict: "Merge conflict",
	merged: "Merged",
	closed: "Closed",
};
function stateOf(pr) {
	if (pr.merged) return "merged";
	if (pr.state === "CLOSED") return "closed";
	if (pr.conflict) return "conflict";
	return pr.draft ? "draft" : "open";
}
const stateHtml = (state, codicons) => `<span class="state ${state}" title="${STATES[state]}">${icon(state, codicons)}</span>`;

const escapeHtml = (text) => String(text == null ? "" : text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Text escaped for the page, with each word of the search marked where it
// matches
function marked(text, query) {
	text = String(text == null ? "" : text);
	const words = (query || "").split(/\s+/).filter(Boolean);
	if (!words.length) return escapeHtml(text);
	const pattern = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
	let out = "";
	let at = 0;
	for (const m of text.matchAll(pattern)) {
		out += `${escapeHtml(text.slice(at, m.index))}<mark>${escapeHtml(m[0])}</mark>`;
		at = m.index + m[0].length;
	}
	return out + escapeHtml(text.slice(at));
}

// The page's icons, drawn in the text colour
const svg = (body) => `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICONS = {
	chevron: svg('<path d="M6 4l4 4-4 4"/>'),
	worktree: svg('<path d="M1.5 3.5h4l1.5 1.5h7.5v7.5h-13z"/>'),
	github: svg('<path d="M9.5 2.5h4v4M13.5 2.5L8 8M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/>'),
	pullRequest: svg('<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H7.5M9 3l-1.5 1.5L9 6"/>'),
	merged: svg('<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="9.5" r="1.5"/><path d="M4.5 5v6M4.5 5c0 3 2 4.5 5.5 4.5"/>'),
	closed: svg('<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M10 4l3 3M13 4l-3 3M11.5 9v2"/>'),
	clear: svg('<path d="M4 4l8 8M12 4l-8 8"/>'),
	overview: svg('<path d="M2.5 2.5h11v11h-11zM5 5.5h6M5 8h6M5 10.5h4"/>'),
	files: svg('<path d="M5.5 1.5h5l3 3v8h-8zM10.5 1.5v3h3M2.5 4.5v10h8"/>'),
};
ICONS.open = ICONS.draft = ICONS.conflict = ICONS.pullRequest;
// The same icons and the checks' marks in VS Code's own icon font, by code
// point: chevron-right, worktree, link-external, the pull request icon,
// close, circle-filled, check, git-merge, git-pull-request-closed, close
// again for clearing the search, then git-pull-request for an open one and
// for one with a merge conflict, drawn orange, git-pull-request-draft for a
// draft, and files for a merged one's files and commits
const CODICONS = {
	open: 0xea64,
	conflict: 0xea64,
	draft: 0xebdb,
	chevron: 0xeab6,
	worktree: 0xec7e,
	github: 0xeb14,
	pullRequest: 0xea64,
	failing: 0xea76,
	running: 0xea71,
	passed: 0xeab2,
	merged: 0xeafe,
	closed: 0xebda,
	clear: 0xea76,
	overview: 0xeb2f,
	files: 0xeaf0,
};
const glyph = (name) => `<span class="codicon" aria-hidden="true">${String.fromCodePoint(CODICONS[name])}</span>`;
// A block's icon-only hover button, named for screen readers too
const actionButton = (action, label, drawn) => `<button data-action="${action}" title="${label}" aria-label="${label}">${drawn}</button>`;
// An icon from the font when the page has it, otherwise the drawn one
const icon = (name, codicons) => (codicons ? glyph(name) : ICONS[name]);

// VS Code's icon font in its install, or undefined when it isn't there
function codiconFont() {
	const file = path.join(vscode.env.appRoot || "", "out", "media", "codicon.ttf");
	return fs.existsSync(file) ? vscode.Uri.file(file) : undefined;
}

const BAR_WIDTH = 36;

// Grey bars in a block's place while its rows are asked for: until the
// first list, so the view is never empty, and in Merged while it loads or
// searches
const SKELETON_ROW =
	'<div class="pr skeleton" aria-hidden="true">' +
	'<div class="line1"><span class="avatar bone"></span><span class="bone wide"></span></div>' +
	'<div class="line2"><span class="bone bar"></span><span class="bone"></span></div></div>';
const SKELETON_BLOCK = `<div class="group" data-group="current"><div class="items">${SKELETON_ROW}</div></div>`;

// One pull request's block: its picture, number and title, the buttons shown
// on hover and its checks' mark, a pill counting the comments written since
// you last opened it, then under the title a bar as far along as you've
// viewed, the share in the bar's colour, and what else is known of it.
// Without `worktree`, it has no Open in Worktree button, as in the This Pull
// Request view, whose window is already on it; with `overview`, an Open
// Overview button, which opening the block then does.
function blockHtml(pr, { branch, login, now, avatar, codicons, news, worktree = true, overview = false, query = "" }) {
	const here = pr.branch === branch;
	const percent = percentOf(pr);
	const stage = percent === undefined ? "" : percent === 0 ? "none" : percent === 100 ? "done" : "partly";
	const classes = ["pr", here && "here", pr.checks === "failing" && "failing"].filter(Boolean).join(" ");
	const context = JSON.stringify({ webviewSection: "pullRequest", number: pr.number, draft: !!pr.draft, preventDefaultContextMenuItems: true });
	const mark = CHECK_MARKS[pr.checks];
	const meta = [
		viewedText(pr),
		`updated ${ago(pr.updated, now)}`,
		`open ${ago(pr.created, now).replace(" ago", "")}`,
		login && pr.author === login ? "you" : pr.author,
	]
		.filter(Boolean)
		.join(" · ");
	const tooltip = [
		here && "This branch",
		...details(pr, now),
		pr.draft && "Draft",
		[pr.checks && `Checks ${pr.checks}`, REVIEW[pr.review]].filter(Boolean).join(", "),
		pr.files ? `${pr.viewed || 0} of ${pr.files} files marked viewed by you` : "",
	]
		.filter(Boolean)
		.join("\n");
	const picture = avatar ? `<img class="avatar" src="${escapeHtml(avatar)}" alt="">` : `<span class="avatar">${icon("pullRequest", codicons)}</span>`;
	const progress =
		percent === undefined
			? ""
			: `<svg class="bar ${stage}" width="${BAR_WIDTH}" height="4" viewBox="0 0 ${BAR_WIDTH} 4"><rect class="track" width="${BAR_WIDTH}" height="4" rx="2"/><rect class="fill" width="${((percent / 100) * BAR_WIDTH).toFixed(1)}" height="4" rx="2"/></svg><span class="percent ${stage}">${percent}%</span>`;
	return (
		`<div class="${classes}" data-number="${pr.number}" role="treeitem" aria-level="2" aria-selected="false" aria-label="${escapeHtml(`#${pr.number} ${pr.title}`)}" title="${escapeHtml(tooltip)}" data-vscode-context="${escapeHtml(context)}">` +
		`<div class="line1">${picture}<span class="title">${here ? "⎇ " : ""}${marked(`#${pr.number}: ${pr.title}`, query)}</span>` +
		(news ? `<span class="new" title="${escapeHtml(news)}" aria-label="${escapeHtml(news)}"></span>` : "") +
		`<span class="actions">${overview ? actionButton("openOverview", "Open Overview", icon("overview", codicons)) : ""}${worktree ? actionButton("open", "Open in Worktree", icon("worktree", codicons)) : ""}${actionButton("openOnGitHub", "Open on GitHub", icon("github", codicons))}</span>` +
		stateHtml(stateOf(pr), codicons) +
		(mark ? `<span class="checks ${pr.checks}" title="${mark[1]}">${codicons ? glyph(pr.checks) : mark[0]}</span>` : "") +
		`</div><div class="line2">${progress}${news ? `<span class="news" title="${escapeHtml(news)}">${escapeHtml(news)}</span>` : ""}<span class="meta">${marked(meta, query)}${reviewHtml(pr.review, query)}</span></div></div>`
	);
}

// A pull request's tooltip lines every block shares: its number and whole
// title, branch, author, and when it was opened and last updated
const details = (pr, now) =>
	[`#${pr.number} ${pr.title}`, `Branch: ${pr.branch}`, `Author: ${pr.author}`, `Opened ${at(pr.created, now)}`, pr.updated && `Updated ${at(pr.updated, now)}`].filter(Boolean);

// The row under the merged ones that shows more of them, reached with the
// arrow keys like a block; while GitHub is asked it says so
function moreHtml(more) {
	const label = more === "loading" ? "Loading merged and closed pull requests…" : "Load more";
	return `<div class="pr more${more === "loading" ? " loading" : ""}" data-number="-1" role="treeitem" aria-level="2" aria-selected="false" aria-label="${label}" title="Show ${MERGED_MORE} more merged and closed pull requests"><span class="more-label">${label}</span></div>`;
}

// A merged or closed pull request's block: its picture, number and title,
// Show Files and Commits, Open in Worktree at its last commit for a merged
// one, Open Overview and Open on GitHub on hover beside its state's icon,
// then when it was merged or closed and who opened it. Without `files`, it
// has no Show Files and Commits button, as in the This Pull Request view,
// which already shows them; without `worktree`, no Open in Worktree, as in
// its own worktree.
// Whether a pull request was merged or closed without merging, whose files
// and commits show read-only from what GitHub keeps of its head
const ended = (pr) => !!pr && (!!pr.merged || pr.state === "CLOSED");

function mergedBlockHtml(pr, { login, now, avatar, codicons, query = "", files = true, worktree = true }) {
	const kind = stateOf(pr);
	const when = pr.merged ? `merged ${ago(pr.merged, now)}` : `closed ${ago(pr.closed || pr.updated, now)}`;
	const context = JSON.stringify({ webviewSection: pr.merged ? "mergedPullRequest" : "closedPullRequest", number: pr.number, preventDefaultContextMenuItems: true });
	const meta = [when, login && pr.author === login ? "you" : pr.author].filter(Boolean).join(" · ");
	const tooltip = [
		...details(pr, now),
		pr.merged ? `Merged ${at(pr.merged, now)}` : `Closed ${at(pr.closed || pr.updated, now)}`,
	].join("\n");
	const picture = avatar ? `<img class="avatar" src="${escapeHtml(avatar)}" alt="">` : `<span class="avatar">${icon("pullRequest", codicons)}</span>`;
	return (
		`<div class="pr ${kind}" data-number="${pr.number}" role="treeitem" aria-level="2" aria-selected="false" aria-label="${escapeHtml(`#${pr.number} ${pr.title}`)}" title="${escapeHtml(tooltip)}" data-vscode-context="${escapeHtml(context)}">` +
		`<div class="line1">${picture}<span class="title">${marked(`#${pr.number}: ${pr.title}`, query)}</span>` +
		`<span class="actions">${files && ended(pr) ? actionButton("showMerged", "Show Files and Commits", icon("files", codicons)) : ""}${worktree && pr.merged ? actionButton("openMerged", "Open in Worktree", icon("worktree", codicons)) : ""}${actionButton("openOverview", "Open Overview", icon("overview", codicons))}${actionButton("openOnGitHub", "Open on GitHub", icon("github", codicons))}</span>` +
		stateHtml(kind, codicons) +
		`</div><div class="line2"><span class="meta">${marked(meta, query)}</span></div></div>`
	);
}

// The list: a header for each group, which collapses it on a click, with its
// pull requests' blocks under it, or a line saying why there are none. A
// group's count is left out when it would say nothing, as for the recent
// merged ones.
function listHtml(groups, { collapsed = [], ...options }) {
	return groups
		.map((g) => {
			const closed = collapsed.includes(g.id);
			const block = g.merged ? mergedBlockHtml : blockHtml;
			const count = g.count === false ? "" : `<span class="count">${typeof g.count === "number" ? g.count : g.prs.length}</span>`;
			// An empty Ready or Draft group holds a row to drop a pull request on,
			// drawn whether or not a drag is under way, so nothing moves when one starts
			const dropRow = ORDERED_GROUPS.includes(g.id) && !g.prs.length && !g.more ? `<div class="drop-here" data-group="${g.id}" title="No pull requests">No pull requests</div>` : "";
			const note = g.loading ? `<div class="loading" role="status" aria-label="${escapeHtml(g.loading)}">${SKELETON_ROW.repeat(3)}</div>` : g.note ? `<div class="note">${escapeHtml(g.note)}</div>` : dropRow;
			return (
				`<div class="group${closed ? " collapsed" : ""}" data-group="${g.id}">` +
				`<div class="header" data-group="${g.id}" role="treeitem" aria-level="1" aria-expanded="${!closed}"><span class="chevron" aria-hidden="true">${icon("chevron", options.codicons)}</span><span class="name">${escapeHtml(g.label)}</span>${count}</div>` +
				`<div class="items" role="group">${note}${g.prs.map((pr) => block(pr, { ...options, avatar: options.avatar && options.avatar(pr.author), news: options.news && options.news(pr) })).join("")}${g.more ? moreHtml(g.more) : ""}</div></div>`
			);
		})
		.join("");
}

// The line above the list and its buttons, as the page's script draws them
const messageHtml = (message, actions = []) =>
	escapeHtml(message) +
	(actions.length ? `<div class="message-actions">${actions.map((a) => `<button data-message="${a.action}"${a.primary ? ' class="primary"' : ""}>${escapeHtml(a.label)}</button>`).join("")}</div>` : "");

// The page around the list, its style and script from the extension's folder
// and VS Code's icon font when there is one, nothing else allowed to load or
// run.
function pageHtml({ cspSource, nonce, style, script, keys, font, list, message, actions, search: searching = true, overlay = false }) {
	const search =
		`<div id="search"${searching ? "" : " hidden"}><input id="query" type="text" placeholder="Search pull requests" aria-label="Search pull requests" spellcheck="false" autocomplete="off">` +
		`<button id="clear" title="Clear" aria-label="Clear the search" hidden>${icon("clear", !!font)}</button></div>`;
	const fontStyle = ` 'nonce-${nonce}'${font ? `; font-src ${cspSource}` : ""}`;
	const fontFace = font ? `<style nonce="${nonce}">@font-face { font-family: "codicon"; src: url("${font}") format("truetype"); }</style>` : "";
	return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} data:; style-src ${cspSource}${fontStyle}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${style}">${fontFace}<style nonce="${nonce}">${CHECK_STATE_CSS}${TIP_CSS}</style></head>
<body${overlay ? ' class="overlay"' : ""}>${search}<div id="message" role="status"${message ? "" : " hidden"}>${messageHtml(message, actions)}</div><div id="list" tabindex="0" role="tree" aria-label="Pull requests">${list}</div>
<script nonce="${nonce}">${SEND_GUARD_SCRIPT}</script>${keys ? `<script nonce="${nonce}" src="${keys}"></script>` : ""}<script nonce="${nonce}" src="${script}"></script><script nonce="${nonce}">${TIP_SCRIPT}</script></body></html>`;
}

// The branch's pull request in the title bar: the name window.title gives it,
// and the context key holding it
const TITLE_VARIABLE = "pullRequestNumber";
const TITLE_KEY = "pullRequests.titleNumber";

const nonceOf = () => require("crypto").randomBytes(16).toString("base64");

class PullRequests {
	constructor(context) {
		this.context = context;
		this.list = [];
		this.repo = undefined;
		this.branch = "";
		this.error = "";
		this.asking = undefined;
		// The recent merged ones, asked for when their group is first opened
		this.merged = [];
		this.mergedAt = undefined;
		this.mergedError = "";
		this.askingMerged = undefined;
		// How many of them show, whether GitHub has more, and whether more
		// are being asked for
		this.mergedShown = MERGED_FIRST;
		this.mergedMore = false;
		this.loadingMore = false;
		// The search: what's typed and applied, whether GitHub is being asked,
		// what it found, and whether Merged shows while it's on. Each keystroke
		// counts up `searches`, so an answer to an older one is dropped.
		this.query = "";
		this.searches = 0;
		this.searching = false;
		this.results = undefined;
		this.searchError = "";
		this.searchMergedOpen = undefined;
		this.font = codiconFont();
		this.avatars = new Avatars(path.join(context.globalStorageUri.fsPath, "avatars"), () => this.show());
		this.seen = new Seen(seenFile(context.globalStorageUri.fsPath));
		this.listChanged = new vscode.EventEmitter();
		this.branchChanged = new vscode.EventEmitter();
		// The worktree's commit may have moved
		this.headChanged = new vscode.EventEmitter();
		// What each view's page shows, as last drawn or sent
		this.drawn = new WeakMap();
		this.preload();
	}

	// What the last window on this folder knew, at once: its repository, its
	// branch and their saved lists. load() then asks git, which may correct them.
	preload() {
		const folder = (vscode.workspace.workspaceFolders || []).find((f) => f.uri.scheme === "file");
		const dir = folder && folder.uri.fsPath;
		const known = dir && this.context.globalState.get(folderKey(dir));
		if (!known || !known.repo) return;
		this.dir = dir;
		this.useRepo(known.repo);
		this.branch = known.branch || "";
		this.useCheckedOut(known.merged);
	}

	// Whether the window's folder is the worktree of the merged pull request it
	// shows: it has no branch, so there's nothing to go back to
	get viewingCheckedOut() {
		return !!(this.viewing && this.checkedOut && this.checkedOut.number === this.viewing.number && this.branch === "HEAD");
	}

	// A merged pull request whose worktree at its last commit this folder is,
	// found from git when the window that made it didn't say: HEAD is the
	// commit fetched into refs/pull-requests/merged/N
	async checkedOutFromGit() {
		if (this.branch !== "HEAD" || this.checkedOut) return this.checkedOut;
		const { out } = await run("git", ["-C", this.dir, "for-each-ref", "--points-at", "HEAD", "--format=%(refname)", "refs/pull-requests/merged/"]);
		const number = Number((out.match(/refs\/pull-requests\/merged\/(\d+)/) || [])[1]);
		return (number && this.merged.find((pr) => pr.number === number)) || undefined;
	}

	// A merged pull request whose worktree at its last commit this folder is:
	// This Pull Request shows it, read-only, while nothing else is checked out
	useCheckedOut(pr) {
		this.checkedOut = pr;
		if (pr && this.branch === "HEAD" && !this.viewing) this.viewing = pr;
	}

	// The repository's source and its saved lists
	useRepo(repo) {
		this.repo = repo;
		this.source = repo && inBackground(githubSource({ run, dir: this.dir, repo }), jobsOf(this.context));
		const cached = repo && this.context.globalState.get(cacheKey(repo));
		this.list = (cached && cached.list) || [];
		this.at = cached && cached.at;
		this.mergedCount = cached ? cached.mergedCount : undefined;
		const merged = repo && this.context.globalState.get(mergedCacheKey(repo));
		this.merged = (merged && merged.list) || [];
		this.mergedAt = merged && merged.at;
		this.mergedMore = !!(merged && merged.more);
	}

	rememberFolder() {
		const merged = this.checkedOut ? { merged: this.checkedOut } : {};
		if (this.dir) this.context.globalState.update(folderKey(this.dir), this.repo ? { repo: this.repo, branch: this.branch, ...merged } : undefined);
	}

	// The list drawn again when either extension writes when you last looked
	watchSeen() {
		this.context.subscriptions.push(this.seen.watch(() => this.showMarks()));
	}

	// The new comments' pills brought up to date, and nothing else drawn
	// again, when the other extension writes when you last looked
	showMarks() {
		const { fresh, news } = this.blockOptions();
		const marks = Object.fromEntries(this.list.map((pr) => [pr.number, news(pr)]));
		for (const view of [this.view, this.overlay, this.currentView]) view && view.webview.postMessage({ type: "marks", marks });
		this.showBadge(fresh);
	}

	// The This Pull Request view's badge, which VS Code shows on its side
	// bar's icon: the new comments on this branch's pull request
	showBadge(fresh = this.blockOptions().fresh) {
		if (!this.currentView) return;
		const pr = this.current;
		const count = pr ? fresh(pr) : 0;
		this.currentView.badge = count ? { value: count, tooltip: `${count} new comment${count === 1 ? "" : "s"} on #${pr.number}` } : undefined;
	}

	// Opening a pull request from the list counts as looking at its comments
	opened(pr) {
		if (pr && this.overlay && this.overlay.active) this.closeOverlay();
		if (!this.repo || !pr) return;
		this.seen.opened(seenKey(this.repo, pr.number));
		if (pr.head) this.context.globalState.update(SEEN_HEADS_KEY, { ...this.context.globalState.get(SEEN_HEADS_KEY, {}), [seenKey(this.repo, pr.number)]: pr.head });
		this.show();
	}

	get login() {
		return this.context.globalState.get(LOGIN_KEY);
	}

	// The open folder's repository and branch, and its last list at once
	async load() {
		const folder = (vscode.workspace.workspaceFolders || []).find((f) => f.uri.scheme === "file");
		this.dir = folder && folder.uri.fsPath;
		const remote = this.dir ? (await run("git", ["-C", this.dir, "remote", "get-url", "origin"])).out.trim() : "";
		const repo = repoFromRemote(remote);
		this.remote = remote;
		const branch = repo ? await branchOf(this.dir) : "";
		if (repo !== this.repo || !this.source) this.useRepo(repo);
		this.branch = branch;
		const known = this.dir && this.context.globalState.get(folderKey(this.dir));
		this.useCheckedOut((known && known.merged) || (repo ? await this.checkedOutFromGit() : undefined));
		this.rememberFolder();
		this.loaded = true;
		this.show();
		if (this.repo) await this.watchBranch();
	}

	// The marker follows the window's branch: git's HEAD file, which a
	// checkout rewrites, is watched
	async watchBranch() {
		const gitDir = (await run("git", ["-C", this.dir, "rev-parse", "--absolute-git-dir"])).out.trim();
		if (!gitDir) return;
		// git writes a line here at each commit, merge, reset or rebase
		const log = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(path.join(gitDir, "logs")), "HEAD"));
		const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(gitDir), "HEAD"));
		const moved = async () => {
			const branch = await branchOf(this.dir);
			if (branch === this.branch) return;
			this.branch = branch;
			this.rememberFolder();
			this.show();
			this.branchChanged.fire();
		};
		const committed = () => this.headChanged.fire();
		this.context.subscriptions.push(watcher, watcher.onDidChange(moved), watcher.onDidCreate(moved), log, log.onDidChange(committed), log.onDidCreate(committed));
	}

	// A view coming into view asks GitHub again at most once every
	// REFRESH_GAP_MS, the list and This Pull Request sharing it, so
	// switching side bars back and forth asks once
	shownAgain() {
		this.shownGate = this.shownGate || refreshGate();
		return !quiet() && this.shownGate();
	}

	// gh asked again, for the merged ones too while their group is open; one
	// ask at a time
	refresh() {
		if (!this.repo) return Promise.resolve();
		if (this.mergedOpen) this.refreshMerged();
		if (!this.asking) {
			// The title's "refreshing" says gh is being asked; VS Code's own
			// progress line under the title showed as a stray mark on every load
			this.asking = this.ask().finally(() => {
				this.asking = undefined;
				this.show();
			});
		}
		this.show();
		return this.asking;
	}

	async ask() {
		// Who gh is signed in as: asked once per window, and again after gh
		// fails, Sign in runs or Refresh is pressed, as signing in changes it
		const user = this.loginKnown ? undefined : this.source.login();
		this.branch = await branchOf(this.dir);
		const { list, error, mergedCount } = await this.source.openPullRequests();
		const login = await user;
		if (user) this.loginKnown = !!login;
		if (login && login !== this.login) await this.context.globalState.update(LOGIN_KEY, login);
		if (!list) {
			this.loginKnown = false;
			this.error = error;
			this.listChanged.fire();
			return;
		}
		this.error = "";
		this.list = list;
		this.mergedCount = mergedCount;
		this.at = new Date().toISOString();
		// A pull request seen for the first time has nothing new on it
		this.seen.meet(this.list.map((pr) => seenKey(this.repo, pr.number)), this.at);
		this.meetHeads();
		markUsed(this.context.globalState, this.list.map((pr) => `${this.repo}#${pr.number}`));
		await this.context.globalState.update(orderKey(this.repo), this.order);
		await this.saveLater(new Set(this.later));
		await this.saveList();
		this.tellReviews();
		this.listChanged.fire();
		this.pruneOnce();
	}

	// What's kept per pull request dropped once per window, after the first
	// list, which says what's open: never the pull request shown, and in the
	// background so nothing waits on it
	pruneOnce() {
		if (this.pruned || !this.repo) return;
		this.pruned = prune(this.context.globalState, this.context.globalStorageUri.fsPath, {
			keep: [...this.list, ...(this.shown ? [this.shown] : [])].map((pr) => `${this.repo}#${pr.number}`),
			merged: this.merged.filter((pr) => !this.shown || pr.number !== this.shown.number).map((pr) => `${this.repo}#${pr.number}`),
			keepOverviews: this.shown ? [`${this.repo.replace("/", "_")}_${this.shown.number}.json`] : [],
		}).catch(() => {});
	}

	// A notice for each review someone else sent on this branch's pull request
	// since it was last asked for, with a button to its overview. The first
	// time a pull request is seen, its reviews so far are taken as told.
	tellReviews() {
		const pr = this.current;
		if (!pr || !this.login) return;
		const key = seenKey(this.repo, pr.number);
		const told = this.context.globalState.get(REVIEWS_TOLD_KEY, {});
		const reviews = (pr.reviews || [])
			.filter((r) => r.author && r.author !== this.login && REVIEW_NOTICES[r.state])
			.map((r) => ({ ...r, id: `${r.author}@${r.at}:${r.state}` }));
		const before = told[key];
		const fresh = before ? reviews.filter((r) => !before.includes(r.id)) : [];
		if (before && !fresh.length) return;
		const ids = [...new Set([...(before || []), ...reviews.map((r) => r.id)])].slice(-REVIEWS_TOLD_KEPT);
		this.context.globalState.update(REVIEWS_TOLD_KEY, { ...told, [key]: ids });
		for (const r of fresh)
			Promise.resolve(vscode.window.showInformationMessage(`${r.author} ${REVIEW_NOTICES[r.state]} #${pr.number}`, "Open Overview")).then(
				(choice) => choice === "Open Overview" && vscode.commands.executeCommand("pullRequests.openOverview", { number: pr.number }),
			);
	}

	// A pull request's head the first time it's seen counts as looked at
	meetHeads() {
		const heads = this.context.globalState.get(SEEN_HEADS_KEY, {});
		const unseen = this.list.filter((pr) => pr.head && !heads[seenKey(this.repo, pr.number)]);
		if (!unseen.length) return;
		this.context.globalState.update(SEEN_HEADS_KEY, { ...heads, ...Object.fromEntries(unseen.map((pr) => [seenKey(this.repo, pr.number), pr.head])) });
	}

	saveList() {
		return this.context.globalState.update(cacheKey(this.repo), { at: this.at, list: this.list, mergedCount: this.mergedCount });
	}

	// The most recently merged, as many as show, asked again; one ask at a time
	refreshMerged() {
		if (!this.repo) return Promise.resolve();
		this.mergedAsked = true;
		if (!this.askingMerged) {
			this.askingMerged = this.askMerged().finally(() => {
				this.askingMerged = undefined;
				this.show();
			});
		}
		this.show();
		return this.askingMerged;
	}

	async askMerged() {
		const { list, error, more } = await this.source.recentMerged(this.mergedShown);
		if (!list) {
			this.mergedError = error;
			return;
		}
		this.mergedError = "";
		this.merged = list;
		this.mergedMore = !!more;
		this.mergedAt = new Date().toISOString();
		await this.context.globalState.update(mergedCacheKey(this.repo), { at: this.mergedAt, list: this.merged, more: this.mergedMore });
	}

	// Load more: 10 more merged ones, from those already kept when there are
	// enough, else asked of GitHub
	async loadMore() {
		if (this.loadingMore) return;
		this.mergedShown += MERGED_MORE;
		if (this.merged.length >= this.mergedShown) return this.show();
		this.loadingMore = true;
		this.show();
		try {
			if (this.askingMerged) await this.askingMerged;
			if (this.merged.length < this.mergedShown) await this.refreshMerged();
		} finally {
			this.loadingMore = false;
			this.show();
		}
	}

	// Whether GitHub has merged ones past those shown
	get hasMoreMerged() {
		if (this.merged.length > this.mergedShown) return true;
		return this.mergedMore && (this.mergedCount === undefined || this.merged.length < this.mergedCount);
	}

	// A keystroke in the search box: the search runs once typing pauses, and
	// an empty box puts the list back at once
	input(text) {
		clearTimeout(this.searchTimer);
		const searches = ++this.searches;
		text = (text || "").trim();
		if (!text) return this.clearSearch();
		this.searchTimer = setTimeout(() => this.search(text, searches), SEARCH_DELAY);
	}

	async search(text, searches) {
		if (!this.query) this.searchMergedOpen = true;
		Object.assign(this, { query: text, searching: true, results: undefined, searchError: "" });
		this.show();
		const { list, error } = await this.source.searchMerged(text);
		// A later keystroke owns the list now
		if (searches !== this.searches) return;
		Object.assign(this, { searching: false, results: list, searchError: error || "" });
		this.show();
	}

	clearSearch() {
		Object.assign(this, { query: "", searching: false, results: undefined, searchError: "", searchMergedOpen: undefined });
		this.show();
	}

	// Whether the Merged group shows: open while a search is on, then as you
	// left it
	get mergedOpen() {
		return this.query ? !!this.searchMergedOpen : !!this.context.globalState.get(MERGED_OPEN_KEY);
	}

	// Why there's no repository: origin is somewhere other than GitHub, or the
	// folder has no origin at all
	noRepoMessage(what) {
		if (!this.loaded) return "";
		return this.remote ? "This repository's origin isn't on GitHub." : `Open a folder with a GitHub repository to see its ${what}.`;
	}

	// What the page says above the list, when there's nothing to show or gh
	// failed
	// Nothing is said until git has answered, so a window's first frame shows
	// grey bars rather than a message that's then taken back
	message() {
		if (!this.repo) return this.noRepoMessage("pull requests");
		if (this.signedOut) return SIGNED_OUT;
		if (this.error) return `Couldn't ask GitHub: ${this.error}`;
		if (!this.at) return "";
		if (this.matchedNothing) return "No pull requests match.";
		return this.list.length ? "" : "No open pull requests.";
	}

	// Whether gh's last answer was that it isn't signed in to GitHub
	get signedOut() {
		return signedOut(this.error);
	}

	// The buttons under the line above a view's list: Sign in and Retry
	// while gh isn't signed in, Create pull request on a branch without one
	actions() {
		return this.repo && this.signedOut ? SIGN_IN_ACTIONS : [];
	}

	currentActions() {
		if (!this.repo) return [];
		if (this.signedOut) return SIGN_IN_ACTIONS;
		if (this.viewingCheckedOut) return [];
		if (this.viewing) return [{ action: "backToBranch", label: this.current ? `Back to #${this.current.number}` : "Back to this branch", primary: true }];
		return this.noCurrent && this.branch !== "HEAD" ? [{ action: "createPullRequest", label: "Create pull request", primary: true }] : [];
	}

	// What the title bar shows after the branch: its pull request's number, or
	// the merged one's whose worktree this is, with the space before it, as
	// VS Code drops a title's separator next to an empty part
	get titleNumber() {
		const pr = this.viewingCheckedOut ? this.viewing : this.repo && this.current;
		return pr ? `  #${pr.number}` : "";
	}

	// Whether this window's branch is known to have no pull request, so This
	// Pull Request shows one line and hides its Files and Commits
	// Whether this branch has a pull request, for Layout Modes as a window
	// opens: from what's saved, or with `wait` from GitHub's answer too;
	// undefined when neither knows
	async branchHasPullRequest(wait) {
		if (this.shown) return true;
		if (!this.repo || this.branch === "HEAD" || (await onDefaultBranch(this.dir, this.branch))) return false;
		if (wait) await this.refresh();
		if (this.shown) return true;
		return this.at && !this.error ? false : undefined;
	}

	get noCurrent() {
		if (!this.repo) return !!this.loaded;
		return !!this.at && !this.signedOut && !this.shown;
	}

	get sort() {
		return SORTS.find((s) => s.id === this.context.globalState.get(SORT_KEY)) || SORTS[0];
	}

	// The order picked from the view's sort button, kept for the next window
	async pickSort() {
		const current = this.sort;
		const picked = await vscode.window.showQuickPick(
			SORTS.map((s) => ({ label: s === current ? `$(check) ${s.label}` : s.label, detail: s.detail, id: s.id })),
			{ title: "Sort pull requests", placeHolder: `Sorted by ${current.label.toLowerCase()}` },
		);
		if (!picked) return;
		await this.context.globalState.update(SORT_KEY, picked.id);
		this.show();
	}

	// Your order of the open pull requests, with any not in it yet at the
	// bottom and any no longer open left out
	get order() {
		return this.repo ? arrange(this.context.globalState.get(orderKey(this.repo)), this.list) : [];
	}

	// The pull requests in Ready · Later and Draft · Later
	get later() {
		return this.repo ? laterOf(this.context.globalState.get(laterKey(this.repo)), this.list) : [];
	}

	saveLater(later) {
		return this.context.globalState.update(laterKey(this.repo), laterKept(later, this.list));
	}

	// The group a pull request shows in: ready, ready-later, draft or draft-later
	groupOf(pr, later = new Set(this.later)) {
		return `${pr.draft ? "draft" : "ready"}${later.has(pr.number) ? "-later" : ""}`;
	}

	// Whether a Later group shows open, and whether the group above it is empty
	laterOpen(group) {
		const later = new Set(this.later);
		const above = group.replace(/-later$/, "");
		const nowEmpty = !this.list.some((pr) => this.groupOf(pr, later) === above);
		const saved = this.repo && this.context.globalState.get(laterOpenKey(this.repo));
		return { open: laterOpen(saved && saved[group], nowEmpty), nowEmpty };
	}

	// Moves pull requests, in the order given, to just before another, or to
	// the end of `group` (the first one's own when none is named), and shows
	// the list in your order. Moving between Draft and Draft · Later stays on
	// this Mac; a drop between Ready and either Draft also marks each ready for
	// review or converts it to a draft on GitHub, and when GitHub refuses one,
	// only that one goes back where it was, with GitHub's error.
	async reorder(numbers, before, group) {
		const prs = [].concat(numbers).map((number) => this.list.find((p) => p.number === number)).filter(Boolean);
		if (!prs.length || !this.repo) return;
		const moving = new Set(prs.map((p) => p.number));
		const target = before === undefined || moving.has(before) ? undefined : this.list.find((p) => p.number === before);
		const later = new Set(this.later);
		const into = target ? this.groupOf(target, later) : ORDERED_GROUPS.includes(group) ? group : this.groupOf(prs[0], later);
		const draft = into.startsWith("draft");
		const keptOrder = this.order;
		const was = new Map(prs.map((p) => [p.number, { draft: !!p.draft, later: later.has(p.number) }]));
		for (const pr of prs) {
			if (into.endsWith("-later")) later.add(pr.number);
			else later.delete(pr.number);
		}
		let order = keptOrder;
		for (const pr of prs) {
			const section = this.list.filter((p) => (moving.has(p.number) ? prs.indexOf(p) < prs.indexOf(pr) : this.groupOf(p, later) === into)).map((p) => p.number);
			order = move(order, pr.number, target && target.number, section);
		}
		for (const pr of prs) if (!!pr.draft !== draft) pr.draft = draft;
		await this.saveLater(later);
		for (const pr of prs) pr.draft = was.get(pr.number).draft;
		await this.context.globalState.update(orderKey(this.repo), order);
		if (this.sort.id !== "yours") await this.context.globalState.update(SORT_KEY, "yours");
		const changing = prs.filter((pr) => draft !== !!pr.draft);
		if (!changing.length) return this.show();
		for (const pr of changing) pr.draft = draft;
		this.show();
		let changed = 0;
		for (const pr of changing) {
			const answer = !pr.id ? { error: "the list is from before it knew pull request ids; refresh and try again" } : draft ? await this.source.convertToDraft(pr.id) : await this.source.markReady(pr.id);
			if (!(answer && answer.error)) {
				changed++;
				continue;
			}
			// Only this one goes back: its draft state, Later or not, and its
			// place, just before the one that followed it
			const back = was.get(pr.number);
			pr.draft = back.draft;
			const nowLater = new Set(this.later);
			if (back.later) nowLater.add(pr.number);
			else nowLater.delete(pr.number);
			await this.saveLater(nowLater);
			const current = (this.context.globalState.get(orderKey(this.repo)) || []).filter((n) => n !== pr.number);
			const after = keptOrder.slice(keptOrder.indexOf(pr.number) + 1).find((n) => current.includes(n) && !moving.has(n));
			current.splice(after === undefined ? current.length : current.indexOf(after), 0, pr.number);
			await this.context.globalState.update(orderKey(this.repo), current);
			this.show();
			vscode.window.showErrorMessage(`GitHub didn't ${draft ? `make #${pr.number} a draft` : `mark #${pr.number} ready for review`}: ${answer.error}`);
		}
		if (!changed) return;
		const which = changing.length === 1 ? `#${changing[0].number} is` : `${changed} pull requests are`;
		vscode.window.setStatusBarMessage(draft ? `${which} ${changed === 1 ? "a draft" : "drafts"}` : `${which} ready for review`, 3000);
		return this.refresh();
	}

	// While searching, a group with nothing that matches is left out
	groups() {
		const compare = this.sort.compare || byOrder(this.order);
		const sorted = this.list.filter((pr) => !this.query || matches(pr, this.query)).sort(compare);
		const later = new Set(this.later);
		return [
			{ id: "ready", label: "Ready", prs: sorted.filter((pr) => this.groupOf(pr, later) === "ready") },
			{ id: "ready-later", label: "Ready · Later", prs: sorted.filter((pr) => this.groupOf(pr, later) === "ready-later") },
			{ id: "draft", label: "Draft", prs: sorted.filter((pr) => this.groupOf(pr, later) === "draft") },
			{ id: "draft-later", label: "Draft · Later", prs: sorted.filter((pr) => this.groupOf(pr, later) === "draft-later") },
			this.mergedGroup(),
		].filter((g) => !this.query || g.prs.length || g.note || g.loading);
	}

	// Whether a search has finished and matched nothing at all
	get matchedNothing() {
		return !!this.query && !this.searching && !this.groups().length;
	}

	// The recent merged ones, or while searching what GitHub found, with a
	// line saying why there are none. Its count is how many the repository
	// has merged or closed, as GitHub's Closed tab counts them.
	mergedGroup() {
		const group = { id: "merged", label: "Merged and closed", merged: true, prs: [], count: this.mergedCount === undefined ? false : this.mergedCount };
		if (this.query) {
			if (this.searching) return { ...group, count: false, loading: "Searching GitHub…" };
			if (this.searchError) return { ...group, count: false, note: `Couldn't search GitHub: ${this.searchError}` };
			return { ...group, prs: this.results, count: true };
		}
		if (this.merged.length) {
			const more = this.loadingMore ? "loading" : this.hasMoreMerged && "more";
			return { ...group, prs: this.merged.slice(0, this.mergedShown), more };
		}
		if (this.mergedError) return { ...group, note: `Couldn't ask GitHub: ${this.mergedError}` };
		if (this.askingMerged) return { ...group, loading: "Loading merged and closed pull requests…" };
		return { ...group, note: this.mergedAt ? "No merged or closed pull requests." : "" };
	}

	// What every block is drawn with: the new comments' count, this branch,
	// you, the time and each author's picture
	blockOptions() {
		const seen = this.seen.read();
		const heads = this.context.globalState.get(SEEN_HEADS_KEY, {});
		return {
			fresh: (pr) => newCount(pr.comments || [], since(seen, seenKey(this.repo, pr.number)), this.login),
			news: (pr) => {
				const key = seenKey(this.repo, pr.number);
				return newsText(newsOf(pr, { after: since(seen, key), head: heads[key], login: this.login }));
			},
			codicons: !!this.font,
			branch: this.branch,
			login: this.login,
			now: Date.now(),
			// The picture's file put in the page itself, so the page reads no
			// file outside the extension's folder
			avatar: (login) => {
				const file = this.avatars.get(login);
				return file && `data:image/svg+xml;base64,${fs.readFileSync(file.fsPath).toString("base64")}`;
			},
		};
	}

	// The list as the page draws it
	listHtml() {
		if (!this.list.length && !this.at) return (this.repo || !this.loaded) && !this.error ? SKELETON_BLOCK.repeat(3) : "";
		const collapsed = this.context.globalState.get(COLLAPSED_GROUPS_KEY, []).filter((g) => !LATER_GROUPS.includes(g));
		for (const group of LATER_GROUPS) if (!this.laterOpen(group).open) collapsed.push(group);
		return listHtml(this.groups(), { ...this.blockOptions(), query: this.query, collapsed: this.mergedOpen ? collapsed : [...collapsed, "merged"] });
	}

	// This branch's open pull request, from the same list
	get current() {
		return this.list.find((pr) => pr.branch === this.branch);
	}

	// The pull request This Pull Request shows: a merged one picked from the
	// list, read-only, else this branch's
	get shown() {
		return this.viewing || this.current;
	}

	// A merged or closed pull request's files and commits shown in This Pull
	// Request, read from git with nothing checked out; none goes back to this
	// branch's
	showMerged(pr) {
		this.viewing = ended(pr) ? pr : undefined;
		this.show();
		if (this.thisPullRequest) this.thisPullRequest.sync();
		if (pr) return vscode.commands.executeCommand("pullRequests.files.focus");
	}

	// This branch's pull request as its block in the list is drawn, for the
	// This Pull Request view
	currentHtml() {
		const options = this.blockOptions();
		if (this.viewing) {
			const block = mergedBlockHtml(this.viewing, { ...options, avatar: options.avatar(this.viewing.author), files: false, worktree: !this.viewingCheckedOut });
			return `<div class="group" data-group="current"><div class="items">${block}</div></div>`;
		}
		const pr = this.current;
		if (!pr) return (this.repo || !this.loaded) && !this.at && !this.error ? SKELETON_BLOCK : "";
		const block = blockHtml(pr, { ...options, avatar: options.avatar(pr.author), news: options.news(pr), worktree: false, overview: true });
		return `<div class="group" data-group="current"><div class="items">${block}</div></div>`;
	}

	// One line in the This Pull Request view, in place of its block: gh not
	// signed in, or no pull request for this branch, which hides its Files and
	// Commits too
	currentMessage() {
		if (!this.repo) return this.noRepoMessage("pull request");
		if (this.signedOut) return SIGNED_OUT;
		if (this.viewing) return `${this.viewing.merged ? "Merged" : "Closed"} pull request #${this.viewing.number}, read-only`;
		if (this.current) return "";
		if (this.error && !this.at) return `Couldn't ask GitHub: ${this.error}`;
		if (this.branch === "HEAD") return this.at ? "No branch is checked out here, so there's no pull request to show" : "";
		return this.at ? "No pull request for this branch" : "";
	}

	// The view's title line and badge, then the page's list again, and what
	// the views' menus and Files and Commits are shown by
	show() {
		this.showContext();
		if (this.currentView) {
			this.render(this.currentView, this.currentHtml(), this.currentMessage(), this.currentActions());
			this.showBadge();
		}
		if (!this.view && !this.overlay) return;
		const list = this.listHtml();
		if (this.overlay) this.render(this.overlay, list, this.message(), this.actions(), this.query);
		if (!this.view) return;
		this.view.description = this.asking ? "refreshing" : this.at ? `updated ${ago(this.at, Date.now())}` : undefined;
		const waiting = this.list.filter((pr) => this.login && pr.reviewers.includes(this.login)).length;
		this.view.badge = waiting ? { value: waiting, tooltip: `${waiting} waiting on your review` } : undefined;
		this.render(this.view, list, this.message(), this.actions(), this.query);
	}

	showContext() {
		const key = JSON.stringify([this.signedOut, this.noCurrent, !!this.viewing, this.viewingCheckedOut, this.titleNumber]);
		if (key === this.contextShown) return;
		this.contextShown = key;
		vscode.commands.executeCommand("setContext", "pullRequests.viewingMerged", !!this.viewing);
		vscode.commands.executeCommand("setContext", "pullRequests.viewingCheckedOut", this.viewingCheckedOut);
		vscode.commands.executeCommand("setContext", "pullRequests.signedOut", this.signedOut);
		vscode.commands.executeCommand("setContext", "pullRequests.noCurrent", this.noCurrent);
		vscode.commands.executeCommand("setContext", TITLE_KEY, this.titleNumber);
		if (this.pendingReview) this.pendingReview.update();
	}

	// A view's list sent again only when it differs from what the page shows,
	// so the first frame, drawn into the page itself, isn't drawn twice. The
	// side bar's list and the overlay's share one search, so each is sent
	// what's searched, for its box to show while it doesn't have the cursor
	render(view, html, message, actions = [], query) {
		const key = JSON.stringify([html, message, actions, query]);
		if (this.drawn.get(view) === key) return;
		this.drawn.set(view, key);
		view.webview.postMessage({ type: "render", html, message, actions, ...(query === undefined ? {} : { query }) });
	}

	// gh signed in from a terminal of its own, as it asks questions there;
	// Retry asks GitHub again once it's done
	signIn() {
		this.loginKnown = false;
		const terminal = vscode.window.createTerminal({ name: "GitHub sign in", cwd: this.dir });
		terminal.show();
		terminal.sendText("gh auth login");
	}

	// The page drawn with the last list in it, so it shows at once
	resolveWebviewView(view) {
		this.view = view;
		this.drawPage(view, { list: this.listHtml(), message: this.message(), actions: this.actions(), search: true, query: this.query });
		this.context.subscriptions.push(
			view.webview.onDidReceiveMessage((msg) => this.answer(view.webview, msg, this.receive(msg))),
			view.onDidChangeVisibility(() => view.visible && this.shownAgain() && this.refresh()),
		);
		this.show();
	}

	// The This Pull Request view, at the top of its own side bar: this
	// branch's pull request's block, from the list's cache
	resolveCurrent(view) {
		this.currentView = view;
		this.drawPage(view, { list: this.currentHtml(), message: this.currentMessage(), actions: this.currentActions(), search: false });
		this.context.subscriptions.push(
			view.webview.onDidReceiveMessage((msg) => this.answer(view.webview, msg, this.receive(msg))),
			view.onDidChangeVisibility(() => view.visible && (this.shownAgain() && this.refresh(), this.pendingReview && this.pendingReview.update())),
		);
		if (this.pendingReview) this.pendingReview.showSaved();
		this.show();
		if (this.pendingReview) this.pendingReview.update();
	}

	// A page in a view: the list's style and script, VS Code's icon font, and
	// what it shows drawn in at once
	drawPage(view, { list, message, actions = [], search, query, overlay }) {
		this.drawn.set(view, JSON.stringify([list, message, actions, query]));
		const root = vscode.Uri.joinPath(this.context.extensionUri, "media");
		const fontFolder = this.font && vscode.Uri.file(path.dirname(this.font.fsPath));
		view.webview.options = { enableScripts: true, localResourceRoots: fontFolder ? [root, fontFolder] : [root] };
		view.webview.html = pageHtml({
			cspSource: view.webview.cspSource,
			nonce: nonceOf(),
			font: this.font && view.webview.asWebviewUri(this.font),
			style: view.webview.asWebviewUri(vscode.Uri.joinPath(root, "page.css")),
			script: view.webview.asWebviewUri(vscode.Uri.joinPath(root, "page.js")),
			keys: view.webview.asWebviewUri(vscode.Uri.joinPath(root, "list-keys.js")),
			list,
			message,
			actions,
			search,
			overlay,
		});
	}

	// The list's page in VS Code's floating overlay, over whatever is open,
	// from Cmd+5: its first pull request selected, the search empty, Merged
	// and closed collapsed, and the list asked of GitHub again. Shown again
	// when it's already open, with the list taking the keys.
	async openOverlay() {
		if (this.context.globalState.get(MERGED_OPEN_KEY)) await this.context.globalState.update(MERGED_OPEN_KEY, false);
		if (this.overlay) {
			this.show();
			revealOverlay(this.overlay);
			return this.overlay.webview.postMessage({ type: "focusList" });
		}
		this.input("");
		const root = vscode.Uri.joinPath(this.context.extensionUri, "media");
		const fontFolder = this.font && vscode.Uri.file(path.dirname(this.font.fsPath));
		const panel = await inOverlay(OVERLAY_TYPE, () =>
			vscode.window.createWebviewPanel(
				OVERLAY_TYPE,
				"Pull Requests",
				{ viewColumn: vscode.ViewColumn.Active },
				{ enableScripts: true, retainContextWhenHidden: true, localResourceRoots: fontFolder ? [root, fontFolder] : [root] },
			),
		);
		this.overlay = panel;
		this.drawPage(panel, { list: this.listHtml(), message: this.message(), actions: this.actions(), search: true, query: this.query, overlay: true });
		panel.webview.onDidReceiveMessage((msg) => this.answer(panel.webview, msg, this.receive(msg, panel)));
		panel.onDidDispose(() => {
			if (this.overlay === panel) this.overlay = undefined;
		});
		this.refresh();
		return panel;
	}

	closeOverlay() {
		if (this.overlay) this.overlay.dispose();
	}

	// The search box focused, from the view's search button or Cmd+F: the
	// overlay's while it's the active tab, else the side bar's
	focusSearch() {
		if (this.overlay && this.overlay.active) return this.overlay.webview.postMessage({ type: "focusSearch" });
		if (!this.view) return;
		this.view.show(false);
		this.view.webview.postMessage({ type: "focusSearch" });
	}

	// A message the page sent through guardedSend (shared/send-guard.js) is
	// answered once it's done, so its button comes back
	async answer(webview, msg, done) {
		try {
			await done;
		} finally {
			if (msg && msg.send) webview.postMessage(answerTo(msg, { type: "answered" }));
		}
	}

	// What the page asks: a pull request opened, a group collapsed or opened
	// again, kept for the next window, or a keystroke in the search box. From
	// the overlay, Escape closes it, and anything that leaves the list closes
	// it first.
	async receive(msg, from) {
		if (from && from === this.overlay && (msg.type === "close" || LEAVES_LIST.has(msg.type))) this.closeOverlay();
		if (msg.type === "close") return;
		if (msg.type === "open") return vscode.commands.executeCommand("pullRequests.open", { number: msg.number });
		if (msg.type === "openOverview") return vscode.commands.executeCommand("pullRequests.openOverview", { number: msg.number });
		if (msg.type === "openOnGitHub") return vscode.commands.executeCommand("pullRequests.openOnGitHub", { number: msg.number });
		if (msg.type === "showMerged") return vscode.commands.executeCommand("pullRequests.showMerged", { number: msg.number });
		if (msg.type === "openMerged") return vscode.commands.executeCommand("pullRequests.openMerged", { number: msg.number });
		if (msg.type === "backToBranch") return vscode.commands.executeCommand("pullRequests.backToBranch");
		if (msg.type === "search") return this.input(msg.text);
		if (msg.type === "loadMore") return this.loadMore();
		if (msg.type === "reorder") return this.reorder((Array.isArray(msg.numbers) && msg.numbers.length ? msg.numbers : [msg.number]).map(Number), msg.before === undefined || msg.before === null ? undefined : Number(msg.before), msg.group);
		if (msg.type === "signIn") return vscode.commands.executeCommand("pullRequests.signIn");
		if (msg.type === "retry") return vscode.commands.executeCommand("pullRequests.refreshThisPullRequest");
		if (msg.type === "createPullRequest") return vscode.commands.executeCommand("pullRequests.createPullRequest");
		if (msg.type === "toggle" && msg.group === "merged") {
			// While searching, the group opens and closes for this search only
			if (this.query) this.searchMergedOpen = !this.searchMergedOpen;
			else await this.context.globalState.update(MERGED_OPEN_KEY, !this.context.globalState.get(MERGED_OPEN_KEY));
			if (this.mergedOpen && !this.query && !this.mergedAsked) this.refreshMerged();
			return this.show();
		}
		if (msg.type === "toggle" && LATER_GROUPS.includes(msg.group)) {
			if (!this.repo) return;
			const { open, nowEmpty } = this.laterOpen(msg.group);
			const saved = this.context.globalState.get(laterOpenKey(this.repo));
			await this.context.globalState.update(laterOpenKey(this.repo), { ...(saved && !("open" in saved) ? saved : {}), [msg.group]: { open: !open, nowEmpty } });
			return this.show();
		}
		if (msg.type === "toggle") {
			const collapsed = new Set(this.context.globalState.get(COLLAPSED_GROUPS_KEY, []));
			collapsed.has(msg.group) ? collapsed.delete(msg.group) : collapsed.add(msg.group);
			await this.context.globalState.update(COLLAPSED_GROUPS_KEY, [...collapsed]);
			this.show();
		}
	}

	// The pull request a page message or its right-click menu names
	find(arg) {
		const all = [...this.list, ...this.merged, ...(this.results || []), ...(this.viewing ? [this.viewing] : [])];
		return arg && (arg.pr || all.find((pr) => pr.number === Number(arg.number)));
	}
}

async function activate(context) {
	useOverlayStore(context).catch(() => {});
	useLimitStore(context);
	context.subscriptions.push(...fileCommands());
	const tree = new PullRequests(context);
	Promise.resolve(vscode.commands.executeCommand("registerWindowTitleVariable", TITLE_VARIABLE, TITLE_KEY)).catch(() => {});
	// The pull requests being opened in their worktrees, by link
	const beingOpened = new Set();
	const overviews = new Overviews(context, () => tree.source, () => tree.branch, {
		login: () => tree.login,
		dir: () => tree.dir,
		changed: () => (tree.refresh(), pendingReview.update()),
		baseChanged: (number, base) => tree.thisPullRequest && tree.thisPullRequest.baseChanged(number, base),
		// One review draft per pull request, kept for the next window
		draft: (number) => pendingReview.draftOf(number),
		draftChanged: (number, text) => pendingReview.setDraft(number, text),
	});
	watchJobs(vscode, context, jobsOf(context), (meta, failed) => overviews.settle(meta, failed));
	// Made before the This Pull Request view is drawn, so its first frame
	// has the count
	const pendingReview = new PendingReview(context, tree);
	const actions = new ActionRuns(context, () => tree.source);
	tree.pendingReview = pendingReview;
	pendingReview.register();
	// The pull request a page, a menu or a title button names: one in the
	// list, else the overview's own link, else the one This Pull Request shows
	const url = (arg) => {
		const pr = tree.find(arg) || (!arg && tree.shown);
		return (pr && pr.url) || (arg && arg.url);
	};
	// Every Refresh button, in the list, This Pull Request, Files, an overview
	// or a Checks page, asks for every open view at once, so they all show the
	// same moment. It asks who gh is signed in as too, for after a `gh auth switch`
	const refreshEverything = sharedRefresh((from) => [
		() => {
			tree.loginKnown = false;
			const here = tree.thisPullRequest;
			return here && (here.visible || from === "thisPullRequest") ? here.refreshAll() : tree.refresh();
		},
		() => overviews.refreshAll(),
		() => actions.refreshAll(),
	]);
	const focused = refreshGate(FOCUS_GAP_MS);
	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider("pullRequests.list", tree, { webviewOptions: { retainContextWhenHidden: true } }),
		vscode.window.registerWebviewViewProvider(
			"pullRequests.block",
			{ resolveWebviewView: (view) => tree.resolveCurrent(view) },
			{ webviewOptions: { retainContextWhenHidden: true } },
		),
		vscode.commands.registerCommand("pullRequests.refresh", () => refreshEverything()),
		vscode.commands.registerCommand("pullRequests.sort", () => tree.pickSort()),
		vscode.commands.registerCommand("pullRequests.search", () => tree.focusSearch()),
		vscode.commands.registerCommand("pullRequests.openList", () => tree.openOverlay()),
		// Its worktree, checked out or made, as a link from GitHub opens it
		// This window's own branch's pull request is already checked out here,
		// so it's left as it is
		vscode.commands.registerCommand("pullRequests.open", (arg) => {
			if (!url(arg)) return;
			const found = tree.find(arg);
			const pr = found || { number: Number(arg.number) };
			tree.opened(found);
			if (found && pr.branch === tree.branch) return void vscode.window.setStatusBarMessage(`#${pr.number} is this window's branch`, 3000);
			// Its block shows it's being opened until the window reloads, or
			// opening stops short of that
			// A second Open in Worktree while the first is still making it
			// does nothing more
			const link = url(arg);
			if (beingOpened.has(link)) return void vscode.window.setStatusBarMessage(`#${pr.number} is already being opened`, 3000);
			beingOpened.add(link);
			const opening = (number) => tree.view && tree.view.webview.postMessage({ type: "opening", number });
			opening(pr.number);
			// Its files and commits are asked for while the worktree is made
			if (pr.number) tree.thisPullRequest.prefetch(pr.number);
			return Promise.resolve(vscode.commands.executeCommand("openProject.openPullRequest", { html_url: link })).finally(() => {
				beingOpened.delete(link);
				opening(undefined);
			});
		}),
		// The checks page (see actions.js): a commit's runs, from a check's
		// Details, Show Checks or Show Checks for This Branch, all through it
		vscode.commands.registerCommand("pullRequests.showActions", (arg) => actions.open(arg || {})),
		// Refresh, last in the overview's and the Actions page's title as in
		// every view's
		vscode.commands.registerCommand("pullRequests.refreshOverview", () => refreshEverything()),
		vscode.commands.registerCommand("pullRequests.refreshChecks", () => refreshEverything()),
		vscode.commands.registerCommand("pullRequests.showBranchActions", () => (tree.branch && tree.branch !== "HEAD" ? vscode.commands.executeCommand("pullRequests.showActions", { branch: tree.branch }) : vscode.window.showInformationMessage("This window has no branch checked out, so it has no checks to show."))),
		// The find box of the overview or Actions page in front (see
		// shared/find-box.js)
		...FIND_COMMANDS.map(([command, message]) =>
			vscode.commands.registerCommand(`pullRequests.${command}`, () => {
				const front = [...overviews.panels.values(), ...actions.pages.values()].find((p) => p.panel.active);
				return front && front.panel.webview.postMessage({ type: "find", ...message });
			}),
		),
		// The pull request's overview page in an editor tab (see overview.js);
		// with no pull request named, the one This Pull Request shows; with
		// reviewBox, scrolled to its review box
		vscode.commands.registerCommand("pullRequests.openOverview", (arg) => {
			const pr = tree.find(arg) || (!arg && tree.shown);
			const options = { reviewBox: !!(arg && arg.reviewBox) };
			if (!pr) return arg && arg.number ? overviews.open(Number(arg.number), undefined, vscode.ViewColumn.Active, options) : undefined;
			tree.opened(pr);
			return overviews.open(pr.number, pr.title, vscode.ViewColumn.Active, options);
		}),
		vscode.commands.registerCommand("pullRequests.openOverviewToSide", (arg) => {
			const pr = tree.find(arg) || (!arg && tree.shown);
			const number = pr ? pr.number : arg && Number(arg.number);
			if (!number) return;
			if (pr) tree.opened(pr);
			return overviews.open(number, pr && pr.title, vscode.ViewColumn.Beside);
		}),
		// Open Project, just before it reloads the window into a pull request's
		// worktree: the folder's repository and branch, and the pull request's
		// files and commits, saved for the new window's first frame. Waits at
		// most PREPARE_WAIT_MS for GitHub. A merged one's worktree keeps the
		// pull request too, which its window shows read-only.
		vscode.commands.registerCommand("pullRequests.prepareWindow", async ({ dir, branch, url: link, number, merged } = {}) => {
			const named = String(link || "").match(/github\.com\/([^/]+\/[^/]+)\/pull\//);
			if (!dir || !named || !tree.repo || named[1].toLowerCase() !== tree.repo.toLowerCase()) return;
			const pr = merged && tree.find({ number });
			await context.globalState.update(folderKey(dir), { repo: tree.repo, branch, ...(pr ? { merged: pr } : {}) });
			await Promise.race([tree.thisPullRequest.prefetch(Number(number)), new Promise((resolve) => setTimeout(resolve, PREPARE_WAIT_MS))]);
		}),
		// A merged or closed pull request's files and commits in This Pull
		// Request, and back to this branch's
		vscode.commands.registerCommand("pullRequests.showMerged", (arg) => {
			const pr = tree.find(arg);
			if (!ended(pr)) return;
			tree.opened(pr);
			return tree.showMerged(pr);
		}),
		vscode.commands.registerCommand("pullRequests.backToBranch", () => !tree.viewingCheckedOut && tree.showMerged(undefined)),
		// A merged pull request's worktree at its last commit, made or opened
		// by Open Project, from its row or the one This Pull Request shows
		vscode.commands.registerCommand("pullRequests.openMerged", (arg) => {
			const pr = tree.find(arg) || (!arg && tree.viewing);
			if (!pr || !pr.merged) return;
			tree.opened(pr);
			const link = `${pr.url}#merged`;
			if (beingOpened.has(link)) return void vscode.window.setStatusBarMessage(`#${pr.number} is already being opened`, 3000);
			beingOpened.add(link);
			const opening = (number) => tree.view && tree.view.webview.postMessage({ type: "opening", number });
			opening(pr.number);
			return Promise.resolve(vscode.commands.executeCommand("openProject.openPullRequest", { html_url: pr.url, merged: true })).finally(() => {
				beingOpened.delete(link);
				opening(undefined);
			});
		}),
		vscode.commands.registerCommand("pullRequests.copyLink", async (arg) => {
			const link = url(arg);
			if (!link) return;
			await vscode.env.clipboard.writeText(link);
			vscode.window.setStatusBarMessage(`Copied ${link}`, 3000);
		}),
		vscode.commands.registerCommand("pullRequests.copyTitle", async (arg) => {
			const pr = tree.find(arg) || (!arg && tree.shown);
			if (!pr || !pr.title) return;
			await vscode.env.clipboard.writeText(pr.title);
			vscode.window.setStatusBarMessage(`Copied ${pr.title}`, 3000);
		}),
		// A pull request's state changed from its row's or its overview's
		// right-click menu, as its merge box would
		vscode.commands.registerCommand("pullRequests.markReady", (arg) => arg && overviews.fromMenu(Number(arg.number), "ready")),
		vscode.commands.registerCommand("pullRequests.convertToDraft", (arg) => arg && overviews.fromMenu(Number(arg.number), "convertToDraft")),
		vscode.commands.registerCommand("pullRequests.mergePullRequest", (arg) => arg && overviews.fromMenu(Number(arg.number), "merge")),
		vscode.commands.registerCommand("pullRequests.closePullRequest", (arg) => arg && overviews.fromMenu(Number(arg.number), "close")),
		vscode.commands.registerCommand("pullRequests.reopenPullRequest", (arg) => arg && overviews.fromMenu(Number(arg.number), "reopen")),
		// Markdown Diff's review changed: the title line's count, the Pending
		// Review view, the status bar and the Files rows' unresolved counts follow
		vscode.commands.registerCommand("pullRequests.reviewChanged", () => {
			if (tree.thisPullRequest) tree.thisPullRequest.threadsChanged();
			return pendingReview.update();
		}),
		vscode.commands.registerCommand("pullRequests.signIn", () => tree.signIn()),
		// A branch with no pull request: GitHub's own page to open one, from gh
		vscode.commands.registerCommand("pullRequests.createPullRequest", async () => {
			if (!tree.dir) return;
			const { err } = await run("gh", ["pr", "create", "--web"], tree.dir);
			if (err) vscode.window.showErrorMessage(`Couldn't open GitHub's page for a new pull request: ${err}`);
		}),
		vscode.commands.registerCommand("pullRequests.openOnGitHub", (arg) => {
			if (!url(arg)) return;
			tree.opened(tree.find(arg));
			return vscode.env.openExternal(vscode.Uri.parse(url(arg)));
		}),
		// Coming back to the window fast-forwards this branch, and asks GitHub
		// again, each at most once every FOCUS_GAP_MS, so switching windows
		// back and forth does each once
		vscode.window.onDidChangeWindowState((e) => {
			if (e.focused && tree.thisPullRequest) tree.thisPullRequest.focusCatchUp();
			if (!e.focused || quiet() || !focused()) return;
			tree.refresh();
		}),
	);
	// Files and Commits are made before git is asked, so they draw the saved
	// copy in their first frame too
	tree.thisPullRequest = new ThisPullRequest(context, tree, run);
	tree.thisPullRequest.refreshEverything = refreshEverything;
	tree.thisPullRequest.register();
	await tree.load();
	const limits = limitItem(vscode, { repo: () => tree.repo, run, dir: tree.dir });
	context.subscriptions.push(limits, tree.listChanged.event(() => limits.update()));
	tree.thisPullRequest.sync();
	pendingReview.update();
	tree.watchSeen();
	context.subscriptions.push(
		tree.listChanged.event(() => pendingReview.update()),
		tree.branchChanged.event(() => pendingReview.update()),
	);
	// Layout Modes asks before it shows This Pull Request in a new window.
	// Made once the folder's branch is known, as activation is waited for.
	context.subscriptions.push(vscode.commands.registerCommand("pullRequests.branchHasPullRequest", ({ wait } = {}) => tree.branchHasPullRequest(wait)));
	tree.refresh();
	return tree;
}

module.exports = { activate, runCommand, SKELETON_BLOCK, SKELETON_ROW, checksOf, summary, fromGraphql, viewedText, ago, repoOf, blockHtml, mergedBlockHtml, listHtml, pageHtml, matches, searchQuery };
