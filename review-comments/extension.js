// Review Comments: a pull request's review threads, in VS Code's own comment
// boxes on text files and diffs (see text-comments.js), and in the Review
// Comments list in the bottom panel, which shows the checked-out branch's
// threads by file as VS Code's Comments panel does. Clicking one opens its
// file at it, at the commit it was left on when it's outdated.
//
// It owns the loaded reviews and everything sent to GitHub for a comment or
// a review (shared/review/reviews.js), which the rendered pages of Markdown
// Diff reach through what activate returns. Its commands, settings and
// context keys keep the names they had in Markdown Diff.
require("../shared/tool-path").addToolDirs();
const path = require("path");
const vscode = require("vscode");
const { FOCUS_GAP_MS } = require("../shared/refresh-gap");
const { outdatedMarks, outdatedPath } = require("./outdated-code");
const { useLimitStore, quiet } = require("../shared/github-limit");
const { confirmDiscardReview } = require("../shared/confirm");
const { GIT_SCHEME, commentList, threadComments, summaryOf, byTreeOrder, unresolvedInOrder, pendingComments } = require("../shared/review/comments");
const { askFinish, pendingCount } = require("../shared/review/finish-review");
const review = require("../shared/review/review");
const { Jobs, jobsOf, watchJobs } = require("../shared/background-jobs");
const { Seen, seenFile, seenKey, threadSince, newCount } = require("../shared/seen");
const { suggestionParts, lineBreaks } = require("../shared/suggestion");
const { ago } = require("../shared/ago");
const { reviewsOf } = require("../shared/review/reviews");
const { forkOf } = require("../shared/review/fork");
const { applySuggestionIn } = require("../shared/review/apply-suggestion");
const { exec } = require("../shared/gh");
const { textAt } = require("../shared/review/head-lines");
const { TextComments, textCommentsOn, textCommentsSetting, hunkLines, oldHunkLines, GITHUB_EXTENSION } = require("./text-comments");

// The list coming into view doesn't ask again within this
const SHOWN_MS = 30 * 1000;
// How soon coming back to the window loads the list again
const FOCUS_RELOAD_MS = FOCUS_GAP_MS;

// What owns the loaded reviews and the sends
let own = reviewsOf();
// Your VS Code GitHub sign-in's token
const uploadToken = async () => (await vscode.authentication.getSession("github", ["repo"], { createIfNone: true })).accessToken;
const applySuggestion = applySuggestionIn(vscode);
// The threads in VS Code's own comment boxes, while they show
let textComments;
// The rendered pages, once Markdown Diff gives them: { isRendered(uri),
// openComment(comment, uri, base), inFront() }
let pages;

let state;
// Which threads to show; resolved ones hidden at first
const FILTER_KEY = "commentFilter";
const commentFilter = () => state.get(FILTER_KEY, { resolved: false, unresolved: true });
// Whether the filter hides any comments, which turns its button blue
const showFilterButton = () => {
	const filter = commentFilter();
	return vscode.commands.executeCommand("setContext", "reviewComments.commentsFiltered", !(filter.resolved && filter.unresolved));
};
// Told each time the filter changes
const filterWatchers = new Set();

// A pull request's file at the commit an outdated comment was left on, as the
// GitHub Pull Requests extension addresses it, which serves its text
function outdatedFile(root, file, commit) {
	const query = { path: file, ref: commit, commit, base: false, isOutdated: true, rootPath: root };
	return vscode.Uri.from({ scheme: GIT_SCHEME, path: outdatedPath(file, commit), query: JSON.stringify(query) });
}

// The latest of an outdated file opened as text: its diff in the This Pull
// Request side bar when that shows its pull request, else the file on disk,
// in place of the outdated tab
async function openLatestText(found, uri) {
	const key = uri.toString();
	const holds = (tab) => {
		const input = tab && tab.input;
		return !!input && [input.uri, input.original, input.modified].some((u) => u && u.toString() === key);
	};
	await vscode.commands.executeCommand("pullRequests.openFile", found.path).then(undefined, () => {});
	if (holds(vscode.window.tabGroups.activeTabGroup.activeTab))
		await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(path.join(found.root, found.path)));
	const outdatedTabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter(holds);
	if (outdatedTabs.length) await vscode.window.tabGroups.close(outdatedTabs);
}

// A pull request's file where the branch left its base, as the GitHub Pull
// Requests extension addresses the old side of a checked-out pull request
function baseFile(root, file, commit) {
	const query = { path: file, ref: commit, commit, base: true, isOutdated: false, rootPath: root };
	return vscode.Uri.from({
		scheme: GIT_SCHEME,
		path: path.posix.join("/", `commit~${commit.slice(0, 8)}`, file),
		query: JSON.stringify(query),
	});
}

// A comment from the Review Comments list: { root, path, line, side, commit,
// outdated }. A Markdown file opens rendered, scrolled to the comment: a page
// already drawn is told to scroll, a new or loading one opens at it. A
// comment on a removed line opens the file's changes since the pull
// request's base, at that line of the old side. Any other file opens as text
// at the comment's line.
async function openComment(comment) {
	const uri = comment.outdated
		? outdatedFile(comment.root, comment.path, comment.commit)
		: vscode.Uri.file(path.join(comment.root, comment.path));
	const removed = comment.side === "left" && !comment.outdated;
	let base;
	if (removed) {
		base = baseFile(comment.root, comment.path, await forkOf(comment.root, await own.pullRequestInfo(comment.root)));
	}
	if (!pages || !pages.isRendered(uri)) {
		// A comment on the whole file has no line, and opens at the top
		const at = comment.line > 0 && new vscode.Position(comment.line - 1, 0);
		// Its box opened, whether it's drawn already or is as the file opens
		if (textComments && comment.id) textComments.openThread(removed ? base : uri, comment.id);
		if (removed) return vscode.commands.executeCommand("vscode.diff", base, uri, `${path.basename(comment.path)} (since the base)`);
		return vscode.commands.executeCommand("vscode.open", uri, at ? { selection: new vscode.Range(at, at) } : {});
	}
	return pages.openComment(comment, uri, removed ? base : undefined);
}

async function pullRequestBase(folder) {
	try {
		const root = (await exec("git", ["rev-parse", "--show-toplevel"], folder)).trim();
		const info = await own.savedInfo(root);
		return info && info.base ? { base: info.base, baseOid: info.baseOid } : undefined;
	} catch {
		return undefined;
	}
}

// The review comments of a folder's pull request as this window or the disk
// last had them, for Better Search to search; GitHub is never asked, so a
// folder whose pull request hasn't been loaded yet has none. Each thread
// carries what reviewComments.openComment needs to open it
async function commentsFor(folder) {
	try {
		const root = (await exec("git", ["rev-parse", "--show-toplevel"], folder)).trim();
		const info = await own.savedInfo(root);
		const loaded = info && own.savedReview(info);
		if (!loaded) return [];
		return threadComments(loaded.threads).map((t) => ({ ...t, root }));
	} catch {
		return [];
	}
}

// The thread Next and Previous Thread last went to
let lastThread;

// Every open folder's unresolved threads, file by file in the Files tree's
// order then by line, from the Review Comments list when it has them, else as
// the disk last had them; GitHub is never asked. Each carries what
// reviewComments.openComment needs.
async function unresolvedThreads(sources) {
	const loaded = sources.length ? sources : [];
	if (!loaded.length)
		for (const folder of vscode.workspace.workspaceFolders || []) {
			try {
				const root = (await exec("git", ["rev-parse", "--show-toplevel"], folder.uri.fsPath)).trim();
				const info = await own.savedInfo(root);
				const saved = info && (own.reviewNow(info) || own.savedReview(info));
				if (saved) loaded.push({ root, threads: saved.threads, seenKey: seenKey(`${info.owner}/${info.repo}`, info.number) });
			} catch {}
		}
	return loaded.flatMap(({ root, threads, seenKey: key }) => unresolvedInOrder(threads).map((t) => ({ ...t, root, seenKey: key })));
}

// Where you are: the file in front as a path in its repository, and the
// cursor's line in a text editor; a rendered page has no cursor, so its line
// is 0, before every thread in it
function spot(roots) {
	const inRoot = (uri) => {
		const root = roots.find((r) => uri.fsPath.startsWith(r + path.sep));
		return root && { root, path: path.relative(root, uri.fsPath).split(path.sep).join("/") };
	};
	const page = pages && pages.inFront();
	if (page && page.scheme === "file") return { ...inRoot(page), line: 0 };
	const editor = vscode.window.activeTextEditor;
	if (!editor) return undefined;
	const uri = editor.document.uri;
	const line = editor.selection.active.line + 1;
	if (uri.scheme === "file") return inRoot(uri) && { ...inRoot(uri), line };
	// The old side of a diff from This Pull Request names its file
	try {
		const { dir, file } = JSON.parse(uri.query);
		if (dir && file) return { root: dir, path: file, line };
	} catch {}
	return undefined;
}

// The thread step places away from where you are: the next one after the
// cursor, or the previous one before it, wrapping round. Going again from the
// thread it last went to steps from that thread, as a rendered page has no
// cursor to say where you are.
function threadStep(threads, here, last, step) {
	const n = threads.length;
	let index = last ? threads.findIndex((t) => t.id === last.id) : -1;
	if (index >= 0 && here && (threads[index].path !== here.path || threads[index].root !== here.root)) index = -1;
	if (index >= 0) return (index + step + n) % n;
	if (!here) return step > 0 ? 0 : n - 1;
	const after = (t) => (t.root === here.root ? byTreeOrder(t.path, here.path) : 0) || t.line - here.line;
	if (step > 0) {
		const next = threads.findIndex((t) => after(t) > 0);
		return next < 0 ? 0 : next;
	}
	const before = threads.map(after).findLastIndex((d) => d < 0);
	return before < 0 ? n - 1 : before;
}

// A folder's pull request and its review as this window last had it, loaded
// when it hasn't been
async function folderReview(folder) {
	const root = (await exec("git", ["rev-parse", "--show-toplevel"], folder)).trim();
	const info = await own.pullRequestInfo(root);
	const pr = { ...info, folder: root };
	const loaded = own.reviewNow(pr) || own.savedReview(pr) || (await own.loadReview(pr, (args) => own.gh(args, root)));
	return { pr, loaded };
}

// Your pending review on a folder's pull request: { number, pending, yours,
// comments }, each comment carrying what reviewComments.openComment needs to
// open it; undefined when there's no pull request
async function reviewState(folder) {
	try {
		const { pr, loaded } = await folderReview(folder);
		const comments = pendingComments(loaded.threads).map((c) => ({ ...c, root: pr.folder }));
		return { number: pr.number, pending: comments.length, yours: !!loaded.yours, comments };
	} catch {
		return undefined;
	}
}

// Finish Review, from the status bar and the overview: your
// pending review submitted, or discarded, with the choices Finish Review
// offers everywhere, then loaded again so every page and comment box shows it.
// discard: Discard Review, which asks only whether to discard
async function finishReview({ folder, draft, discard } = {}) {
	let pr;
	let loaded;
	try {
		({ pr, loaded } = await folderReview(folder));
	} catch (err) {
		return void vscode.window.showErrorMessage(`Couldn't find this branch's pull request: ${err.message}`);
	}
	if (!loaded.pendingReview && !pendingCount(loaded)) return void vscode.window.showInformationMessage("You have no review in progress.");
	const chosen = discard
		? (await confirmDiscardReview(vscode, pendingCount(loaded))) && { discard: true }
		: await askFinish(vscode, { yours: loaded.yours, pending: pendingCount(loaded), draft });
	if (!chosen) return;
	const run = own.runIn(pr.folder);
	const what = chosen.discard ? "discard" : "review";
	try {
		await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `Sending the ${what}…` }, async () => {
			await own.sends.finish(run, { pr, load: () => own.loadReview(pr, run, true), ...chosen });
		});
	} catch (err) {
		return void vscode.window.showErrorMessage(`GitHub didn't take the ${what}: ${err.message}`);
	}
	vscode.window.setStatusBarMessage(chosen.discard ? "Review discarded" : "Review submitted", 3000);
	await own.loadReview(pr, run, true).catch(() => {});
	return chosen;
}

// Your review submitted as APPROVE, REQUEST_CHANGES or COMMENT, then loaded
// again so every page and comment box shows it: {} or { error }
// `jobs` is the folder of the asker's own jobs and `meta` what it's told with
async function submitReview({ folder, event, body, jobs, meta }) {
	try {
		const root = (await exec("git", ["rev-parse", "--show-toplevel"], folder)).trim();
		const run = own.runIn(root);
		const known = await own.knownInfo(root).catch(() => undefined);
		const load = async () => {
			const pr = { ...(await own.pullRequestInfo(root)), folder: root };
			return own.loadReview(pr, run, true);
		};
		await own.sends.finish(run, { pr: known && { ...known, folder: root }, load, event, body }, { jobs: jobs && new Jobs(jobs), meta });
		await load().catch(() => {});
		return {};
	} catch (err) {
		return { error: err.message };
	}
}

// Comment on File, from the Files list's right-click menu: the file opened
// as its row opens it, then the same box a line's comment takes opened at
// its top: on the rendered page for a Markdown file, else above the text's
// first line. row is the Files list's row ({ path }), or the file.
async function commentOnFile(row) {
	const uri = row instanceof vscode.Uri ? row : undefined;
	const folder = uri ? path.dirname(uri.fsPath) : ((vscode.workspace.workspaceFolders || [])[0] || {}).uri?.fsPath;
	if (!folder) return;
	let pr;
	try {
		({ pr } = await folderReview(folder));
	} catch (err) {
		return vscode.window.showErrorMessage(`Couldn't find this branch's pull request: ${err.message}`);
	}
	const file = uri ? path.relative(pr.folder, uri.fsPath).split(path.sep).join("/") : row && row.path;
	if (!file) return;
	const worktree = vscode.Uri.file(path.join(pr.folder, file));
	await vscode.commands.executeCommand("pullRequests.openFile", file).then(undefined, () => {});
	if (pages && pages.isRendered(worktree)) {
		// A page in place of its diff takes no comment, as on a file only
		// moved, so the file opens on its own
		const { input } = vscode.window.tabGroups.activeTabGroup.activeTab || {};
		if (input instanceof vscode.TabInputWebview && input.viewType.endsWith("pullRequests.unchanged")) await vscode.commands.executeCommand("vscode.openWith", worktree, "markdownDiff.file", { preview: true });
		return vscode.commands.executeCommand("markdownDiff.page.commentOnFile");
	}
	const front = vscode.window.activeTextEditor;
	const shown = front && front.document.uri.path === worktree.path ? front.document.uri : undefined;
	if (!shown) await vscode.window.showTextDocument(worktree, { preview: true }).then(undefined, () => {});
	return textComments && textComments.commentOnFile(shown || worktree);
}

// A file at a commit, for GIT_SCHEME's addresses: { path, commit,
// rootPath }. A commit not in the clone, such as one a push replaced, is
// fetched from origin first.
async function gitFileText(uri) {
	const { path: file, commit, rootPath } = JSON.parse(uri.query);
	return textAt(exec, rootPath, file, commit).catch(() => "");
}

// The path a file at one commit was moved from since another, undefined for
// one that wasn't
async function nameAt(root, from, to, file) {
	if (await exec("git", ["cat-file", "-e", `${from}:${file}`], root).then(() => true, () => false)) return undefined;
	const out = await exec("git", ["diff-tree", "-r", "-z", "-M", "--diff-filter=R", "--name-status", from, to], root).catch(() => "");
	const fields = out.split("\0");
	for (let i = 0; i + 2 < fields.length; i += 3) if (fields[i + 2] === file) return fields[i + 1];
	return undefined;
}

// Where a text document sits in its pull request, for the comment boxes:
// the file in the worktree (the new side), the This Pull Request side bar's
// old side where the branch left its base, each taking new comments on its
// diff's lines, or a file at an outdated comment's commit. Undefined for
// anything else.
async function textPlace(uri, wantedHead) {
	let root;
	let file;
	let side = "right";
	let outdated;
	// The base side's own path, when the pull request renames the file
	let oldPath;
	// The pull request's head, for a new side shown from git, not the worktree
	let head;
	if (uri.scheme === "file") {
		root = (await exec("git", ["rev-parse", "--show-toplevel"], path.dirname(uri.fsPath))).trim();
		file = path.relative(root, uri.fsPath).split(path.sep).join("/");
	} else if (uri.scheme === GIT_SCHEME) {
		const query = JSON.parse(uri.query);
		root = query.rootPath;
		file = query.path;
		if (query.base) side = "left";
		else if (query.isOutdated) outdated = query.commit;
		else return undefined;
	} else if (uri.scheme === "pullRequests-git") {
		const query = JSON.parse(uri.query);
		root = query.dir;
		file = query.file;
		const info = await own.pullRequestInfo(root);
		// The new side at the pull request's head, as Since You Viewed Each
		// File and a commit range open it
		if (query.ref && query.ref === info.head) head = info.head;
		else if (query.ref !== (await forkOf(root, info))) return undefined;
		else {
			side = "left";
			// Its address's path is the file's path at the base, its query's
			// the pull request's path for it
			const at = uri.path.replace(/^\//, "");
			if (at && at !== file) oldPath = at;
		}
	} else return undefined;
	const info = await own.pullRequestInfo(root);
	if (!outdated && !info.files.includes(file)) return undefined;
	// GitHub takes a new comment only on the diff's lines, since where the
	// branch left its base, with their lines around them: on the new side its
	// hunks, on the base side the lines it removed, all of a deleted file's.
	// A renamed file is diffed from its old path, so the removed lines are
	// numbered as the base has them and the rest aren't all added ones.
	// A file in the worktree takes them on GitHub's diff, to the pull
	// request's head as pushed, whose lines the comment boxes move past edits
	// not yet pushed; else on the diff to the worktree, when git can't read
	// that head even after fetching it
	let hunks = [];
	let hunksAt = uri.scheme === "file" && !outdated ? wantedHead || info.head : undefined;
	const parse = side === "left" ? oldHunkLines : hunkLines;
	const diff = async (to) => {
		const fork = await forkOf(root, info);
		const was = oldPath || (side === "right" && to && (await nameAt(root, fork, to, file)));
		const paths = was ? ["-M", "--", was, file] : ["--", file];
		return exec("git", ["diff", "--unified=3", fork, ...(to ? [to] : []), ...paths], root);
	};
	if (hunksAt)
		hunks = await diff(hunksAt)
			.catch(() => exec("git", ["fetch", "-q", "origin", hunksAt], root).then(() => diff(hunksAt)))
			.then(parse, () => {
				hunksAt = undefined;
				return diff().then(parse, () => []);
			});
	else if (!outdated) hunks = await diff(head).then(parse, () => []);
	return {
		...(hunksAt ? { hunksAt } : {}),
		folder: root,
		owner: info.owner,
		repo: info.repo,
		number: info.number,
		path: file,
		side,
		outdated,
		canAdd: hunks.length > 0,
		hunks,
	};
}

// The Review Comments list: the review threads of the pull request of each
// open folder's checked-out branch, by file, as the Comments panel shows them:
// a thread's replies on a row under it, its unresolved count on the tab, and
// how many the filter shows of all of them. GitHub is asked when the list
// comes into view and on Refresh; the text filter filters what it last said.
class CommentsList {
	constructor() {
		this.changed = new vscode.EventEmitter();
		this.onDidChangeTreeData = this.changed.event;
		this.files = [];
		this.sources = [];
		// Kept for this window until cleared
		this.text = "";
	}
	// The threads as last saved show at once, then as GitHub says; fresh after
	// a change made on GitHub. opening: at startup, when a page that has just
	// opened may have loaded them moments ago, or within `within` milliseconds
	async load(fresh, opening, within) {
		if (this.view && !this.loaded) this.view.message = "Loading comments…";
		this.loaded = true;
		const found = [];
		for (const folder of vscode.workspace.workspaceFolders || []) {
			try {
				const root = (await exec("git", ["rev-parse", "--show-toplevel"], folder.uri.fsPath)).trim();
				found.push({ root, pr: await own.pullRequestInfo(root) });
			} catch {}
		}
		const saved = found.map(({ root, pr }) => ({ root, pr, review: own.savedReview(pr) }));
		if (saved.every((s) => s.review)) {
			this.sources = saved.map(({ root, pr, review }) => this.source(root, pr, review));
			this.render();
		}
		const sources = [];
		for (const { root, pr } of found) {
			try {
				const recent = opening && own.loadedRecently(pr, within) && own.reviewNow(pr);
				const loaded = recent || (await own.loadReview(pr, (args) => own.gh(args, root), fresh));
				own.forgetMoved(root, pr.number, loaded.head);
				sources.push(this.source(root, pr, loaded));
			} catch {}
		}
		this.sources = sources;
		this.looked();
		this.render();
	}
	// A pull request's threads as the list keeps them, with its entry in the
	// shared last-seen file and who you are on GitHub
	source(root, pr, loaded) {
		const viewer = (loaded.viewer && loaded.viewer.login) || "";
		return { root, key: own.reviewKey(pr), seenKey: seenKey(`${pr.owner}/${pr.repo}`, pr.number), viewer, threads: loaded.threads };
	}
	// A pull request seen for the first time has nothing new on it, and the
	// list in view counts as opening its pull request's comments
	looked() {
		if (!this.seen || !this.sources.length) return;
		this.seen.meet(this.sources.map((s) => s.seenKey));
		if (this.view && this.view.visible) for (const s of this.sources) this.seen.opened(s.seenKey);
	}
	// A thread opened or expanded: its dot clears
	viewed(thread) {
		if (!this.seen || !thread || !thread.id || !thread.seenKey) return;
		this.seen.viewed(thread.seenKey, thread.id);
		this.render();
	}
	// A review loaded by a page shows here too
	update(key, loaded) {
		const source = this.sources.find((s) => s.key === key);
		if (!source) return;
		source.threads = loaded.threads;
		this.render();
	}
	render() {
		const files = [];
		let total = 0;
		let unresolved = 0;
		const seen = this.seen ? this.seen.read() : {};
		for (const { root, threads, seenKey: key, viewer } of this.sources) {
			total += threads.length;
			unresolved += threads.filter((t) => !t.isResolved).length;
			// A thread with a comment from someone else since you last looked
			const comments = new Map(
				threads.map((t) => [t.id, t.comments.nodes.map((c) => ({ author: c.author && c.author.login, at: c.createdAt }))]),
			);
			const fresh = (t) => newCount(comments.get(t.id) || [], threadSince(seen, key, t.id), viewer) > 0;
			for (const file of commentList(threads, { ...commentFilter(), text: this.text }))
				files.push({ ...file, root, threads: file.threads.map((t) => ({ ...t, seenKey: key, fresh: fresh(t) })) });
		}
		const shown = files.reduce((n, f) => n + f.threads.length, 0);
		const text = this.text && `Filter: "${this.text}"`;
		let message;
		if (!(vscode.workspace.workspaceFolders || []).length) message = "Open a folder to see its pull request's comments.";
		else if (!total) message = "No review comments on this branch's pull request.";
		else if (!files.length && text) message = `${text} · No comments match.`;
		// Above the list, as a panel with one view has no header to show it in
		else if (shown < total) message = [text, `Showing ${shown} of ${total}`].filter(Boolean).join(" · ");
		this.files = files;
		if (!!total !== this.hasComments)
			vscode.commands.executeCommand("setContext", "reviewComments.hasComments", (this.hasComments = !!total));
		if (this.view) {
			this.view.message = message;
			this.view.badge = unresolved
				? { value: unresolved, tooltip: `${unresolved} unresolved comment${unresolved === 1 ? "" : "s"}` }
				: undefined;
		}
		this.changed.fire();
	}
	getChildren(node) {
		if (!node) return this.files;
		if (node.threads) return node.threads.map((t) => ({ ...t, root: node.root, path: node.path }));
		if (node.replies && !node.reply) return [{ ...node, reply: true }];
		return [];
	}
	getTreeItem(node) {
		if (node.threads) {
			const item = new vscode.TreeItem(path.basename(node.path), vscode.TreeItemCollapsibleState.Expanded);
			item.resourceUri = vscode.Uri.file(path.join(node.root, node.path));
			item.description = path.dirname(node.path) === "." ? "" : path.dirname(node.path);
			item.iconPath = vscode.ThemeIcon.File;
			return item;
		}
		const open = {
			command: "reviewComments.openComment",
			title: "Open Comment",
			arguments: [
				{ root: node.root, path: node.path, line: node.line, side: node.side, commit: node.commit, outdated: node.outdated, id: node.id, seenKey: node.seenKey },
			],
		};
		if (node.reply) {
			const item = new vscode.TreeItem(node.replies === 1 ? "1 reply" : `${node.replies} replies`);
			item.description = `Last reply from ${node.lastAuthor} · ${ago(node.lastAt, Date.now())}`;
			item.iconPath = new vscode.ThemeIcon("indent");
			item.command = open;
			return item;
		}
		// The comment cut short, so the line and age after it stay in view
		const text = summaryOf(node.body);
		const short = text.length > COMMENT_CHARS ? text.slice(0, COMMENT_CHARS - 1).trimEnd() + "…" : text;
		const item = new vscode.TreeItem(
			`${node.author}: ${short}`,
			node.replies ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None,
		);
		item.description = [node.file ? "File" : `Ln ${node.line}`, node.outdated && "Outdated", ago(node.at, Date.now())].filter(Boolean).join(" · ");
		// Coloured by the decoration below when outdated
		item.resourceUri = vscode.Uri.from({ scheme: COMMENT_SCHEME, path: `/${node.id}`, query: node.outdated ? "outdated" : "" });
		// A blue dot in place of the comment icon while someone else has written
		// on it since you last opened or expanded it
		item.iconPath = node.fresh
			? new vscode.ThemeIcon("circle-filled", new vscode.ThemeColor("charts.blue"))
			: new vscode.ThemeIcon(node.resolved ? "comment" : "comment-unresolved");
		// A suggestion's lines in a code block under its name
		const body = suggestionParts(node.body)
			.map((p) => (!p.suggestion ? lineBreaks(p.text) : `\n*Suggested change*\n\n\`\`\`\n${p.suggestion.join("\n")}\n\`\`\`\n`))
			.join("");
		const fresh = node.fresh ? "*New replies since you last looked*\n\n" : "";
		item.tooltip = new vscode.MarkdownString(`${fresh}**${node.author}**${node.resolved ? " (resolved)" : ""}\n\n${body}`);
		item.contextValue = node.resolved ? "resolved" : "unresolved";
		item.command = open;
		return item;
	}
}

// How long after a send another window left has ended its comments load
// again, so several ending together load them once
const ENDED_MS = 500;

// How much of a comment a row in the Review Comments list shows
const COMMENT_CHARS = 60;

// A thread row in the Review Comments list, for its outdated colour
const COMMENT_SCHEME = "markdown-diff-comment";
const outdatedDecoration = {
	provideFileDecoration: (uri) =>
		uri.scheme === COMMENT_SCHEME && uri.query === "outdated"
			? new vscode.FileDecoration("!", "Outdated", new vscode.ThemeColor("editorWarning.foreground"))
			: undefined,
};

// The Review Comments list's text filter, and the context key that shows
// its clear button while one is set
function setCommentText(list, text) {
	if (text === list.text) return;
	list.text = text;
	vscode.commands.executeCommand("setContext", "reviewComments.commentSearch", !!text);
	list.render();
}

// Where the reviews, jobs and answers are kept: Markdown Diff's folder, which
// had them before this extension, so a send started by a window from before
// it finishes and is told, and what was saved is drawn
const storageOf = (context) => context.globalStorageUri && path.join(path.dirname(context.globalStorageUri.fsPath), "justinkek.markdown-diff-kek");

function activate(context) {
	state = context.globalState;
	showFilterButton();
	const storageDir = storageOf(context);
	useLimitStore(context);
	const jobs = jobsOf(storageDir && { globalStorageUri: { fsPath: storageDir } });
	own = reviewsOf({ storageDir, jobs, uploadToken });
	// A send an earlier or another window left, once it has ended: the
	// comments loaded again, so pages and code files show what it did
	let ended;
	watchJobs(vscode, context, jobs, undefined, () => {
		clearTimeout(ended);
		ended = setTimeout(() => vscode.commands.executeCommand("reviewComments.refreshComments"), ENDED_MS);
	});
	const list = new CommentsList();
	list.view = vscode.window.createTreeView("reviewComments.comments", { treeDataProvider: list, showCollapseAll: true });
	// Which threads show, resolved and unresolved, and, for the list, its
	// text filter, each a box in one menu, applied on Enter
	async function pickCommentFilter(withText) {
		const filter = commentFilter();
		const items = [
			withText && { label: "$(search) By Text…", description: list.text ? `"${list.text}"` : "", key: "text", picked: !!list.text },
			{ label: "Show Resolved", key: "resolved", picked: filter.resolved },
			{ label: "Show Unresolved", key: "unresolved", picked: filter.unresolved },
		].filter(Boolean);
		const picked = await vscode.window.showQuickPick(items, { canPickMany: true, title: "Filter Comments", placeHolder: "Tick the filters to turn on, then press Enter" });
		if (!picked) return;
		const on = (key) => picked.some((i) => i.key === key);
		const chosen = { resolved: on("resolved"), unresolved: on("unresolved") };
		if (chosen.resolved !== filter.resolved || chosen.unresolved !== filter.unresolved) {
			await state.update(FILTER_KEY, chosen);
			showFilterButton();
			for (const told of filterWatchers) told(chosen);
			if (textComments) textComments.redrawAll();
			reloadList();
		}
		if (!withText) return;
		if (!on("text")) return setCommentText(list, "");
		if (!list.text) return vscode.commands.executeCommand("reviewComments.searchComments");
	}
	// When you last looked at each pull request and thread, shared with the
	// Pull Requests list, which marks new comments from the same file; the
	// list is drawn again when either extension writes it
	if (storageDir) {
		list.seen = new Seen(seenFile(storageDir));
		context.subscriptions.push(list.seen.watch(() => list.sources.length && list.render()));
	}
	const reloadList = (fresh) => list.load(fresh === true).catch(() => {});
	let listFocusLoaded = 0;
	const watchReview = (key, loaded) => list.update(key, loaded);
	own.watchers.add(watchReview);
	context.subscriptions.push({ dispose: () => own.watchers.delete(watchReview) });
	context.subscriptions.push(
		list.view,
		list.view.onDidChangeVisibility((e) => e.visible && list.load(false, true, SHOWN_MS).catch(() => {})),
		vscode.window.onDidChangeWindowState((w) => {
			if (!w.focused || !list.view.visible || quiet() || Date.now() - listFocusLoaded < FOCUS_RELOAD_MS) return;
			listFocusLoaded = Date.now();
			reloadList();
		}),
		// Opening or expanding a thread clears its dot
		list.view.onDidExpandElement((e) => !e.element.reply && list.viewed(e.element)),
		vscode.commands.registerCommand("reviewComments.openComment", (comment) => {
			list.viewed(comment);
			return openComment(comment);
		}),
		vscode.commands.registerCommand("reviewComments.commentsFor", commentsFor),
		vscode.commands.registerCommand("reviewComments.pullRequestBase", pullRequestBase),
		...[
			["reviewComments.nextThread", 1],
			["reviewComments.previousThread", -1],
		].map(([command, step]) =>
			vscode.commands.registerCommand(command, async () => {
				const threads = await unresolvedThreads(list.sources);
				if (!threads.length) return vscode.window.setStatusBarMessage("No unresolved threads", 3000);
				const index = threadStep(threads, spot([...new Set(threads.map((t) => t.root))]), lastThread, step);
				const thread = (lastThread = threads[index]);
				list.viewed(thread);
				await openComment(thread);
				vscode.window.setStatusBarMessage(`Thread ${index + 1} of ${threads.length}`, 4000);
			}),
		),
		vscode.commands.registerCommand("reviewComments.refreshComments", () => reloadList(true)),
		// The text filter: a box that filters the list as you type, by author or
		// words; Escape puts back the text it opened with
		vscode.commands.registerCommand("reviewComments.searchComments", () => {
			const before = list.text;
			const box = vscode.window.createInputBox();
			box.title = "Filter Review Comments";
			box.placeholder = "Filter (e.g. text, author)";
			box.prompt = "Matches a comment's words or its author, as you type; the list's clear button removes it";
			box.value = before;
			// The filter stays when the box closes, by Enter or by clicking a
			// result; the clear button in the list's title bar removes it
			box.onDidChangeValue((value) => setCommentText(list, value.trim()));
			box.onDidAccept(() => box.hide());
			box.onDidHide(() => box.dispose());
			box.show();
		}),
		vscode.commands.registerCommand("reviewComments.clearCommentSearch", () => setCommentText(list, "")),
		vscode.window.registerFileDecorationProvider(outdatedDecoration),
		outdatedMarks(vscode, { openLatest: openLatestText }),
		// A row of the Review Comments list: its first comment's link copied, or
		// opened on GitHub
		vscode.commands.registerCommand("reviewComments.copyThreadLink", async (thread) => {
			if (!thread || !thread.url) return vscode.window.showErrorMessage("GitHub gave no link for this comment.");
			await vscode.env.clipboard.writeText(thread.url);
			vscode.window.setStatusBarMessage("Comment link copied", 3000);
		}),
		vscode.commands.registerCommand("reviewComments.openThreadOnGitHub", (thread) => {
			if (!thread || !/^https:\/\//.test(thread.url || "")) return vscode.window.showErrorMessage("GitHub gave no link for this comment.");
			return vscode.env.openExternal(vscode.Uri.parse(thread.url));
		}),
		// The hover buttons on a thread: resolve it, or reopen it, on GitHub
		...[
			["reviewComments.resolveThread", true],
			["reviewComments.reopenThread", false],
		].map(([command, resolved]) =>
			vscode.commands.registerCommand(command, async (thread) => {
				try {
					await own.sends.resolve(own.runIn(thread.root), undefined, { thread: thread.id, find: (id) => id, resolved });
				} catch (err) {
					vscode.window.showErrorMessage(`GitHub didn't take the change: ${err.message}`);
				}
				await reloadList(true);
			}),
		),
	);
	// This branch's pull request's threads, asked of GitHub once the window
	// is up, behind everything else, so the list and pages have them before
	// any click
	setTimeout(() => list.load(false, true).catch(() => {}), 0);
	// The pending review, for the count on the This Pull Request view's title
	// line, which is told whenever a load changes it
	const reviewChanged = () => vscode.commands.executeCommand("pullRequests.reviewChanged").then(undefined, () => {});
	own.watchers.add(reviewChanged);
	context.subscriptions.push(
		{ dispose: () => own.watchers.delete(reviewChanged) },
		vscode.workspace.registerTextDocumentContentProvider(GIT_SCHEME, { provideTextDocumentContent: gitFileText }),
		vscode.commands.registerCommand("reviewComments.reviewState", reviewState),
		vscode.commands.registerCommand("reviewComments.submitReview", submitReview),
		vscode.commands.registerCommand("reviewComments.finishReview", finishReview),
	);
	// The threads in VS Code's own comment boxes on text files and diffs
	const setting = textCommentsSetting((section) => vscode.workspace.getConfiguration(section));
	if (textCommentsOn(setting, vscode.extensions && vscode.extensions.getExtension(GITHUB_EXTENSION))) {
		textComments = new TextComments(vscode, {
			placeOf: textPlace,
			commentFilter,
			saved: (pr) => own.savedReview(pr),
			// An editor coming into view draws the review loaded within
			// RECENT_MS rather than asking again: opening a pull request's files
			// one after another asked GitHub on every one
			load: (pr, fresh) => (!fresh && own.loadedRecently(pr) && own.reviewNow(pr) ? Promise.resolve(own.reviewNow(pr)) : own.loadReview(pr, (args) => own.gh(args, pr.folder), fresh)),
			run: own.runIn,
			watchers: own.watchers,
			keyOf: own.reviewKey,
			review,
			sends: own.sends,
			postSingle: own.postComment,
			upload: own.upload,
			uploadToken,
			applySuggestion,
			headText: (pr, head) => textAt(exec, pr.folder, pr.path, head),
			seen: list.seen,
			seenKeyOf: (pr) => seenKey(`${pr.owner}/${pr.repo}`, pr.number),
		});
		textComments.start(context);
	}
	context.subscriptions.push(
		vscode.commands.registerCommand("reviewComments.commentOnFile", commentOnFile),
		// Which threads the pages show, resolved and unresolved, as the
		// Comments panel's filter offers; kept for every page
		vscode.commands.registerCommand("reviewComments.filterComments", () => pickCommentFilter(false)),
		// The same, from its blue button while a filter hides comments
		vscode.commands.registerCommand("reviewComments.filterCommentsFiltered", () => pickCommentFilter(false)),
		// The Review Comments list's one funnel: By Text first, as Filter Files
		// has By Name, then what the pages show. By Text ticked opens the text
		// box; unticked, it clears the text
		vscode.commands.registerCommand("reviewComments.filterCommentList", () => pickCommentFilter(true)),
	);
	return {
		reviews: own,
		seen: list.seen,
		commentFilter,
		applySuggestion,
		// Comment notices shown under this extension's name
		showErrorMessage: (...args) => vscode.window.showErrorMessage(...args),
		onFilter(told) {
			filterWatchers.add(told);
			return { dispose: () => filterWatchers.delete(told) };
		},
		// The rendered pages, and the filter chosen before this extension kept it
		async usePages(given, { filter } = {}) {
			pages = given;
			if (!filter || state.get(FILTER_KEY)) return;
			await state.update(FILTER_KEY, filter);
			showFilterButton();
			if (textComments) textComments.redrawAll();
			list.render();
		},
	};
}

// A window closing or reloading waits for what GitHub said to be saved, so
// the next window draws it
function deactivate() {
	return own.cacheWritten();
}

module.exports = { activate, deactivate };
