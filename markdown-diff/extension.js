// Markdown Diff: a Markdown file's changes as one rendered page, as GitHub's
// rich diff shows them: removed blocks in red, added ones in green, and inside
// a changed paragraph the removed and added words marked. Side by side (the
// old file on the left, the new on the right, each block level with its
// counterpart) or inline, remembered between pages. VS Code's own Markdown
// extension renders each block, with its preview's styles.
//
// A Markdown diff opening in a tab is replaced by this page, unless
// markdownDiff.openRendered is off: the page opens at once showing
// "Loading", and the diff closes. The page's "Text diff" button opens the
// usual text diff instead, and the button in a text diff's title bar opens
// the page again. The page's own buttons sit in the tab's toolbar. Pages open
// inline at first. The page redraws as either side changes, saved or not,
// shows the file's images, and opens its links. Cmd+F opens the page's own
// find box (match case, whole word and regular expressions, as the
// editor's), and Cmd+clicking a block opens the text diff at that line.
//
// The page is also the editor for a Markdown file (markdownDiff.file, made
// the default for *.md in the settings): the file rendered, in one column,
// with the checked-out branch's pull request's comments when it changes the
// file, and + for new ones when it adds it. Cmd+clicking a block opens the
// text editor at that line. A pull request's file at an old commit, opened
// from an outdated comment, renders the same way with that commit's threads,
// under a bar saying it's outdated whose Open latest opens the file as it is
// now.
//
// On a pull request's diff (from the GitHub Pull Requests extension), the
// pull request's review threads on the file show under their blocks, through
// the gh command: + on a block adds a comment to your pending review or posts
// it at once; threads take replies, resolve and unresolve; your own comments
// can be edited or deleted; and the review box submits your review as
// approve, request changes or comment.
//
// Review Comments, the extension it depends on, owns the reviews and the
// sends, and shows the same threads in text files and in its list.
require("../shared/tool-path").addToolDirs();
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");
const { FOCUS_GAP_MS } = require("../shared/refresh-gap");
const { diffMarkdown, sides, commentableLines } = require("./diff");
const { mapLine } = require("../better-git/map-line");
const { timelinePin } = require("./timeline-pin");
const { pullUrl } = require("../shared/github");
const { limitedUntil, quiet } = require("../shared/github-limit");
const { confirmDiscardReview } = require("../shared/confirm");
const {
	GIT_SCHEME,
	pullRequestOf,
	signedImages,
	threadsOf,
	placeThreads,
	onShownLines,
} = require("../shared/review/comments");
const { askFinish, openFinishBox, pendingCount } = require("../shared/review/finish-review");
const { markdownColours } = require("../shared/theme");
const { isMarkdownFile, isMdxFile, mdxAsText } = require("../shared/markdown-file");
const { withUploadedImages } = require("../shared/upload");
const { exportMarkdown, exportChanges, comparedWith, previewCss } = require("./export");
const review = require("../shared/review/review");
const { enterInList, inFence, tabInList } = require("../shared/list");
const { seenKey, threadSince, newCount } = require("../shared/seen");
const { pageHtml, threadHtml } = require("./page");
const { suggestionHtml, suggestionParts, lineBreaks } = require("../shared/suggestion");
const { escapeHtml } = require("../shared/review/thread-html");
const { codicons, codiconRoots } = require("./codicons");
const { mermaidRoots, mermaidScript } = require("./mermaid");
const { renderRows } = require("./render");
const { htmlRows, FrameServer } = require("./html-page");
const { folderOf, repositoryPath, placesOf } = require("./places");
const { exec } = require("../shared/gh");
const { unify, textAt, lineMover } = require("../shared/review/head-lines");
const { sendOnce } = require("../shared/review/once");
// What the pages send that would post on GitHub, each sent once
const SENT_ONCE = new Set(["comment", "reply", "edit"]);
const pageSends = sendOnce();

// The Review Comments extension, which this one depends on, so VS Code has
// started it first: it owns the loaded reviews, the sends and the comment
// filter. `own` is its reviews, and places where a file sits in its pull
// request
const REVIEW_COMMENTS = "justinkek.review-comments";
let comments;
let own;
let places;
const commentFilter = () => comments.commentFilter();

// The layout last chosen on a page, inline at first
let state;
const LAYOUT_KEY = "layout";
const layoutNow = () => state.get(LAYOUT_KEY, "inline");
// The width the comment column beside an HTML file was last dragged to, kept
// for every HTML page opened after; none for its default
const COLUMN_WIDTH_KEY = "htmlColumnWidth";
// Hide Whitespace: changes only to spaces, tabs and line breaks left out of
// every page, kept for the next window
const WHITESPACE_KEY = "hideWhitespace";
const hidingWhitespace = () => !!(state && state.get(WHITESPACE_KEY, false));
const showWhitespaceButton = () => vscode.commands.executeCommand("setContext", "markdownDiff.hideWhitespace", hidingWhitespace());
async function setHideWhitespace(on) {
	await state.update(WHITESPACE_KEY, on);
	showWhitespaceButton();
	for (const page of pages) page.redraw && page.redraw();
}
// Which of Show Inline and Show Side by Side the tab's toolbar shows
const showLayoutButton = () =>
	vscode.commands.executeCommand("setContext", "markdownDiff.inline", layoutNow() === "inline");

// VS Code's Markdown styles
const media = () => path.join(vscode.env.appRoot, "extensions", "markdown-language-features", "media");
// What an export runs Chrome with, and where the preview's styles are
const exportDeps = () => ({ execFile: (...args) => require("child_process").execFile(...args), mediaDir: media() });

// A page's webview options: scripts on, and reading VS Code's Markdown
// styles and icon font, Mermaid, the open folders and the file's own folder
function webviewOptions(folder) {
	const roots = [vscode.Uri.file(media()), ...codiconRoots(), ...mermaidRoots(), ...(vscode.workspace.workspaceFolders || []).map((f) => f.uri)];
	if (folder) roots.push(folder);
	return { enableScripts: true, localResourceRoots: roots };
}

const LOADING = `<!DOCTYPE html><html><body style="padding: 8px 32px; color: var(--vscode-descriptionForeground)">Loading the rendered diff…</body></html>`;

// How long the page waits after a change before drawing again
const REDRAW_MS = 300;
// How soon coming back to the window loads a page's comments again
const FOCUS_RELOAD_MS = FOCUS_GAP_MS;
// How long a done action's note stays in the status bar
const STATUS_MS = 3000;

const isHtml = (uri) => /\.html?$/i.test(uri.path);
const renderingHtml = () => vscode.workspace.getConfiguration("markdownDiff").get("renderHtml", true);
// Whether a file is drawn as the rendered page: a Markdown file, or an HTML
// file drawn whole in a frame beside its comments, unless
// markdownDiff.renderHtml is off
const isRendered = (uri) => isMarkdownFile(uri.path) || (isHtml(uri) && renderingHtml());
// A file's text rendered by VS Code's Markdown, an .mdx file's component tags
// shown as text
const renderFor = (uri) => (text) => vscode.commands.executeCommand("markdown.api.render", uri && isMdxFile(uri.path) ? mdxAsText(text) : text);
// The one server the frames of HTML pages load their files from
const frameServer = new FrameServer();

// Diffs the user asked to see as text, by their modified side, so they aren't
// replaced again
const asText = new Set();

// The page in front, for the tab's toolbar buttons
let activePage;
// The status bar's "Change 3 of 12" for the page in front, from what it last
// said (see showChange)
let changeItem;
// Whether the page in front has changes to step through, for the tab's
// Previous Change, Next Change and Toggle Inline buttons
let hasChanges = false;
// Whether the page in front shows Annotate's column, for its Close Annotations
let annotatedShown = false;
let onDiskShown = false;
let markdownShown = false;
let htmlShown = false;
// Whether the page in front is an HTML file that takes a comment on the
// whole file, for the tab's Comment on File button
let htmlCommentShown = false;
// A command given no file, or from the page's right-click menu, which gives
// the webview instead, means the file of the page in front
function pageFile(arg) {
	if (arg && (arg.scheme || arg.resourceUri)) return arg;
	return activePage && activePage.panel.active ? activePage.modified : arg;
}

function showChange() {
	const onDisk = !!(activePage && activePage.panel.active && activePage.modified && activePage.modified.scheme === "file");
	if (onDisk !== onDiskShown) vscode.commands.executeCommand("setContext", "markdownDiff.onDisk", (onDiskShown = onDisk));
	const markdown = !!(activePage && activePage.panel.active && activePage.modified && isMarkdownFile(activePage.modified.path));
	if (markdown !== markdownShown) vscode.commands.executeCommand("setContext", "markdownDiff.markdownPage", (markdownShown = markdown));
	const html = !!(activePage && activePage.panel.active && activePage.html);
	if (html !== htmlShown) vscode.commands.executeCommand("setContext", "markdownDiff.htmlPage", (htmlShown = html));
	const htmlComment = !!(activePage && activePage.panel.active && activePage.html && activePage.canComment);
	if (htmlComment !== htmlCommentShown) vscode.commands.executeCommand("setContext", "markdownDiff.htmlCommentable", (htmlCommentShown = htmlComment));
	const change = activePage && activePage.panel.active && activePage.change;
	const now = !!(change && change.total);
	if (now !== hasChanges) vscode.commands.executeCommand("setContext", "markdownDiff.hasChanges", (hasChanges = now));
	const annotated = !!(activePage && activePage.panel.active && activePage.blame);
	if (annotated !== annotatedShown) vscode.commands.executeCommand("setContext", "markdownDiff.annotated", (annotatedShown = annotated));
	if (!changeItem || !change || !change.total) return changeItem && changeItem.hide();
	const s = change.total === 1 ? "" : "s";
	changeItem.text = change.current ? `Change ${change.current} of ${change.total}` : `${change.total} change${s}`;
	changeItem.show();
}
// What GitHub refused with no box left to hold it, its text there to copy:
// whether it was
async function offerText(error, text) {
	const copy = "Copy Text";
	if ((await comments.showErrorMessage(error, copy)) !== copy) return false;
	await vscode.env.clipboard.writeText(text);
	return true;
}
// Every page open, for the comment filter to reach them all
const pages = new Set();
// Where the comment filter was kept before Review Comments kept it
const FILTER_KEY = "commentFilter";
// Hide Comments: whether this window's pages show the file alone, kept for
// the window, which turns its button blue
const HIDE_KEY = "hideComments";
let windowState;
const commentsHidden = () => !!(windowState && windowState.get(HIDE_KEY, false));
const showHideButton = () => vscode.commands.executeCommand("setContext", "markdownDiff.commentsHidden", commentsHidden());
async function setCommentsHidden(hidden) {
	await windowState.update(HIDE_KEY, hidden);
	showHideButton();
	for (const page of pages) page.panel.webview.postMessage({ type: "hideComments", hidden });
}
// Each file's page, by its address, to scroll one already open to a comment
const filePages = new Map();
// Each page of a file's changes since the pull request's base, by the file's
// address, for a comment on a removed line
const diffPages = new Map();
// The line a page opens at, by its file's address, set before it opens:
// { line, side, at }, kept for REVEAL_MS
const revealAt = new Map();
const REVEAL_MS = 15 * 1000;
// The line a page shown from its text editor opens at, by its file's address:
// { line, side, at }, kept for REVEAL_MS
const openAt = new Map();
// Cmd+click on a page puts its text in the page's place, and Go Back puts the
// page back at the block you were reading: { original, modified, label, pr,
// viewColumn, line, isFile }, kept while that text is in front. Go Forward
// from the page then opens the text again: { modified, line }, kept while the
// page is in front. VS Code's own Go Back has no stop for a closed page
let backToPage;
let forwardToText;

// Whether the tab in front shows the text of a file's or diff's page, the page
// itself, or something else
function frontOf(modified) {
	const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
	const input = tab && tab.input;
	if (!input) return undefined;
	const key = modified.toString();
	if (input instanceof vscode.TabInputText && input.uri.toString() === key) return "text";
	if (input instanceof vscode.TabInputTextDiff && input.modified.toString() === key) return "text";
	if (input instanceof vscode.TabInputCustom && input.uri.toString() === key) return "page";
	if (input instanceof vscode.TabInputWebview && /markdownDiff\.page/.test(input.viewType || "")) return "page";
	return "other";
}

// Go Back and Go Forward take these keys only while there's a page or text
// to go to; once another editor is in front, they're forgotten
function navigationContext() {
	if (backToPage && frontOf(backToPage.modified) === "other") backToPage = undefined;
	if (forwardToText && frontOf(forwardToText.modified) === "other") forwardToText = undefined;
	vscode.commands.executeCommand("setContext", "markdownDiff.backToPage", !!backToPage && frontOf(backToPage.modified) === "text");
	vscode.commands.executeCommand("setContext", "markdownDiff.forwardToText", !!forwardToText && frontOf(forwardToText.modified) === "page");
}

// Go Back from the text a page's Cmd+click opened: the page again, at the
// block you were reading, in the text's place
async function goBackToPage() {
	const back = backToPage;
	if (!back || frontOf(back.modified) !== "text") return vscode.commands.executeCommand("workbench.action.navigateBack");
	backToPage = undefined;
	const key = back.modified.toString();
	const editor = vscode.window.activeTextEditor;
	const at = editor && editor.document.uri.toString() === key ? textLine(editor) : undefined;
	if (back.line) openAt.set(key, { line: back.line, side: "right", at: Date.now() });
	if (back.isFile) await vscode.commands.executeCommand("vscode.openWith", back.modified, "markdownDiff.file", back.viewColumn);
	else showRendered(back.original, back.modified, back.label, back.viewColumn, back.pr).catch(() => {});
	// The text's tab, looked up again as the page opening makes it stale
	const text = vscode.window.tabGroups.all
		.flatMap((g) => g.tabs)
		.find(
			(t) =>
				!t.isDirty &&
				((t.input instanceof vscode.TabInputText && t.input.uri.toString() === key) ||
					(t.input instanceof vscode.TabInputTextDiff && t.input.modified.toString() === key)),
		);
	if (text) await vscode.window.tabGroups.close([text]);
	forwardToText = { modified: back.modified, line: (at && at.line) || back.textLine };
	navigationContext();
}

// Go Forward from a page Go Back returned to: its text again, where it was
async function goForwardToText() {
	const forward = forwardToText;
	const key = forward && forward.modified.toString();
	const page = key && (filePages.get(key) || diffPages.get(key));
	if (!page || !page.textDiff || frontOf(forward.modified) !== "page") return vscode.commands.executeCommand("workbench.action.navigateForward");
	forwardToText = undefined;
	await page.textDiff(forward.line);
}

// The line a text editor is at: the cursor's while it's on screen, else the
// line in the middle of the screen, and the side of a diff it's a line of
function textLine(editor, original) {
	if (!editor) return undefined;
	const range = editor.visibleRanges && editor.visibleRanges[0];
	const cursor = editor.selection && editor.selection.active.line;
	const onScreen = cursor !== undefined && (!range || (cursor >= range.start.line && cursor <= range.end.line));
	const line = onScreen ? cursor : range && Math.floor((range.start.line + range.end.line) / 2);
	if (line === undefined) return undefined;
	const side = original && editor.document.uri.toString() === original.toString() ? "left" : "right";
	return { line: line + 1, side };
}

// Where you were reading the page last scrolled: its file's path, the new
// side's text, the first line of the block in the middle of the screen and
// how far down the page was
let readAt;
// When you last looked at each pull request's threads, shared with code
// files' comment boxes and the Pull Requests list; undefined without storage
let seenStore;
// A diff from git, as Timeline opens one, of the file you were reading
// opens at the same block, its line found in this version as Better Git
// finds a text file's line, or as far down as you were
function followReading(original, modified, text) {
	if (!readAt || readAt.path !== modified.path || ![original, modified].some((u) => u.scheme === "git")) return {};
	return {
		reveal: mapLine(readAt.text || "", text, readAt.line - 1) + 1,
		revealSide: "right",
		revealFraction: readAt.fraction,
	};
}

// Opens the rendered page for a diff, in the diff's own group. pr, when
// given, is the pull request's path and folder for the file. The page shows
// "Loading" from the moment this is called.
function showRendered(original, modified, label, viewColumn, pr) {
	const folder = folderOf(original, modified);
	const panel = vscode.window.createWebviewPanel(
		"markdownDiff.page",
		`${path.basename(modified.path)} (rendered diff)`,
		viewColumn || vscode.ViewColumn.Active,
		webviewOptions(folder),
	);
	return drawPage(panel, { original, modified, label, pr, folder });
}

// Draws the page in a panel and answers its messages. With original the same
// as modified, the page is the file rendered. Throws, closing the panel, when
// it can't be drawn.
async function drawPage(panel, { original, modified, label, pr, folder }) {
	const render = renderFor(modified);
	const asHtml = isHtml(modified);
	panel.webview.html = LOADING;
	// Closed, by you or another extension, possibly while still loading
	let closed = false;
	panel.onDidDispose(() => (closed = true));
	// An HTML file's frame: its folder served from this computer, the file as
	// the page holds it, for as long as the page is open
	let served;
	const serveFrame = async () => {
		if (served) return served;
		const dir = folder ? folder.fsPath : path.dirname(modified.fsPath);
		const workspace = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(dir));
		const root = workspace ? workspace.uri.fsPath : dir;
		const file = modified.scheme === "file" ? modified.fsPath : path.join(dir, path.basename(modified.path));
		served = frameServer.serve({ root, file, text: () => page.text || "" }).then(async (entry) => {
			panel.onDidDispose(entry.dispose);
			if (closed) entry.dispose();
			// The address as the window reaches it, which differs when VS Code
			// runs on another computer
			let external = entry.url;
			try {
				if (vscode.env.asExternalUri) external = (await vscode.env.asExternalUri(vscode.Uri.parse(entry.url))).toString(true);
			} catch {}
			return { url: external, origin: new URL(external).origin };
		});
		return served;
	};
	const css = (name) => panel.webview.asWebviewUri(vscode.Uri.file(path.join(media(), name)));
	// Relative images and links resolve against the file's folder
	const base = folder && panel.webview.asWebviewUri(folder).toString() + "/";
	let rows = [];
	// Each side's lines, for the lines a suggested change replaces
	let lines = { left: [], right: [] };
	// The lines of each side GitHub takes a new comment on, in a diff; none
	// held back on a file's page
	let commentable;
	// The suggested changes the file on disk can take, by comment and order:
	// { start, end, removed, added }, and the ones applied from this page
	const suggestions = new Map();
	const applied = new Set();
	// A pull request's file at an old commit, from an outdated comment
	const old = modified.scheme === "review" || modified.scheme === GIT_SCHEME ? pullRequestOf(modified, modified) : undefined;
	const outdated = old && old.outdated;
	const key = modified.toString();
	const isFile = original.toString() === key;
	// The page, known as soon as it opens, so a comment clicked while it
	// loads scrolls it once drawn
	const page = { panel, drawn: false, original, modified, html: asHtml, label, pullRequest: () => context && context.number };
	const pagesOfKind = isFile ? filePages : diffPages;
	pagesOfKind.set(key, page);
	panel.onDidDispose(() => pagesOfKind.get(key) === page && pagesOfKind.delete(key));
	// The line to open at, when one was asked for in the last moments: a
	// file's page takes the new side's, a diff's page the old side's
	const revealNow = () => {
		const want = revealAt.get(key);
		if (!want || Date.now() - want.at > REVEAL_MS || (want.side === "left") === isFile) return {};
		revealAt.delete(key);
		return { reveal: want.line, revealSide: want.side };
	};
	// The pull request's comments: as far as known without asking GitHub, for
	// the page's first drawing, and in full once GitHub has answered
	const knownReady = places.knownContext(original, modified, pr);
	const knownAdding = () => places.knownContext(original, modified, pr, true);
	// Asked of GitHub again on the next load once it has failed, as when the
	// rate limit was used up
	let prReady;
	let context;
	let contextFailed = false;
	const askContext = () => {
		contextFailed = false;
		prReady = places.pullRequestContext(original, modified, pr);
		prReady.then(
			(c) => (context = c),
			() => (contextFailed = true),
		);
		return prReady;
	};
	askContext();
	const contextNow = () => (contextFailed ? askContext() : prReady);
	// The pull request's review as last loaded: its id, your pending review
	// and its threads
	let reviewState;
	const run = (args) => contextNow().then((pr) => own.gh(args, pr.folder));
	// The threads message as the page last got it, to send it again only when
	// it changes, and whether its images came from disk, with addresses that
	// have run out since
	let shownThreads;
	let staleImages = false;
	// The last threads message, and what the page's html says when it was
	// drawn. VS Code drops a page that goes out of view and loads its html
	// again when it comes back, without any message sent since
	let lastMessage;
	let htmlSays;
	let htmlLayout;
	let htmlSkeleton = false;
	// The times its script has started, the people an @ suggests, and the
	// answers the page hasn't said it took
	let starts = 0;
	let people;
	const untaken = new Map();
	// Thread drawings in the order they started: one overtaken by a later one
	// while its comments render isn't sent
	let threadDraws = 0;
	let forced = false;
	// Grey bars on the page, to take away when no threads come
	let skeletonShown = false;
	const noThreads = () => {
		if (closed || !skeletonShown) return;
		skeletonShown = false;
		panel.webview.postMessage({ type: "noThreads" });
	};
	// The file at the pull request's head, when the page shows the file in
	// the worktree: GitHub keeps a comment on the head's lines, and a local
	// edit or a push not yet pulled moves them. { head, read, text }, text
	// undefined until read or when git can't read it
	let atHead;
	const readHead = (pr, head) => {
		if (modified.scheme !== "file" || pr.outdated || !head) return undefined;
		if (!atHead || atHead.head !== head) {
			const entry = { head };
			entry.read = textAt(exec, pr.folder, pr.path, head).then(
				(text) => (entry.text = unify(text)),
				() => undefined,
			);
			atHead = entry;
		}
		return atHead;
	};
	const mover = (text, toShown) => lineMover(text, page.text || "", toShown);
	// The threads drawn now with the head as far as read, and again once it
	// is, so the page's first drawing doesn't wait for git
	const toShownLines = (pr, head) => {
		const entry = readHead(pr, head);
		if (!entry) return undefined;
		if (entry.text === undefined && !entry.redraw)
			entry.redraw = entry.read.then((text) => {
				if (text !== undefined && !closed && reviewState && atHead === entry) return drawThreads(pr, reviewState);
			});
		return mover(entry.text, true);
	};
	const toHeadLines = async (pr, head) => {
		const entry = readHead(pr, head);
		return entry && mover(await entry.read, false);
	};
	// The page's threads message for a review: each thread placed under its
	// block, its comments rendered, and the suggested changes it offers
	// The threads last drawn, which a load drawn in view counts as looked at
	let drawnIds = [];
	const threadsMessage = async (pr, reviewState) => {
		// A file's page has only the new side
		let threads = threadsOf(reviewState.threads, pr.path, pr.outdated).filter((t) => !pr.file || t.side === "right");
		const toShown = toShownLines(pr, reviewState.head);
		if (toShown) threads = onShownLines(threads, toShown);
		const pending = reviewState.threads.reduce(
			(n, t) => n + t.comments.nodes.filter((c) => c.state === "PENDING").length,
			0,
		);
		const placed = [];
		suggestions.clear();
		// A thread with a comment from someone else since you last looked is
		// marked New, by the rule code files' boxes use
		const seen = seenStore ? seenStore.read() : {};
		const entry = seenKey(`${pr.owner}/${pr.repo}`, pr.number);
		const login = (reviewState.viewer && reviewState.viewer.login) || "";
		const fresh = (t) => newCount(t.comments, threadSince(seen, entry, t.id), login) > 0;
		drawnIds = threads.map((t) => t.id);
		for (const [row, list] of placeThreads(threads, rows))
			for (const thread of list) {
				// An outdated thread's lines are known only on the page of the
				// commit it was left on
				const replaced = !thread.outdated || pr.outdated ? lines[thread.side].slice(thread.start - 1, thread.end) : [];
				// Only a current thread's lines are the file's lines on disk now; a
				// comment on the whole file has no lines to change
				const onDisk = modified.scheme === "file" && thread.side === "right" && !thread.outdated && !pr.outdated && !thread.file;
				const bodies = await Promise.all(
					thread.comments.map(async (c) => {
						let n = 0;
						const parts = await Promise.all(
							suggestionParts(c.body).map((p) => {
								if (!p.suggestion) return render(lineBreaks(p.text));
								const key = `${c.id}#${n++}`;
								if (!onDisk) return suggestionHtml(replaced, thread.start, p.suggestion);
								suggestions.set(key, { start: thread.start, end: thread.end, removed: replaced, added: p.suggestion });
								// Applied: from this page, or the lines already read as suggested
								const done =
									applied.has(key) ||
									(p.suggestion.length > 0 && p.suggestion.join("\n") === replaced.join("\n"));
								return suggestionHtml(replaced, thread.start, p.suggestion, { key, applied: done });
							}),
						);
						return signedImages(parts.join(""), c.bodyHtml);
					}),
				);
				placed.push({
					row,
					side: thread.side,
					line: thread.start === thread.end ? thread.end : undefined,
					html: threadHtml({ ...thread, fresh: fresh(thread) }, bodies, Date.now(), reviewState.viewer || {}, codicons(panel.webview)),
				});
			}
		return {
			type: "threads",
			enabled: true,
			canAdd: pr.canAdd,
			commentable,
			threads: placed,
			pending,
			yours: reviewState.yours,
			filter: commentFilter(),
			hidden: commentsHidden(),
		};
	};
	// What a threads message says, apart from the signed image addresses,
	// which change on every load, and how long ago each comment was, which the
	// page keeps up to date itself
	const threadsSay = (message) =>
		JSON.stringify(message)
			.replace(/(private-user-images\.githubusercontent\.com\/[^"?\\]*)\?[^"\\]*/g, "$1")
			.replace(/(class=\\"when\\"[^>]*>)[^<]*/g, "$1");
	// Only the newest drawing is shown: one started while another renders
	// takes over, so the page's blocks and its lines are of the same text
	let drawings = 0;
	const draw = async () => {
		const drawing = ++drawings;
		const [before, after] = await Promise.all(
			[original, modified].map((uri) => vscode.workspace.openTextDocument(uri)),
		);
		const text = after.getText();
		const nextLines = { left: before.getText().split(/\r?\n/), right: text.split(/\r?\n/) };
		// An HTML file isn't cut into blocks: its rows are the lines its
		// elements start on, the places its threads go beside the frame
		const nextRows = asHtml
			? htmlRows(text)
			: await renderRows(diffMarkdown(before.getText(), text, { ignoreWhitespace: hidingWhitespace() }), render);
		if (drawing !== drawings) return;
		lines = nextLines;
		commentable = isFile ? undefined : commentableLines(lines.left, lines.right);
		page.text = text;
		rows = nextRows;
		const frame = asHtml ? await serveFrame() : undefined;
		const preview = vscode.workspace.getConfiguration("markdown.preview", modified);
		const editor = vscode.workspace.getConfiguration("editor", modified);
		const font = {
			family: preview.get("fontFamily"),
			size: preview.get("fontSize"),
			lineHeight: preview.get("lineHeight"),
			// The line numbers', as a text editor's
			editorFamily: editor.get("fontFamily"),
			editorSize: editor.get("fontSize"),
		};
		let colours = {};
		try {
			colours = markdownColours(vscode);
		} catch {}
		const asked = revealNow();
		const from = openAt.get(key);
		openAt.delete(key);
		const kept = from && Date.now() - from.at <= REVEAL_MS ? { reveal: from.line, revealSide: from.side } : {};
		const at = { ...followReading(original, modified, page.text), ...kept, ...asked };
		// The comments already known, drawn with the page
		const known = context || (await knownReady);
		const saved = known && own.savedReview(known);
		// From the review the page last showed, and again when a newer one comes
		// while its comments render
		let threads;
		for (let from; saved && from !== (reviewState || saved); ) {
			from = reviewState || saved;
			threads = await threadsMessage(known, from);
			if (drawing !== drawings) return;
		}
		if (drawing !== drawings) return;
		if (saved) {
			reviewState = reviewState || saved;
			staleImages = own.onlySaved(known);
		}
		threadDraws++;
		forced = false;
		lastMessage = threads;
		htmlSays = shownThreads = threads && threadsSay(threads);
		if (threads) (page.canComment = threads.enabled && threads.canAdd !== false), showChange();
		panel.webview.html = pageHtml({
			...at,
			threads,
			// Grey bars where the comment opened will show, until GitHub answers
			skeleton: (htmlSkeleton = skeletonShown = !threads && !!asked.reveal),
			file: isFile,
			source: lines,
			css,
			cspSource: panel.webview.cspSource,
			glyphs: codicons(panel.webview),
			mermaid: mermaidScript(panel.webview),
			title: label,
			rows,
			layout: (htmlLayout = layoutNow()),
			base,
			font,
			colours,
			outdated: outdated && outdated.slice(0, 7),
			frame,
			columnWidth: frame ? state.get(COLUMN_WIDTH_KEY) : undefined,
		});
		page.drawn = true;
		if (page.blame) page.showBlame();
	};
	// Annotate: each block's date and author from Better Git's blame, the
	// newest commit among its lines. Only a file on disk has one
	page.showBlame = async (again) => {
		const blame =
			page.blame && modified.scheme === "file"
				? await vscode.commands.executeCommand("betterGit.blameLines", modified, page.text).catch(() => undefined)
				: undefined;
		if (!closed) panel.webview.postMessage({ type: "blame", blame: page.blame ? blame || null : undefined, again });
	};
	// A page that can't be drawn closes, leaving the tab it would replace
	try {
		await draw();
	} catch (err) {
		if (pagesOfKind.get(key) === page) pagesOfKind.delete(key);
		if (closed) return undefined;
		panel.dispose();
		throw err;
	}

	// The threads loaded from GitHub, then on the page if they changed. fresh:
	// after a change made on GitHub, so a load already going isn't enough. The
	// grey bars go when there's nothing to show or GitHub can't say.
	let loadingHere = 0;
	// A review another load brought while one was going here, drawn if that
	// one fails
	let missed;
	// Loads in the order they started, and the last one whose threads were
	// drawn: a load started before what's on the page was drawn, such as
	// before the comment just posted showed, is left undrawn, as it misses it
	let loadsStarted = 0;
	let drawnFrom = 0;
	const markSeen = (pr) => {
		if (!seenStore || !drawnIds.length || !panel.visible) return;
		const entry = seenKey(`${pr.owner}/${pr.repo}`, pr.number);
		const now = new Date().toISOString();
		const ids = drawnIds;
		seenStore.update((d) => {
			const kept = (d[entry] = d[entry] || { first: now, threads: {} });
			kept.threads = kept.threads || {};
			for (const id of ids) kept.threads[id] = now;
		});
	};
	// opening: the page has just opened, and a review loaded moments ago does
	const showThreads = async (fresh, opening) => {
		let pr;
		try {
			pr = await contextNow();
			if (!pr) return noThreads();
			const order = ++loadsStarted;
			loadingHere++;
			let loaded;
			try {
				const recent = opening && own.loadedRecently(pr) && own.reviewNow(pr);
				loaded = recent || (await own.loadReview(pr, run, fresh));
			} finally {
				loadingHere--;
			}
			missed = undefined;
			if (order <= drawnFrom) return;
			drawnFrom = order;
			await drawThreads(pr, loaded, fresh);
			// Drawn in view from GitHub: "New" shows on them this once, as in a
			// code file
			markSeen(pr);
		} catch (err) {
			noThreads();
			const other = missed;
			missed = undefined;
			if (other && pr && !closed) await drawThreads(pr, other).catch(() => {});
			// GitHub not answering: a file the pull request adds, as git tells,
			// takes new comments beside the threads it said last
			const known = await knownAdding().catch(() => undefined);
			const saved = known && known.canAdd && own.savedReview(known);
			if (saved && !closed) await drawThreads(known, reviewState || saved).catch(() => {});
			throw err;
		}
	};
	// The threads loading again after the last action, and a thread's id on
	// GitHub: a comment just posted at once shows as a thread whose id is
	// known only once that load is done, or one after it
	let afterAction;
	const threadId = async (id) => {
		const now = review.threadIdIn(reviewState, id);
		if (now) return now;
		await Promise.resolve(afterAction).catch(() => {});
		const loaded = review.threadIdIn(reviewState, id) || (await showThreads(true), review.threadIdIn(reviewState, id));
		if (!loaded) throw new Error("GitHub doesn't list this comment yet; try again in a moment");
		return loaded;
	};
	// force: sent even when unchanged, as the page puts back the buttons of
	// what was just done only when threads come
	const drawThreads = async (pr, loaded, force) => {
		reviewState = loaded;
		own.forgetMoved(pr.folder, pr.number, loaded.head);
		const turn = ++threadDraws;
		forced = forced || !!force;
		const message = await threadsMessage(pr, loaded);
		if (closed || turn !== threadDraws) return;
		const says = threadsSay(message);
		if (says === shownThreads && !staleImages && !forced) return;
		staleImages = false;
		forced = false;
		lastMessage = message;
		skeletonShown = false;
		shownThreads = says;
		page.canComment = message.enabled && message.canAdd !== false;
		showChange();
		panel.webview.postMessage(message);
		sendUntaken("refused");
	};
	// A load from the Review Comments list or another page of this pull
	// request shows here too
	const watchReview = (key, loaded) => {
		if (!context || key !== own.reviewKey(context)) return;
		if (loadingHere) return void (missed = loaded);
		drawThreads(context, loaded).catch(() => {});
	};
	// The page's script has started: the threads last shown, when its html
	// has older ones
	// Then the rest of what was sent since the html was drawn, and the answers
	// the page went out of view, or was drawn again, before it took
	const sendUntaken = (type) => {
		for (const message of untaken.values()) {
			if (type && message.type !== type) continue;
			const { sent, block } = message;
			// The block a refused comment was on, where it is now
			panel.webview.postMessage(block ? { type: message.type, id: message.id, error: message.error, sent: { ...sent, row: rowOf(block, sent) } } : message);
		}
	};
	const blockAt = (row, side) => {
		const block = rows[row] && rows[row][side === "left" ? "before" : "after"];
		return block && lines[side === "left" ? "left" : "right"].slice(block.start - 1, block.end).join("\n");
	};
	const rowOf = (block, { row, side }) =>
		rows
			.map((_, i) => i)
			.filter((i) => blockAt(i, side) === block)
			.sort((a, b) => Math.abs(a - row) - Math.abs(b - row))[0];
	// Refused text the page closes without taking
	panel.onDidDispose(() => {
		for (const { type, error, sent } of untaken.values()) if (type === "refused") offerText(error, sent.body);
	});
	const pageStarted = () => {
		if (closed) return;
		starts++;
		if (lastMessage) {
			const message = { ...lastMessage, filter: commentFilter(), hidden: commentsHidden() };
			if (threadsSay(message) !== htmlSays) panel.webview.postMessage({ ...message, again: true });
		}
		if (htmlSkeleton && !skeletonShown && !lastMessage) panel.webview.postMessage({ type: "noThreads" });
		if (htmlLayout !== layoutNow()) panel.webview.postMessage({ type: "setLayout", value: layoutNow() });
		if (people) panel.webview.postMessage({ type: "people", people });
		if (page.blame) page.showBlame(true);
		sendUntaken();
		// Comment on File asked before the page could hear it: its box opened now
		if (page.fileCommentWanted) {
			page.fileCommentWanted = false;
			panel.webview.postMessage({ type: "commentOnFile" });
		}
	};
	// Comment on File's box opened on the page, once it is listening
	page.commentOnFile = () => {
		if (starts) return panel.webview.postMessage({ type: "commentOnFile" });
		page.fileCommentWanted = true;
	};
	own.watchers.add(watchReview);
	panel.onDidDispose(() => own.watchers.delete(watchReview));
	showThreads(false, true).catch(
		(err) =>
			closed ||
			comments.showErrorMessage(
				limitedUntil() ? `Couldn't load the pull request's comments: ${err.message}. Refresh the page or come back to the window after that.` : `Couldn't load the pull request's comments: ${err.message}`,
			),
	);
	// Who an @ in a comment can suggest; none when GitHub can't say
	prReady
		.then((pr) => pr && review.people(run, pr))
		.then((found) => found && !closed && panel.webview.postMessage({ type: "people", people: (people = found) }))
		.catch(() => {});

	// The text diff in place of the page, or the text editor for a file with
	// no base, at a line of the new side if given
	const textDiff = async (line) => {
		backToPage = { original, modified, label, pr, viewColumn: panel.viewColumn, line: page.line, textLine: line, isFile: original.toString() === modified.toString() };
		forwardToText = undefined;
		const at = line && new vscode.Position(line - 1, 0);
		const options = at ? { selection: new vscode.Range(at, at) } : {};
		if (original.toString() === modified.toString()) {
			// HTML Preview would show an HTML file's page in place of its text
			if (asHtml && vscode.extensions.getExtension("justinkek.html-preview"))
				await vscode.commands.executeCommand("htmlPreview.openSource", modified, options);
			else await vscode.commands.executeCommand("vscode.openWith", modified, "default", options);
			return panel.dispose();
		}
		asText.add(modified.toString());
		panel.dispose();
		vscode.commands.executeCommand("vscode.diff", original, modified, label, options);
	};
	page.textDiff = textDiff;
	const lineOfRow = (row) => {
		for (let i = row; i >= 0; i--) if (rows[i] && rows[i].after) return i === row ? rows[i].after.start : rows[i].after.end + 1;
		return 1;
	};
	page.goToSourceLine = async (arg) => {
		const given = arg && Number(arg.markdownDiffSourceLine);
		const row = arg && arg.markdownDiffSourceRow;
		const line = given > 0 ? given : Number.isInteger(row) && row >= 0 ? lineOfRow(row) : page.line || 1;
		const local = old && old.root && path.join(old.root, old.path);
		const target = modified.scheme === "file" ? modified : local && fs.existsSync(local) ? vscode.Uri.file(local) : modified;
		const at = new vscode.Position(line - 1, 0);
		const options = { selection: new vscode.Range(at, at), preview: false, viewColumn: panel.viewColumn };
		if (asHtml && vscode.extensions.getExtension("justinkek.html-preview")) return vscode.commands.executeCommand("htmlPreview.openSource", target, options);
		return vscode.commands.executeCommand("vscode.openWith", target, "default", options);
	};
	activePage = page;
	showChange();
	pages.add(page);
	// Comments made elsewhere, such as in the editor's own comment boxes or on
	// github.com, show when you come back: the page back into view, or the
	// window back in front with the page showing. GitHub is asked only then
	// One load at a time: a load asked for while one runs is the same load.
	// Coming back to the window loads again only FOCUS_RELOAD_MS after the
	// last time it did, so switching windows back and forth asks once
	let reloading;
	let focusLoaded = 0;
	const reload = () =>
		reloading || (reloading = showThreads().catch(() => {}).finally(() => (reloading = undefined)));
	// Only coming into view loads again: the page going in or out of front
	// with it in view changes nothing GitHub knows
	let wasVisible = panel.visible;
	panel.onDidChangeViewState((e) => {
		if (e.webviewPanel.active) activePage = page;
		else vscode.commands.executeCommand("setContext", "markdownDiff.typing", false);
		showChange();
		const cameIntoView = e.webviewPanel.visible && !wasVisible;
		wasVisible = e.webviewPanel.visible;
		if (cameIntoView) reload();
	});
	const focusing = vscode.window.onDidChangeWindowState((w) => {
		if (!w.focused || !panel.visible || quiet() || Date.now() - focusLoaded < FOCUS_RELOAD_MS) return;
		focusLoaded = Date.now();
		reload();
	});
	// Live: drawn again a moment after either side changes, saved or not,
	// keeping the scroll position, with the comments placed again
	let waiting;
	const redraw = (doc) => {
		const uri = doc.uri.toString();
		if (uri !== modified.toString() && uri !== original.toString()) return;
		clearTimeout(waiting);
		waiting = setTimeout(() => {
			// The threads already known are drawn with the page; GitHub is asked
			// only when none are
			draw()
				.then(() => shownThreads === undefined && showThreads())
				.catch(() => {});
		}, REDRAW_MS);
	};
	const watching = [vscode.workspace.onDidChangeTextDocument((e) => redraw(e.document))];
	// Drawn again at once, as Hide Whitespace changes what the rows are
	page.redraw = () =>
		draw()
			.then(() => shownThreads === undefined && showThreads())
			.catch(() => {});
	panel.onDidDispose(() => {
		clearTimeout(waiting);
		focusing.dispose();
		if (activePage === page) activePage = undefined;
		showChange();
		pages.delete(page);
		watching.forEach((w) => w.dispose());
	});

	panel.webview.onDidReceiveMessage(async (msg) => {
		if (msg.type === "started") return pageStarted();
		if (msg.type === "taken") return void untaken.delete(msg.id);
		// What GitHub refused, with nowhere on the page to write it
		if (msg.type === "unplaced") {
			const lost = untaken.get(msg.id);
			if (!lost) return;
			if (await offerText(`${lost.error}. What it was on is gone from this page.`, lost.sent.body)) untaken.delete(msg.id);
			return;
		}
		const startedIn = starts;
		const block = msg.type === "comment" && !msg.file ? blockAt(msg.row, msg.side) : undefined;
		if (msg.type === "selection") return void (page.selection = msg.text);
		if (msg.type === "layout") return state.update(LAYOUT_KEY, msg.value).then(showLayoutButton);
		if (msg.type === "columnWidth") return void state.update(COLUMN_WIDTH_KEY, Number(msg.width) > 0 ? Math.round(Number(msg.width)) : undefined);
		if (msg.type === "change") return (page.change = msg), showChange();
		if (msg.type === "position") return void ((page.line = msg.line), (readAt = { path: modified.path, text: page.text, line: msg.line, fraction: msg.fraction }));
		// A comment box on the page has focus, so the keys that act on the
		// pull request leave it alone
		if (msg.type === "typing") return vscode.commands.executeCommand("setContext", "markdownDiff.typing", !!msg.on);
		// The outdated bar's button: the file as it is now, rendered, in this
		// page's place
		if (msg.type === "openLatest" && old && old.root) {
			const latest = vscode.Uri.file(path.join(old.root, old.path));
			await vscode.commands.executeCommand("vscode.openWith", latest, "markdownDiff.file", panel.viewColumn);
			return panel.dispose();
		}
		// A link: a web address opens in the browser, a relative one opens that
		// file from the diff's folder
		if (msg.type === "link") {
			// The page's own address for a file on disk is that file
			const local = msg.href.match(/^https:\/\/file\+\.vscode-resource\.vscode-cdn\.net(\/[^?#]*)/);
			if (local) return vscode.commands.executeCommand("vscode.open", vscode.Uri.file(decodeURIComponent(local[1])));
			// Only web and mail links leave VS Code: a command: or vscode: link
			// would run something
			if (/^(https?|mailto):/i.test(msg.href)) return vscode.env.openExternal(vscode.Uri.parse(msg.href));
			if (/^[a-z][a-z0-9+.-]*:/i.test(msg.href)) return;
			if (!folder) return;
			const target = path.resolve(folder.fsPath, decodeURIComponent(msg.href.split("#")[0]));
			return vscode.commands.executeCommand("vscode.open", vscode.Uri.file(target));
		}
		// A block's line on the new side: its own, or for a removed block the
		// line after the block before it
		if (msg.type === "open") return textDiff(lineOfRow(msg.row));
		// A comment's GitHub link, for pasting elsewhere
		if (msg.type === "copyLink") {
			if (!/^https:\/\//.test(msg.url || "")) return;
			await vscode.env.clipboard.writeText(msg.url);
			return vscode.window.setStatusBarMessage("Link copied", STATUS_MS);
		}
		if (msg.type === "copyMarkdown" && typeof msg.text === "string") {
			await vscode.env.clipboard.writeText(msg.text);
			return vscode.window.setStatusBarMessage("Markdown copied", STATUS_MS);
		}
		// Preview: a comment box's text as its comment will show, a suggested
		// change as the commented lines and the lines in their place
		if (msg.type === "preview") {
			const start = Number(msg.start);
			const end = Number(msg.end) || start;
			const replaced = start > 0 ? lines.right.slice(start - 1, end) : [];
			const parts = await Promise.all(
				suggestionParts(msg.body || "").map((p) =>
					p.suggestion ? suggestionHtml(replaced, start > 0 ? start : 1, p.suggestion) : render(lineBreaks(p.text)),
				),
			).catch((err) => [`<p class="send-error">Couldn't preview: ${escapeHtml(err.message)}</p>`]);
			return closed || panel.webview.postMessage({ type: "preview", id: msg.id, html: withUploadedImages(parts.join("")) });
		}
		let pr;
		try {
			pr = await contextNow();
		} catch (err) {
			return closed || panel.webview.postMessage({ type: "done", request: msg.request, error: err.message });
		}
		if (!pr) return;
		const run = own.runIn(pr.folder);
		// Every action answers the page with the request it names, so its button
		// can show it's done: GitHub's refusal goes back to the page, which shows
		// it under the button, and success shows a moment in the status bar.
		// restore: the page puts the button back, as nothing is drawn again
		const done = (error, note, restore) => {
			if (closed) return;
			panel.webview.postMessage({ type: "done", request: msg.request, error, restore });
			if (!error && note) vscode.window.setStatusBarMessage(note, STATUS_MS);
		};
		// Each action goes to GitHub, then the threads are loaded again; after a
		// refusal they aren't, so what you wrote stays as it was. A comment,
		// reply, edit or review the same as one just sent is dropped, and its
		// button waits for the threads the first one draws. An action that
		// gives back the review as GitHub's answer leaves it has that drawn at
		// once, and the threads loaded again take its place behind it
		const act = async (what, note, action) => {
			const key = JSON.stringify([modified.path, msg.type, msg.row, msg.side, msg.line, msg.review, msg.resolve, msg.thread, msg.comment, msg.event, msg.body]);
			let failed;
			let answered;
			const send = () => action().then((after) => ((answered = after), true), (err) => ((failed = err), false));
			const { dropped } = SENT_ONCE.has(msg.type) ? await pageSends(key, send) : (await send(), {});
			if (dropped) return done(undefined);
			if (failed) {
				const error = `GitHub didn't take the ${what}: ${failed.message}`;
				if (msg.body === undefined || !msg.request) return done(error);
				if (closed) return void offerText(error, msg.body);
				if (!panel.visible) comments.showErrorMessage(error);
				// What you wrote, for the page to open in its box again when it's
				// not the page it was sent from any more
				untaken.set(msg.request, { type: "refused", id: msg.request, sent: msg, block, error });
				done(error);
				if (startedIn !== starts) sendUntaken();
				return;
			}
			done(undefined, typeof note === "function" ? note() : note);
			if (answered && answered.threads) {
				drawnFrom = loadsStarted;
				await drawThreads(pr, answered, true).catch(() => {});
			}
			afterAction = showThreads(true);
			return afterAction.catch(
				(err) =>
					closed ||
					panel.webview.postMessage({
						type: "reloadFailed",
						error: `Done on GitHub, but the comments couldn't load again: ${err.message}. Refresh to see them.`,
					}),
			);
		};
		if (msg.type === "refresh")
			return showThreads(true).then(
				() => done(undefined, "Comments loaded again", true),
				(err) => done(`Couldn't load the comments: ${err.message}`),
			);
		// A file pasted or dropped into a comment, uploaded with your VS Code
		// GitHub sign-in; the page gets its Markdown link, or why it failed
		if (msg.type === "upload") {
			let markdown = "";
			let error;
			try {
				markdown = await own.upload(pr, { name: msg.name, type: msg.mime, bytes: Buffer.from(msg.data, "base64") });
			} catch (err) {
				error = `Couldn't upload ${msg.name}: ${err.message}`;
			}
			if (!error) vscode.window.setStatusBarMessage(`${msg.name} uploaded`, STATUS_MS);
			if (closed) return;
			const message = { type: "uploaded", id: msg.id, name: msg.name, markdown, error };
			untaken.set(msg.id, message);
			return panel.webview.postMessage(message);
		}
		// A comment on the whole file, not on any of its lines
		if (msg.type === "comment" && msg.file) {
			if (msg.review)
				return act("comment", "Comment added to your review", async () =>
					review.withThread(reviewState, await own.sends.addFileToReview(run, reviewState, { path: pr.path, body: msg.body })),
				);
			return act("comment", "Comment posted", async () => {
				const posted = await own.postComment(pr, { file: true, body: msg.body, head: reviewState && reviewState.head });
				return review.withThread(reviewState, review.postedThread(posted));
			});
		}
		if (msg.type === "comment") {
			const block = rows[msg.row] && rows[msg.row][msg.side === "left" ? "before" : "after"];
			if (!block) return done("The block this comment was on has changed; open the comment again");
			// One line of the block when the + was on it, such as a table row
			let shownRange =
				msg.line >= block.start && msg.line <= block.end ? { start: msg.line, end: msg.line } : block;
			// GitHub takes a comment only on the diff's lines: a block reaching
			// past them is commented on the lines it has in the diff
			if (commentable) {
				const taking = commentable[msg.side === "left" ? "left" : "right"].filter(([s, e]) => s <= shownRange.end && e >= shownRange.start).pop();
				if (!taking) return done("GitHub takes comments only on the lines this pull request changes and the 3 lines around them");
				shownRange = { start: Math.max(shownRange.start, taking[0]), end: Math.min(shownRange.end, taking[1]) };
			}
			const side = msg.side === "left" ? "LEFT" : "RIGHT";
			// On the head's lines, as GitHub numbers them
			const toHead = side === "RIGHT" && (await toHeadLines(pr, reviewState && reviewState.head));
			const range = toHead ? { start: toHead(shownRange.start), end: toHead(shownRange.end) } : shownRange;
			// Into your pending review, or posted at once
			if (msg.review)
				return act("comment", "Comment added to your review", async () => {
					const thread = await own.sends.addToReview(run, reviewState, {
						path: pr.path,
						start: range.start,
						end: range.end,
						side,
						body: msg.body,
					});
					return review.withThread(reviewState, thread);
				});
			return act("comment", "Comment posted", async () => {
				const head = reviewState && reviewState.head;
				const posted = await own.postComment(pr, { start: range.start, end: range.end, side, body: msg.body, head });
				return review.withThread(reviewState, review.postedThread(posted));
			});
		}
		// A suggested change written into the file on disk, saved, and undone
		// with Cmd+Z like any edit; nothing goes to GitHub
		if (msg.type === "applySuggestion") {
			const suggestion = suggestions.get(msg.key);
			if (!suggestion) return done("This suggestion has changed since; open the comment again");
			try {
				await comments.applySuggestion(modified, suggestion);
			} catch (err) {
				return done(err.message);
			}
			applied.add(msg.key);
			done(undefined, "Suggestion applied");
			// Drawn again from the review already loaded, now showing it applied
			return drawThreads(pr, reviewState);
		}
		// Into your pending review when you have one; Start Review starts one
		// for it first, and Reply and Resolve resolves the thread after
		if (msg.type === "reply") {
			let resolved = msg.resolve;
			const note = () => (msg.review ? "Review started" : resolved ? "Replied and resolved" : "Reply posted");
			return act("reply", note, async () => {
				const { thread, comment, unresolved } = await own.sends.reply(run, reviewState, { pr, thread: msg.thread, find: threadId, body: msg.body, start: msg.review, resolve: msg.resolve ? true : undefined });
				if (unresolved) {
					resolved = false;
					comments.showErrorMessage(unresolved);
				}
				const replied = review.withReply(reviewState, thread, comment);
				if (!resolved) return replied;
				return replied && { ...replied, threads: replied.threads.map((t) => (t.id === thread ? { ...t, isResolved: true } : t)) };
			});
		}
		if (msg.type === "resolve")
			return act("change", msg.resolved ? "Conversation resolved" : "Conversation unresolved", async () => {
				await own.sends.resolve(run, reviewState, { pr, thread: msg.thread, find: threadId, resolved: msg.resolved });
			});
		if (msg.type === "react")
			return act("reaction", msg.add ? "Reaction added" : "Reaction removed", () =>
				own.sends.react(run, msg.comment, msg.content, msg.add),
			);
		// The pull request's overview page from the Pull Requests extension;
		// on GitHub when that extension isn't there
		if (msg.type === "openReview")
			return vscode.commands
				.executeCommand("pullRequests.openOverview", { number: pr.number })
				.then(undefined, () =>
					vscode.env.openExternal(vscode.Uri.parse(pullUrl(pr, pr.number))),
				)
				.then(
					() => done(undefined, undefined, true),
					(err) => done(`Couldn't open the review: ${err.message}`),
				);
		if (msg.type === "edit")
			return act("edit", "Comment saved", async () => review.withEdit(reviewState, await own.sends.edit(run, msg.comment, msg.body)));
		if (msg.type === "delete")
			return act("deletion", "Comment deleted", async () => {
				await own.sends.remove(run, msg.comment);
				return review.withoutComment(reviewState, msg.comment);
			});
		if (msg.type === "minimize") {
			const reason = await vscode.window.showQuickPick(review.HIDE_REASONS, { title: "Hide this comment", placeHolder: "Why is it hidden?" });
			if (!reason) return done(undefined, undefined, true);
			return act("hiding", "Comment hidden", () => own.sends.minimize(run, msg.comment, reason.reason));
		}
		if (msg.type === "unminimize") return act("unhiding", "Comment shown again", () => own.sends.unminimize(run, msg.comment));
		// Finish Review in a thread's title: the overview's review
		// box, else the choices asked here and the review
		// submitted or discarded from here
		if (msg.type === "finishReview") {
			if (await openFinishBox(vscode, { folder: pr.folder, number: pr.number })) return done(undefined, undefined, true);
			const chosen = await askFinish(vscode, { yours: reviewState && reviewState.yours, pending: pendingCount(reviewState) });
			if (!chosen) return done(undefined, undefined, true);
			if (chosen.discard) return act("discard", "Review discarded", () => own.sends.discard(run, reviewState));
			return act("review", "Review submitted", () => own.sends.submit(run, reviewState, chosen.event, chosen.body));
		}
		// Your pending review and its comments deleted on GitHub, after asking
		if (msg.type === "discard") {
			const count = ((reviewState && reviewState.threads) || []).flatMap((t) => t.comments.nodes).filter((c) => c.state === "PENDING").length;
			if (!(await confirmDiscardReview(vscode, count))) return done(undefined, undefined, true);
			return act("discard", "Review discarded", () => own.sends.discard(run, reviewState));
		}
	});
	return page;
}

// A comment opened from the Review Comments list on its file's rendered page,
// scrolled to it: a page already drawn is told to scroll, a new or loading one
// opens at it. base: for a comment on a removed line, the file at the pull
// request's base, whose changes since open at that line of the old side
async function openComment(comment, uri, base) {
	const removed = !!base;
	const key = uri.toString();
	const side = removed ? "left" : "right";
	const open = (removed ? diffPages : filePages).get(key);
	if (open && open.drawn) {
		open.panel.reveal();
		return open.panel.webview.postMessage({ type: "reveal", line: comment.line, side });
	}
	revealAt.set(key, { line: comment.line, side, at: Date.now() });
	if (open) return open.panel.reveal();
	if (removed) return showRendered(base, uri, `${path.basename(comment.path)} (since the base)`);
	await vscode.commands.executeCommand("vscode.openWith", uri, "markdownDiff.file");
}

// Opens a file the way the File Explorer does, in the editor
// workbench.editorAssociations gives it, at a line counted from 1: a file
// rendered in its page scrolls to the line, and one in a text editor has its
// cursor there. Better Search opens its matches with it
async function openFileAt(uri, line, viewColumn) {
	const key = uri.toString();
	const open = isRendered(uri) && filePages.get(key);
	if (open && open.drawn && line) {
		open.panel.reveal();
		return open.panel.webview.postMessage({ type: "reveal", line, side: "right" });
	}
	if (isRendered(uri) && line) revealAt.set(key, { line, side: "right", at: Date.now() });
	if (open) return open.panel.reveal();
	const at = line && new vscode.Position(line - 1, 0);
	await vscode.commands.executeCommand("vscode.open", uri, { ...(at ? { selection: new vscode.Range(at, at) } : {}), preview: false, viewColumn });
	const editor = vscode.window.activeTextEditor;
	if (editor && editor.document.uri.toString() === key) revealAt.delete(key);
}

// A Markdown file's rendered page, as its own tab draws it, for Better
// Search's preview to show in a frame: read-only, with the preview's
// stylesheets written in so it needs nothing served. The frame posts
// { type: "reveal", line, side: "right", match } to scroll to a match and
// mark it
async function previewPage(uri) {
	const text = (await vscode.workspace.openTextDocument(uri)).getText();
	return previewHtml(uri, text, text, true);
}

async function previewDiffPage(original, modified) {
	const [before, after] = await Promise.all([original, modified].map((u) => vscode.workspace.openTextDocument(u).then((d) => d.getText())));
	return previewHtml(modified, before, after, false);
}

async function openDiffAt(original, modified, line, label) {
	const key = modified.toString();
	const open = diffPages.get(key);
	const same = open && open.original.toString() === original.toString();
	if (same && open.drawn) {
		open.panel.reveal();
		return open.panel.webview.postMessage({ type: "reveal", line, side: "left" });
	}
	revealAt.set(key, { line, side: "left", at: Date.now() });
	if (same) return open.panel.reveal();
	return showRendered(original, modified, label || `${path.basename(modified.path)} (removed lines)`);
}

async function previewHtml(uri, before, text, file) {
	const rows = await renderRows(diffMarkdown(before, text), renderFor(uri));
	const lines = text.split(/\r?\n/);
	const preview = vscode.workspace.getConfiguration("markdown.preview", uri);
	const editor = vscode.workspace.getConfiguration("editor", uri);
	let colours = {};
	try {
		colours = markdownColours(vscode);
	} catch {}
	return pageHtml({
		preview: true,
		inlineCss: previewCss(media()),
		file,
		source: { left: before.split(/\r?\n/), right: lines },
		title: path.basename(uri.path),
		rows,
		layout: "inline",
		font: {
			family: preview.get("fontFamily"),
			size: preview.get("fontSize"),
			lineHeight: preview.get("lineHeight"),
			editorFamily: editor.get("fontFamily"),
			editorSize: editor.get("fontSize"),
		},
		colours,
	});
}

// The button on a text diff, and the text editor's right-click menu: the
// diff in front, rendered, or a Markdown file open as text, rendered in its
// place. A page already open for the file is brought to the front instead
async function show() {
	const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
	const input = tab && tab.input;
	const editor = vscode.window.activeTextEditor;
	if (input instanceof vscode.TabInputText && isRendered(input.uri)) {
		const key = input.uri.toString();
		const at = editor && editor.document.uri.toString() === key ? textLine(editor) : undefined;
		const open = diffPages.get(key) || filePages.get(key);
		if (open) {
			open.panel.reveal();
			if (at) open.panel.webview.postMessage({ type: "reveal", line: at.line, side: at.side });
			return;
		}
		if (at) openAt.set(key, { ...at, at: Date.now() });
		const column = tab.group && tab.group.viewColumn;
		await vscode.commands.executeCommand("vscode.openWith", input.uri, "markdownDiff.file", column);
		// The tab object goes stale once the page opens, and closing it fails,
		// so the text tab is looked up again
		const text = vscode.window.tabGroups.all
			.flatMap((g) => g.tabs)
			.find((t) => t.input instanceof vscode.TabInputText && t.input.uri.toString() === key && !t.isDirty);
		if (text) await vscode.window.tabGroups.close([text]);
		return;
	}
	if (!(input instanceof vscode.TabInputTextDiff))
		return vscode.window.showInformationMessage("Open a Markdown file or diff first.");
	const sides = [input.original, input.modified].map((u) => u.toString());
	const at = editor && sides.includes(editor.document.uri.toString()) ? textLine(editor, input.original) : undefined;
	if (at) openAt.set(input.modified.toString(), { ...at, at: Date.now() });
	return showRendered(input.original, input.modified, tab.label);
}

// Enter in a Markdown editor, VS Code's comment boxes among them: at the end
// of a list item it starts the next one, and on an empty item it ends the
// list, renumbering the items after it in the same edit (see list.js).
// Anywhere else, and in a fenced code block, it's a plain Enter
async function onEnter() {
	const editor = vscode.window.activeTextEditor;
	const plain = () => vscode.commands.executeCommand("type", { text: "\n" });
	if (!editor || editor.selections.length !== 1 || !editor.selection.isEmpty) return plain();
	const at = editor.selection.active;
	const lines = editor.document.getText().split(/\r?\n/);
	const change = !inFence(lines.slice(0, at.line)) && enterInList(lines, at.line, at.character);
	if (!change) return plain();
	await editor.edit((edit) => edit.replace(new vscode.Range(...change.from, ...change.to), change.text));
	const cursor = new vscode.Position(...change.cursor);
	editor.selection = new vscode.Selection(cursor, cursor);
	editor.revealRange(new vscode.Range(cursor, cursor));
}

// Tab in a comment box: on a list item it nests the item under the one above,
// and Shift+Tab moves it back out, renumbering as it goes, for every item the
// selection touches, as the rendered page's comment boxes do (see list.js).
// Off a list, and in a fenced code block, it's VS Code's own Tab or Shift+Tab
async function onTab(outdent) {
	const editor = vscode.window.activeTextEditor;
	const plain = () => vscode.commands.executeCommand(outdent ? "outdent" : "tab");
	if (!editor || editor.selections.length !== 1) return plain();
	const { anchor, active } = editor.selection;
	const lines = editor.document.getText().split(/\r?\n/);
	const start = Math.min(anchor.line, active.line);
	const end = Math.max(anchor.line, active.line);
	const change = !inFence(lines.slice(0, start)) && tabInList(lines, start, end, outdent);
	if (!change) return plain();
	if (change.text === undefined) return;
	await editor.edit((edit) => edit.replace(new vscode.Range(...change.from, ...change.to), change.text));
	const moved = (p) => new vscode.Position(p.line, change.shift(p.line, p.character));
	editor.selection = new vscode.Selection(moved(anchor), moved(active));
}
function activate(context) {
	const timeline = timelinePin(vscode);
	state = context.globalState;
	windowState = context.workspaceState;
	showLayoutButton();
	showWhitespaceButton();
	showHideButton();
	comments = vscode.extensions.getExtension(REVIEW_COMMENTS).exports;
	own = comments.reviews;
	places = placesOf(own);
	seenStore = comments.seen;
	context.subscriptions.push(comments.onFilter((chosen) => pages.forEach((page) => page.panel.webview.postMessage({ type: "filter", ...chosen }))));
	const inFront = () => activePage && activePage.panel.active && activePage.modified;
	comments.usePages({ isRendered, openComment, inFront }, { filter: state.get(FILTER_KEY) });
	changeItem = vscode.window.createStatusBarItem("markdownDiff.change", vscode.StatusBarAlignment.Right, 100);
	changeItem.name = "Markdown Diff Change";
	context.subscriptions.push(changeItem);
	context.subscriptions.push(
		vscode.commands.registerCommand("markdownDiff.openAt", openFileAt),
		vscode.commands.registerCommand("markdownDiff.previewPage", previewPage),
		vscode.commands.registerCommand("markdownDiff.previewDiffPage", previewDiffPage),
		vscode.commands.registerCommand("markdownDiff.openDiffAt", openDiffAt),
		// The rendered page in front, for the Pull Requests extension to tell
		// which of its files it shows: { original, modified }
		// The text selected on the rendered page in front, for Better Search
		// to start from
		vscode.commands.registerCommand("markdownDiff.selectedText", () => {
			const page = [...pages].find((p) => p.panel.active);
			return (page && page.selection) || "";
		}),
		vscode.commands.registerCommand("markdownDiff.activePage", () => {
			const page = [...pages].find((p) => p.panel.active) || activePage;
			return page && { original: page.original.toString(), modified: page.modified.toString() };
		}),
		vscode.commands.registerCommand("markdownDiff.show", show),
		vscode.commands.registerCommand("markdownDiff.goBack", goBackToPage),
		vscode.commands.registerCommand("markdownDiff.goForward", goForwardToText),
		vscode.window.tabGroups.onDidChangeTabs(navigationContext),
		vscode.commands.registerCommand("markdownDiff.exportPdf", (arg) => exportMarkdown(vscode, pageFile(arg), "pdf", exportDeps())),
		vscode.commands.registerCommand("markdownDiff.exportText", (arg) => exportMarkdown(vscode, pageFile(arg), "text", exportDeps())),
		// arg: { original, modified, comparedWith, pullRequest }, a diff given
		// without its page, as This Pull Request's Files list gives one
		vscode.commands.registerCommand("markdownDiff.exportChanges", (arg) => {
			const page = activePage && activePage.panel.active && !activePage.html ? activePage : undefined;
			const fromArg = arg && arg.original && arg.modified ? arg : undefined;
			const given = fromArg || (page && {
				original: page.original,
				modified: page.modified,
				comparedWith: comparedWith(page.original, page.label),
				pullRequest: page.pullRequest(),
			});
			const render = renderFor(given && given.modified);
			return exportChanges(vscode, given, { ...exportDeps(), rowsOf: (before, after) => renderRows(diffMarkdown(before, after), render) });
		}),
		// The page's file itself on the clipboard, as Finder's Copy puts it, by
		// Open Project's Copy File
		vscode.commands.registerCommand("markdownDiff.copyFile", () => {
			const file = activePage && activePage.modified;
			if (!file || file.scheme !== "file") return vscode.window.showErrorMessage("This page's file isn't on disk.");
			return vscode.commands.executeCommand("openProject.copyPullRequestFile", file);
		}),
		vscode.commands.registerCommand("markdownDiff.hideWhitespace", () => setHideWhitespace(true)),
		vscode.commands.registerCommand("markdownDiff.showWhitespace", () => setHideWhitespace(false)),
		// A pull request's code diff: VS Code's diff leaves out spaces at a
		// line's start and end only, never padding inside a line
		...[
			["markdownDiff.text.hideWhitespace", true],
			["markdownDiff.text.showWhitespace", false],
		].map(([id, on]) =>
			vscode.commands.registerCommand(id, () => vscode.workspace.getConfiguration("diffEditor").update("ignoreTrimWhitespace", on, vscode.ConfigurationTarget.Global)),
		),
		// The code diff's Show Inline and Show Side by Side, as the rendered
		// page's tab has: VS Code's own toggle
		...["markdownDiff.text.showInline", "markdownDiff.text.showSideBySide"].map((id) =>
			vscode.commands.registerCommand(id, () => vscode.commands.executeCommand("toggle.diff.renderSideBySide")),
		),
		vscode.commands.registerCommand("markdownDiff.onEnter", onEnter),
		vscode.commands.registerCommand("markdownDiff.onTab", () => onTab(false)),
		vscode.commands.registerCommand("markdownDiff.onShiftTab", () => onTab(true)),
		// The tab's toolbar: previous and next change (also Alt+F5 and
		// Shift+Alt+F5) and side by side or inline, its icon blue while side by
		// side; the text diff and Open File in Editor are in its ... menu
		vscode.commands.registerCommand("markdownDiff.previousChange", () =>
			activePage?.panel.webview.postMessage({ type: "previous" }),
		),
		vscode.commands.registerCommand("markdownDiff.nextChange", () =>
			activePage?.panel.webview.postMessage({ type: "next" }),
		),
		...["markdownDiff.toggleLayout", "markdownDiff.showInline", "markdownDiff.showSideBySide"].map((id) =>
			vscode.commands.registerCommand(id, () => activePage?.panel.webview.postMessage({ type: "toggleLayout" })),
		),
		vscode.commands.registerCommand("markdownDiff.textDiff", () => activePage?.textDiff(activePage.line)),
		vscode.commands.registerCommand("markdownDiff.goToSourceLine", (arg) => activePage?.goToSourceLine(arg)),
		vscode.commands.registerCommand("markdownDiff.page.commentOnFile", () => activePage?.commentOnFile()),
		// Open File in Editor: the page's Markdown file itself in the text editor, as a
		// pull request's code diff has it; the worktree's copy when the page is
		// one side of a pull request's diff
		vscode.commands.registerCommand("markdownDiff.openFile", () => {
			const page = activePage;
			if (!page) return;
			if (page.modified.scheme === "file") return vscode.commands.executeCommand("vscode.openWith", page.modified, "default");
			return vscode.commands.executeCommand("pullRequests.openLocalFile");
		}),
		...[
			["markdownDiff.annotate", true],
			["markdownDiff.closeAnnotations", false],
		].map(([command, on]) =>
			vscode.commands.registerCommand(command, () => {
				if (!activePage) return;
				activePage.blame = on;
				activePage.showBlame();
				showChange();
			}),
		),
		// Show History on the page's right-click menu: Better Git's, which shows
		// Timeline. Timeline follows a file's page but not a diff's, so a diff's
		// page opens its file's page first
		vscode.commands.registerCommand("markdownDiff.showHistory", async () => {
			const page = activePage;
			if (page && page.original.toString() !== page.modified.toString() && page.modified.scheme === "file")
				await vscode.commands.executeCommand("vscode.openWith", page.modified, "markdownDiff.file", page.panel.viewColumn);
			await vscode.commands.executeCommand("betterGit.showHistory");
		}),
		// The pull request's links on the page's right-click menu, as This Pull
		// Request makes them for the file of the page in front
		...["copyGitHubFileLink", "copyGitHubPullRequestFileLink"].map((name) =>
			vscode.commands.registerCommand(`markdownDiff.${name}`, () => vscode.commands.executeCommand(`pullRequests.${name}`)),
		),
		// Hide Comments, grey while comments show, and its blue twin that
		// brings them back
		vscode.commands.registerCommand("markdownDiff.hideComments", () => setCommentsHidden(true)),
		vscode.commands.registerCommand("markdownDiff.showComments", () => setCommentsHidden(false)),
		// The page's find box (see page.js)
		...[
			["markdownDiff.find", { action: "open" }],
			["markdownDiff.findNext", { action: "next" }],
			["markdownDiff.findPrevious", { action: "previous" }],
			["markdownDiff.toggleMatchCase", { action: "toggle", option: "matchCase" }],
			["markdownDiff.toggleWholeWord", { action: "toggle", option: "wholeWord" }],
			["markdownDiff.toggleRegex", { action: "toggle", option: "regex" }],
		].map(([command, message]) =>
			vscode.commands.registerCommand(command, () =>
				activePage?.panel.webview.postMessage({ type: "find", ...message }),
			),
		),
		// Timeline left pinned on a rendered diff's file is unpinned once
		// another file is in front
		vscode.window.tabGroups.onDidChangeTabs(() => timeline.follow(vscode.window.tabGroups.activeTabGroup.activeTab)),
		// A Markdown diff opening is replaced by its rendered page
		vscode.window.tabGroups.onDidChangeTabs(async (e) => {
			if (!vscode.workspace.getConfiguration("markdownDiff").get("openRendered", true)) return;
			for (const tab of e.opened) {
				const input = tab.input;
				if (!(input instanceof vscode.TabInputTextDiff) || !isRendered(input.modified)) continue;
				const key = input.modified.toString();
				if (asText.delete(key)) continue;
				// Sent ahead of the page, while the text diff is in front, and
				// not waited for, as the diff's tab changes meanwhile
				timeline.pin(input.original, input.modified);
				// The page opens showing "Loading" before the diff closes; if it
				// can't be drawn, the text diff comes back
				const shown = showRendered(input.original, input.modified, tab.label, tab.group && tab.group.viewColumn);
				await vscode.window.tabGroups.close([tab]);
				await shown.catch(() => {
					asText.add(key);
					vscode.commands.executeCommand("vscode.diff", input.original, input.modified, tab.label);
				});
			}
		}),
		// A Markdown file, rendered, with its pull request's comments
		vscode.window.registerCustomEditorProvider(
			"markdownDiff.file",
			{
				async resolveCustomTextEditor(document, panel) {
					const uri = document.uri;
					const folder = folderOf(uri, uri);
					panel.webview.options = webviewOptions(folder);
					const label = path.basename(uri.path);
					await drawPage(panel, { original: uri, modified: uri, label, folder, pr: repositoryPath(uri) });
				},
			}
		),
	);
}

module.exports = { activate, filePages };
