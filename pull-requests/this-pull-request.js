// The This Pull Request side bar's Files and Commits views: this branch's
// pull request's changed files as a folder tree, each with a box ticked once
// you've marked it viewed, and its commits, each opening to its files. A
// file opens as its changes since the pull request's base, against the file
// in this worktree. What GitHub last said for the pull request shows at once,
// kept on disk so every window shares it, with grey bars in its place until
// the first answer; GitHub is asked again while the views show. A merged
// or closed pull request picked from the list shows the same way,
// read-only: its commits fetched by number, each file's both sides read
// from git.
const vscode = require("vscode");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { ago } = require("./ago");
const { seenKey, threadSince, newCount } = require("../shared/seen");
const { markUsed } = require("./prune");
const { signedOut, oneEach } = require("./source-github");
const { repoUrl, fileUrl } = require("../shared/github");
const { refreshGate, FOCUS_GAP_MS } = require("../shared/refresh-gap");
const { quiet } = require("../shared/github-limit");
const { saveExport } = require("../shared/save-export");
const { listedPath } = require("../shared/git");
const { textOf } = require("../shared/text-of");
const { pairLines } = require("../shared/map-line");
const { linesOf, endingChanges, endingWords } = require("./line-endings");
const { isMarkdownFile } = require("../shared/markdown-file");
const { refusal, commits, named } = require("./catch-up");
const { rowsOf, nextRange } = require("./changes-from");
const { jobsOf } = require("../shared/background-jobs");
const codeOwners = require("./code-owners");
const { fileFilter } = require("./file-filter");
const imageView = require("./image-view");
const { diffPageHtml, PDFJS } = require("../pdf-viewer/diff-page");
const { siblingDir } = require("../shared/sibling");
const linguist = require("./generated-rules");
const { rawEntries, addedExecutable, emptyFile, onBothSides, sameContent, modeChange, modeOnly, movedOnly } = require("./file-modes");
const { FileViews } = require("./file-view");
const { entriesAt, pathsOf, mergeCopies, treeOf } = require("./viewed-copy");
const { FOLDS } = require("./fold-in-file");
const { rowOf, placeOf, settled, showing, putBack } = require("../shared/screen-row");

// Names joined as a sentence says them: "a, b and c", "a or b"
const joined = (word) => (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${word} ${names.at(-1)}`);
const and = joined("and");
const or = joined("or");

// A file's text at a commit, for the old side of a diff; no commit is an
// empty file, for the side a file was added or deleted on
const SCHEME = "pullRequests-git";
// A row's file, for its icon and its change's letter and colour
const ROW_SCHEME = "pullRequests-file";
const SKELETON_SCHEME = "pullRequests-skeleton";
const CHANGES = {
	ADDED: ["A", "gitDecoration.addedResourceForeground", "Added"],
	MODIFIED: ["M", "gitDecoration.modifiedResourceForeground", "Modified"],
	CHANGED: ["M", "gitDecoration.modifiedResourceForeground", "Modified"],
	DELETED: ["D", "gitDecoration.deletedResourceForeground", "Deleted"],
	RENAMED: ["R", "gitDecoration.renamedResourceForeground", "Renamed"],
	COPIED: ["C", "gitDecoration.addedResourceForeground", "Copied"],
};
// git's letters for a commit's files, as GitHub names them
const GIT_CHANGES = { A: "ADDED", M: "MODIFIED", D: "DELETED", R: "RENAMED", C: "COPIED", T: "CHANGED" };
const SKELETON_WIDTHS = [10, 16, 13, 18, 9];
const IN_DIFF_KEY = "pullRequests.inPullRequestDiff";
const MAX_VISITS = 50;
const JUMP_LINES = 10;
// The Files view's filters, kept for the next window: only files not yet
// viewed, only files with unresolved threads or new comments, no file moved
// with no line changed, and only files CODEOWNERS names you an owner of; and
// the files as one list rather than a folder tree
const HIDE_VIEWED_KEY = "pullRequests.hideViewedFiles";
const AS_LIST_KEY = "pullRequests.filesAsList";
const COMMENTED_KEY = "pullRequests.onlyCommentedFiles";
const HIDE_RENAMED_KEY = "pullRequests.hideRenamedFiles";
const OWNED_KEY = "pullRequests.onlyOwnedFiles";
// Whether any filter is on, which shows the funnel blue
const FILTER_KEY = "pullRequests.filesFiltered";
const OWNERS_KEY = "pullRequests.hasCodeOwners";
// Whether a generated file is left to mark viewed
const GENERATED_KEY = "pullRequests.generatedUnviewed";
// Each file opening to only its changes since you viewed it, kept for the
// next window; the commit GitHub or View changes says you last viewed the
// pull request at; per pull request and file, the head it was marked viewed
// at; and per pull request, the head the Files view last showed and the one
// before it
const SINCE_KEY = "pullRequests.sinceLastViewed";
const LAST_SEEN_KEY = "pullRequests.lastViewedCommits";
const VIEWED_AT_KEY = "pullRequests.viewedAtCommits";
const HEADS_KEY = "pullRequests.shownHeads";
// Whether the Files view shows less than all commits' changes, which shows
// Show Changes From blue
const RANGE_ON_KEY = "pullRequests.commitRangeOn";
// Where a merged pull request's commits are fetched to, by its number
const mergedRef = (number) => `refs/pull-requests/merged/${number}`;

// The files as a folder tree, folders first, then by name. A folder holding
// only one folder and no files shows as one row, "a/b", as the Explorer
// shows compact folders.
function fileTree(files) {
	const root = { kind: "folder", name: "", path: "", children: new Map() };
	for (const file of files) {
		const parts = file.path.split("/");
		let node = root;
		for (const part of parts.slice(0, -1)) {
			const key = `${part}/`;
			if (!node.children.has(key)) node.children.set(key, { kind: "folder", name: part, path: node.path ? `${node.path}/${part}` : part, children: new Map() });
			node = node.children.get(key);
		}
		node.children.set(parts.at(-1), { kind: "file", name: parts.at(-1), path: file.path, file });
	}
	const finish = (node) => {
		let children = [...node.children.values()];
		while (node !== root && children.length === 1 && children[0].kind === "folder") {
			const only = children[0];
			node = { ...node, name: `${node.name}/${only.name}`, path: only.path, children: only.children };
			children = [...only.children.values()];
		}
		children.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "folder" ? -1 : 1));
		return { ...node, children: children.map((c) => (c.kind === "folder" ? finish(c) : c)) };
	};
	return finish(root).children;
}

// Every file under a folder row
const filesUnder = (node) => (node.kind === "file" ? [node.file] : node.children.flatMap(filesUnder));

// The files in the order the Files view lists them: its folder tree read top
// to bottom, or by path as one list
const filesInOrder = (files, asList) => (asList ? [...files].sort((a, b) => a.path.localeCompare(b.path)) : fileTree(files).flatMap(filesUnder));

// The file Cmd+Enter opens after marking `current` viewed: the next one not
// yet viewed in the Files view's order, wrapping round to the top, among the
// files `reached` keeps; none when every one of those is viewed
function nextUnviewed(files, current, asList, reached = () => true) {
	const order = filesInOrder(files, asList);
	const at = order.findIndex((f) => f.path === current);
	const rest = [...order.slice(at + 1), ...order.slice(0, at + 1)];
	return rest.find((f) => !f.viewed && f.path !== current && reached(f));
}

// Whether a file has a comment from someone other than `login` since its
// thread was last opened, by the shared last-seen file's `data`
const hasNewComments = (file, data, key, login) =>
	(file.threads || []).some((t) => newCount(t.comments || [], threadSince(data, key, t.id), login) > 0);

// git's list of a commit's files: { change, path, old }
function commitFiles(out) {
	return out
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const [status, ...names] = line.split("\t");
			const [first, second] = names.map(listedPath);
			const change = GIT_CHANGES[status[0]] || "MODIFIED";
			return second ? { change, path: second, old: first } : { change, path: first };
		});
}

const gitUri = (dir, ref, file, shown = file) => vscode.Uri.from({ scheme: SCHEME, path: `/${file}`, query: JSON.stringify({ dir, ref, file: shown }) });
// In place of a commit, for a symlink or submodule as the worktree has it
const LOCAL_REF = ":worktree";
// A file Markdown Diff draws rendered with its comments: Markdown, and HTML
// unless markdownDiff.renderHtml is off
const isRendered = (file) =>
	isMarkdownFile(file) || (/\.html?$/i.test(file) && vscode.workspace.getConfiguration("markdownDiff").get("renderHtml", true));
// A file whose change is this big asks before its diff opens, as GitHub
// holds back a large diff until Load diff
const LARGE_LINES = 5000;
const LARGE_BYTES = 1024 * 1024;
const { isImage } = imageView;
// A PDF, by its path, opens to the PDF page instead of a diff of its bytes
const isPdf = (file) => /\.pdf$/i.test(file || "");
// A file whose change opens to a page of its own: an image's or a PDF's
const ownPage = (file) => isImage(file) || isPdf(file);
// Why a file's diff asks first: "binary", "generated", "large", or nothing;
// bytes is the size of the file in the worktree, when known
function heavy(file, binary, bytes = 0, generated = false, uncounted = false) {
	if (binary) return "binary";
	if (generated) return "generated";
	if (isLarge(file, bytes, uncounted)) return "large";
	return "";
}
// A change VS Code's diff takes seconds to work out: a 45,000-line file
// takes it 13 seconds
function isLarge(file, bytes = 0, uncounted = false) {
	return (file.additions || 0) + (file.deletions || 0) > LARGE_LINES || bytes > LARGE_BYTES || uncounted;
}
// What `git check-attr -z linguist-generated` says of each path: true when
// set or true, false when unset or false, as GitHub reads the attribute;
// a path it says nothing of is left to Linguist's own rules
function generatedAttributes(out) {
	const parts = String(out || "").split("\0");
	const said = new Map();
	for (let i = 0; i + 2 < parts.length; i += 3) {
		if (parts[i + 2] === "set" || parts[i + 2] === "true") said.set(parts[i], true);
		else if (parts[i + 2] === "unset" || parts[i + 2] === "false") said.set(parts[i], false);
	}
	return said;
}
// How many files' text is read at once to ask Linguist's rules
const READ_AT_ONCE = 8;
// Markdown Diff's rendered page for a diff, which its tab shows as a web page
const isRenderedPage = (input) => input instanceof vscode.TabInputWebview && /markdownDiff\.page$/.test(input.viewType);
// Whether a file is on disk
const exists = (uri) =>
	vscode.workspace.fs.stat(uri).then(
		() => true,
		() => false,
	);

// A symlink, which VS Code opens as the file it points to, or a submodule's
// folder, which it can't open: their own content, as git keeps it, is where
// the link points and the submodule's commit
// git's output as bytes, so a file's text can be read in its own encoding
function gitBytes(dir, args, maxBuffer = 64 * 1024 * 1024) {
	return new Promise((resolve) =>
		require("child_process").execFile("git", ["-C", dir, ...args], { encoding: "buffer", maxBuffer }, (err, out) =>
			resolve({ err, out: Buffer.isBuffer(out) ? out : Buffer.from(out || "") }),
		),
	);
}

// Whether bytes start with a UTF-16 byte order mark
const utf16Mark = (bytes) => bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));

// How many lines a change from one text to another adds and removes
function lineCounts(before, after) {
	const split = (text) => (text ? text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : []);
	const [a, b] = [split(before), split(after)];
	const kept = pairLines(a, b).filter(Boolean).length;
	return { additions: b.length - kept, deletions: a.length - kept };
}

// A text file's encoding, by its first bytes
function encodingOf(bytes) {
	if (utf16Mark(bytes)) return "UTF-16";
	return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? "UTF-8 with a byte order mark" : "UTF-8";
}

// Whether two texts' lines are the same but for spaces at their start or end,
// which VS Code's diff leaves out by default
function sameTrimmed(before, after) {
	const trimmed = (text) => text.split(/\r?\n/).map((line) => line.trim());
	const [a, b] = [trimmed(before), trimmed(after)];
	return a.length === b.length && a.every((line, i) => line === b[i]);
}
const diffHidesWhitespace = () => vscode.workspace.getConfiguration("diffEditor").get("ignoreTrimWhitespace", true);

function keptByGit(file) {
	try {
		const stat = fs.lstatSync(file);
		return stat.isSymbolicLink() || stat.isDirectory();
	} catch {
		return false;
	}
}

// A row's resource, carrying its change and whether the commits shown leave
// it unchanged, which greys it out
const rowUri = (file, change, unchanged) => vscode.Uri.from({ scheme: ROW_SCHEME, path: `/${file}`, query: `${change || ""}${unchanged ? ":unchanged" : ""}` });

// The page shown in place of a diff for a file the commits shown don't change
const NOTE_VIEW = "pullRequests.unchanged";
// The commands the note page's links run
const NOTE_COMMANDS = ["pullRequests.openWholeDiff", "pullRequests.loadHeldDiff", "pullRequests.openHeldFile", "pullRequests.markFileViewed", "pullRequests.markGeneratedViewed", "reviewComments.commentOnFile"];
const escapeHtml = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// The note page: the file's path, what it says, and its links, already HTML
const notePage = (file, says, links) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<style>body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:24px}p{color:var(--vscode-descriptionForeground)}a{color:var(--vscode-textLink-foreground)}</style></head>
<body><h2>${escapeHtml(file)}</h2><p>${escapeHtml(says)}</p><p>${links}</p></body></html>`;
// The page an image file opens to in place of a diff, reused as a preview
// tab is
const IMAGE_VIEW = "pullRequests.image";
// The page a PDF file opens to in place of a diff: its two versions drawn by
// the PDF Viewer extension's page side by side, reused as a preview tab is
const PDF_VIEW = "pullRequests.pdf";

function skeletonRows() {
	return SKELETON_WIDTHS.map((width, i) => {
		const item = new vscode.TreeItem("━".repeat(width), vscode.TreeItemCollapsibleState.None);
		item.id = `skeleton:${i}`;
		item.resourceUri = vscode.Uri.from({ scheme: SKELETON_SCHEME, path: `/${i}`, query: "" });
		item.iconPath = new vscode.ThemeIcon("blank");
		return item;
	});
}

class ThisPullRequest {
	// `owner` is the pull request list: its source, repository, folder, list
	// and this branch's pull request, and its events when the list or the
	// branch changes
	constructor(context, owner, run) {
		Object.assign(this, { context, owner, run });
		this.key = undefined;
		this.detail = undefined;
		this.at = undefined;
		// The list's updated time and head the detail was asked at, so a
		// list load that changed neither doesn't ask again
		this.loadedFor = undefined;
		this.error = "";
		this.asking = undefined;
		this.asked = refreshGate();
		this.focusGate = refreshGate(FOCUS_GAP_MS);
		// The remote's commits this worktree lacks, when Refresh couldn't
		// pull them
		this.behind = 0;
		this.bases = new Map();
		// The folders being exported as a zip, each as commit:path
		this.zipping = new Set();
		// Added and deleted files opened on their own, which Cmd+Enter marks
		// viewed as it does a diff
		this.openedAlone = new Set();
		// The files shown as the worktree's own in place of their diff
		this.fileViews = new FileViews(context, () => this.updateContext(true));
		// The files opened from these views, in order, for Cmd+[ and Cmd+]:
		// each opens in the one preview tab, so VS Code's own Go Back loses
		// the diff it replaced
		this.visits = { number: undefined, entries: [], at: -1 };
		this.hideViewed = !!context.globalState.get(HIDE_VIEWED_KEY);
		this.asList = !!context.globalState.get(AS_LIST_KEY);
		this.onlyCommented = !!context.globalState.get(COMMENTED_KEY);
		this.hideRenamed = !!context.globalState.get(HIDE_RENAMED_KEY);
		this.sinceLastViewed = !!context.globalState.get(SINCE_KEY);
		this.onlyOwned = !!context.globalState.get(OWNED_KEY);
		this.nameFilter = "";
		// The base's CODEOWNERS rules: { key, rules }, rules empty when it has none
		this.owners = undefined;
		// What changed since you last viewed it: { key, oid, files } or why
		// it can't be said, { key, oid, problem }
		this.since = undefined;
		// Two commits compared, from the Commits view: { key, from, to,
		// label, files } or why git can't say, { key, problem }; for this
		// pull request only, and not kept for the next window
		this.range = undefined;
		// The binary files git finds in the pull request's change, once per
		// base and head: { key, paths }; and the large or binary files whose
		// diff was asked for, which open without asking again
		this.binaries = undefined;
		// The files GitHub counts as generated, by the head's .gitattributes
		// or Linguist's rules, once per base and head: { key, paths }
		this.generated = undefined;
		this.loadedHeavy = new Set();
		// Each file's modes and content on both sides, from git, once per base
		// and head: { key, files }, files undefined when git can't say
		this.entries = undefined;
		// What git is being asked now: each ask's { key, done }
		this.going = new Map();
		// How many pulls have moved this worktree on, after which git is asked
		// again what it was asked while behind
		this.pulls = 0;
		// The files whose lines change only in spaces at their ends: { key, paths }
		this.whitespace = undefined;
		// The files whose line endings change: { key, files }
		this.endings = undefined;
		// A changed line ending's mark at the line's end, on each side of a diff
		const endingMark = (background) => vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: new vscode.ThemeColor(background), after: { color: new vscode.ThemeColor("descriptionForeground"), margin: "0 0 0 1ch" } });
		this.endingTypes = { old: endingMark("diffEditor.removedLineBackground"), now: endingMark("diffEditor.insertedLineBackground") };
		// Files with new comments, for their dots
		this.fresh = new Set();
		this.filesChanged = new vscode.EventEmitter();
		this.changesChanged = new vscode.EventEmitter();
		this.decorationsChanged = new vscode.EventEmitter();
	}

	get pr() {
		return this.owner.shown;
	}

	// A merged or closed pull request picked from the list, which shows
	// read-only
	get merged() {
		return !!this.owner.viewing;
	}

	// How the pull request picked from the list ended, as its state is said
	get ended() {
		return this.owner.viewing && !this.owner.viewing.merged ? "closed" : "merged";
	}

	// What's said when GitHub no longer has the head of the merged or closed
	// pull request shown, so its files' changes can't be read
	headGoneMessage() {
		return this.merged && this.detail && this.headGone === `${this.detail.number}:${this.detail.headOid}`
			? `GitHub no longer has the commits of ${this.ended} pull request #${this.detail.number}, so its files' changes can't be shown.`
			: undefined;
	}

	cacheFile(number) {
		const repo = this.owner.repo.replace("/", "__");
		return path.join(this.context.globalStorageUri.fsPath, "this-pull-request", repo, `${number}.json`);
	}

	readCache(number) {
		try {
			const kept = JSON.parse(fs.readFileSync(this.cacheFile(number), "utf8"));
			if (kept.detail && kept.detail.files) kept.detail.files = oneEach(kept.detail.files);
			return kept;
		} catch {
			return undefined;
		}
	}

	saveCache() {
		if (!this.detail) return;
		const file = this.cacheFile(this.detail.number);
		try {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, JSON.stringify({ at: this.at, loadedFor: this.loadedFor, detail: this.detail }));
		} catch {}
	}

	// Another pull request's files and commits asked for and saved, while its
	// worktree is made, so the window that opens on it draws them in its
	// first frame; one ask per pull request
	prefetch(number) {
		this.prefetches = this.prefetches || new Map();
		if (!this.prefetches.has(number)) {
			const asked = this.owner.source
				? this.owner.source.detail(number).then(({ detail }) => {
						if (!detail) return;
						const file = this.cacheFile(number);
						fs.mkdirSync(path.dirname(file), { recursive: true });
						fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), detail }));
					})
				: Promise.resolve();
			this.prefetches.set(number, asked.catch(() => {}));
		}
		return this.prefetches.get(number);
	}

	// Whether the list says the pull request moved on since its detail was
	// asked: a new updated time or head
	changedSince(pr) {
		const was = this.loadedFor;
		return !this.detail || !was || was.updated !== pr.updated || was.head !== pr.head;
	}

	// The views follow this branch's pull request: its saved copy at once,
	// and GitHub asked again while they show, only once the list says it changed
	sync() {
		const pr = this.pr;
		const key = pr && `${this.owner.repo}#${pr.number}`;
		if (key !== this.key) {
			this.key = key;
			if (key) markUsed(this.context.globalState, [key]);
			this.setRange(undefined);
			const cached = pr && this.readCache(pr.number);
			this.detail = cached && cached.detail;
			this.at = cached && cached.at;
			this.loadedFor = cached && cached.loadedFor;
			this.error = "";
			this.setBehind(0);
		}
		this.redraw();
		if (pr && this.visible && this.changedSince(pr)) this.refresh();
		// The list's own answer counts files and viewed ones its own way; the
		// detail kept puts its bar back
		else this.progressChanged();
	}

	get visible() {
		return !!(this.filesView && this.filesView.visible);
	}

	// GitHub asked for this pull request's files and commits; one ask at a
	// time, and the pull request shown asked for again when the answer is for
	// one it moved away from. A box ticked while it's asked may be missing
	// from its answer, so it's kept.
	refresh() {
		const pr = this.pr;
		if (!pr || !this.owner.source) return Promise.resolve();
		if (!this.asking) {
			const key = this.key;
			const loadedFor = { updated: pr.updated, head: pr.head };
			this.asked.mark(key);
			this.ticked = new Map();
			this.asking = this.owner.source
				.detail(pr.number)
				.then(({ detail, error }) => {
					if (key !== this.key) return;
					if (!detail) return void (this.error = error);
					for (const file of detail.files) if (this.ticked.has(file.path)) file.viewed = this.ticked.get(file.path);
					Object.assign(this, { detail, loadedFor, at: new Date().toISOString(), error: "" });
					// The commits compared, force-pushed away
					const oids = new Set((detail.commits || []).map((c) => c.oid));
					if (this.range && this.range.older && !(oids.has(this.range.older) && oids.has(this.range.newer))) {
						vscode.window.setStatusBarMessage(`Commits ${this.range.label} were force-pushed away, so all commits are shown`, 5000);
						this.setRange(undefined);
					}
					if (detail.lastSeenOid) this.rememberSeen(detail.lastSeenOid);
					this.saveCache();
					this.progressChanged();
				})
				.finally(() => {
					this.asking = undefined;
					this.redraw();
					const again = this.askAgain;
					this.askAgain = false;
					if ((again || key !== this.key) && this.pr && this.visible) this.refresh();
				});
		}
		this.describe();
		return this.asking;
	}

	// A review thread added, answered or resolved in Markdown Diff: GitHub
	// asked again for each file's unresolved count, after an ask already going
	threadsChanged() {
		if (!this.pr || !this.visible) return;
		if (this.asking) return void (this.askAgain = true);
		return this.refresh();
	}

	// The pull request merges into another branch now: that branch fetched, so
	// what its files are compared from is found, then GitHub asked again here
	// and for the review comments
	async baseChanged(number, base) {
		if (!this.pr || this.pr.number !== number) return;
		await this.run("git", ["-C", this.owner.dir, "fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${base}:refs/remotes/origin/${base}`]);
		if (!this.pr || this.pr.number !== number) return;
		this.bases.clear();
		Promise.resolve(vscode.commands.executeCommand("reviewComments.refreshComments")).catch(() => {});
		return this.threadsChanged();
	}

	// Whether this worktree is on the pull request's own branch, the one
	// Refresh and Pull bring up to date; never for a merged one
	get onBranch() {
		return !!(this.pr && !this.merged && this.pr.branch && this.pr.branch === this.owner.branch);
	}

	// The branch fetched, and fast-forwarded when pull is true and nothing
	// here would be lost; undefined off the pull request's branch. One at a
	// time: an ask while one runs waits for it, so two never fetch or merge
	// at once
	catchUp(pull, report = true) {
		const ask = () => this.catchUpOnce(pull, report);
		const asked = (this.catching || Promise.resolve()).then(ask, ask);
		this.catching = asked.catch(() => {});
		return asked;
	}

	async catchUpOnce(pull, report) {
		if (!this.onBranch) return void this.setBehind(0);
		const dir = this.owner.dir;
		const params = { dir, branch: this.pr.branch, pull: !!pull };
		const result = await jobsOf(this.context)
			.run({ module: require.resolve("./catch-up"), job: "catchUpJob", params, label: `Pulling ${params.branch}`, lane: `worktree:${dir}`, repo: dir, join: true, report })
			.catch((err) => ({ state: "failed", behind: 0, message: err.message }));
		this.setBehind(["pulled", "current", "none", "failed"].includes(result.state) ? 0 : result.behind);
		if (result.state === "pulled") this.pulls++;
		if (result.state === "pulled") vscode.window.setStatusBarMessage(`Pulled ${commits(result.behind)}`, 3000);
		return result;
	}

	setBehind(behind) {
		if (behind === this.behind) return;
		this.behind = behind;
		vscode.commands.executeCommand("setContext", "pullRequests.behind", behind > 0);
		this.describe();
	}

	// Refresh: the branch brought up to date when that's safe, then GitHub
	// asked again. When it can't pull, it says why, and its Pull button hands
	// the branch to VS Code's own Pull
	async refreshAll() {
		const result = await this.catchUp(true);
		const refused = result && refusal(result);
		if (refused) this.offerGitPull(refused);
		return Promise.all([this.owner.refresh(), this.refresh()]);
	}

	// Coming back to the window: the same fast-forward as Refresh, at most
	// once every FOCUS_GAP_MS, saying only "Pulled N commits" in the status
	// bar when it pulled; git is fetched, GitHub isn't asked
	async focusCatchUp() {
		if (!this.onBranch || !this.focusGate()) return;
		const result = await this.catchUp(true, false);
		if (result && result.state === "pulled") this.redraw();
		return result;
	}

	offerGitPull(text) {
		return Promise.resolve(vscode.window.showWarningMessage(text, "Pull")).then(async (pick) => {
			if (pick !== "Pull") return;
			await vscode.commands.executeCommand("git.pull");
			await this.catchUp(false);
			return Promise.all([this.owner.refresh(), this.refresh()]);
		});
	}

	// Pull: the same fast-forward, saying why when it can't
	async pull() {
		const result = await this.catchUp(true);
		if (!result) return vscode.window.showInformationMessage("Pull brings the pull request's own branch up to date, and this worktree isn't on it.");
		const refused = refusal(result);
		if (refused) return vscode.window.showWarningMessage(refused);
		if (result.state === "current") vscode.window.setStatusBarMessage("Already up to date", 3000);
		return this.refresh();
	}

	// The commit you last viewed this pull request at: GitHub's, else the
	// one kept from the last time it said, or View changes was pressed
	lastSeen() {
		return (this.detail && this.detail.lastSeenOid) || (this.context.globalState.get(LAST_SEEN_KEY) || {})[this.key];
	}

	rememberSeen(oid) {
		const kept = this.context.globalState.get(LAST_SEEN_KEY) || {};
		if (!this.key || kept[this.key] === oid) return;
		this.context.globalState.update(LAST_SEEN_KEY, { ...kept, [this.key]: oid });
	}

	// Each file's head when it was marked viewed here, { path: { oid, at } }
	viewedAt() {
		return (this.context.globalState.get(VIEWED_AT_KEY) || {})[this.key] || {};
	}

	// { path: { oid, at } } kept, a path given undefined forgotten
	keepViewedAt(entries) {
		if (!this.key || !Object.keys(entries).length) return;
		const all = this.context.globalState.get(VIEWED_AT_KEY) || {};
		const mine = { ...(all[this.key] || {}) };
		for (const [p, kept] of Object.entries(entries)) {
			if (kept) mine[p] = kept;
			else delete mine[p];
		}
		this.context.globalState.update(VIEWED_AT_KEY, { ...all, [this.key]: mine });
	}

	// The head a file of this pull request was last opened at, and the one
	// before it when that's different; a refresh nobody looked at moves neither
	rememberHead(oid) {
		const kept = this.context.globalState.get(HEADS_KEY) || {};
		const mine = kept[this.key] || {};
		if (!this.key || !oid || mine.head === oid) return;
		this.context.globalState.update(HEADS_KEY, { ...kept, [this.key]: { head: oid, previous: mine.head } });
	}

	// The commit a file viewed on github.com or another machine and changed
	// since is compared from: GitHub's mark of where you last viewed, View
	// changes', the last head a file was opened at here before this one, else
	// the newest head a file was marked viewed at here
	viewedFallback(viewedAt) {
		const newest = Object.values(viewedAt).sort((a, b) => (a.at < b.at ? 1 : -1))[0];
		const heads = (this.context.globalState.get(HEADS_KEY) || {})[this.key] || {};
		const before = heads.head && this.detail && heads.head !== this.detail.headOid ? heads.head : heads.previous;
		return this.lastSeen() || before || (newest && newest.oid);
	}

	// What's new to you per file, while Since You Viewed Each File is on: a
	// file marked viewed at an older head and changed since, from that head;
	// one never viewed, its whole change; one viewed at the head, none. A
	// commit gone from the branch, by a force push, or missing from this
	// worktree's git gives the whole change and says why. git asked once per
	// commit compared from, then the views drawn again
	async findSince() {
		if (!this.sinceLastViewed || !this.pr || !this.detail || this.merged) return void (this.since = undefined);
		const detail = this.detail;
		const viewedAt = this.viewedAt();
		const fallback = this.viewedFallback(viewedAt);
		const key = this.sinceKey();
		if (this.since && this.since.key === key) return;
		// One ask of git at a time for the same files
		if (this.finding && this.finding.key === key) return this.finding.done;
		let finished;
		this.finding = { key, done: new Promise((resolve) => (finished = resolve)) };
		try {
			await this.findSinceFor(detail, key, viewedAt, fallback);
		} finally {
			if (this.finding && this.finding.key === key) this.finding = undefined;
			finished();
		}
	}

	async findSinceFor(detail, key, viewedAt, fallback) {
		const head = detail.headOid;
		const dir = this.owner.dir;
		const has = async (ref) => !!ref && !(await this.run("git", ["-C", dir, "cat-file", "-e", `${ref}^{commit}`])).err;
		const files = new Map();
		const from = new Map();
		const moved = await this.viewedBeforeMoving(detail, viewedAt);
		for (const f of detail.files) {
			const kept = viewedAt[f.path] || moved.get(f.path);
			let oid;
			if (kept && kept.oid !== head) oid = kept.oid;
			else if (f.viewed) continue;
			else if (!kept && f.dismissed) oid = fallback;
			if (oid) from.set(oid, [...(from.get(oid) || []), f]);
			else files.set(f.path, { change: f.change, from: "" });
		}
		await this.fetchMissing([head, ...from.keys()]);
		let since;
		if (!(await has(head))) since = { key, oid: head, problem: "missing" };
		else {
			const missing = [];
			for (const [oid, list] of from) {
				const whole = (gone) => list.forEach((f) => files.set(f.path, { change: f.change, from: "", gone, oid }));
				if (!(await has(oid))) {
					missing.push(oid);
					whole("missing");
					continue;
				}
				if ((await this.run("git", ["-C", dir, "merge-base", "--is-ancestor", oid, head])).err) {
					whole("rewritten");
					continue;
				}
				const { err, out } = await this.run("git", ["-C", dir, "diff", "--name-status", "-M", oid, head]);
				if (err) {
					whole("missing");
					continue;
				}
				const changed = new Map(commitFiles(out).map((c) => [c.path, c]));
				const { own, without, overlap } = await this.ownChanges(detail, oid, head, list.filter((f) => changed.has(f.path)));
				for (const f of list) {
					const c = changed.get(f.path);
					if (c && own.has(f.path)) files.set(f.path, { change: c.change, old: c.old, from: oid, viewed: oid, overlap: overlap.has(f.path), ...without.get(f.path) });
					else if (!f.viewed) files.set(f.path, { change: f.change, from: "" });
				}
			}
			const parts = new Map();
			for (const [p, c] of files) if (c.from) parts.set(c.from, [...(parts.get(c.from) || []), p]);
			for (const [oid, list] of parts) {
				const names = [...new Set(list.flatMap((p) => [files.get(p).old || p, p]))];
				const [entries, lines] = await Promise.all([this.rawDiff([oid, head], names), this.linesBetween(oid, head, names)]);
				for (const p of list) files.set(p, { ...(entries && entries.get(p)), ...lines.get(p), ...files.get(p) });
			}
			since = { key, head, files, missing };
		}
		// Kept for a newer copy of the same files and heads, which a refresh gives
		if (!this.sinceLastViewed || !this.detail || key !== this.sinceKey()) return;
		this.since = since;
		this.filesChanged.fire();
		this.decorationsChanged.fire();
		this.describe();
	}

	// The marks of files viewed here under a path they've since been moved
	// from, by the path they have now: GitHub takes a moved file as never
	// viewed, so only one still unticked has a mark
	async viewedBeforeMoving(detail, viewedAt) {
		const moved = new Map();
		const files = new Map(detail.files.map((f) => [f.path, f]));
		const gone = Object.entries(viewedAt).filter(([p, kept]) => !files.has(p) && kept.oid && kept.oid !== detail.headOid);
		for (const oid of new Set(gone.map(([, kept]) => kept.oid))) {
			await this.fetchMissing([detail.headOid, oid]);
			const { from } = await this.movedBetween(oid, detail.headOid);
			for (const [now, was] of from) {
				const kept = viewedAt[was];
				const file = files.get(now);
				if (file && !file.viewed && !files.has(was) && kept && kept.oid === oid) moved.set(now, kept);
			}
		}
		return moved;
	}

	// The files moved between two commits, each way: from, each new path's
	// old one; to, each old path's new one
	async movedBetween(a, b) {
		const { err, out } = await this.run("git", ["-C", this.owner.dir, "diff", "--name-status", "-M", a, b]);
		const pairs = err ? [] : commitFiles(out).filter((f) => f.old);
		return { from: new Map(pairs.map((f) => [f.path, f.old])), to: new Map(pairs.map((f) => [f.old, f.path])) };
	}

	// The commits this worktree's git lacks, fetched from GitHub by their
	// sha, one at a time so one GitHub no longer has doesn't stop the rest
	async fetchMissing(oids) {
		const dir = this.owner.dir;
		for (const oid of new Set(oids.filter(Boolean))) {
			if (!(await this.run("git", ["-C", dir, "cat-file", "-e", `${oid}^{commit}`])).err) continue;
			await this.run("git", ["-C", dir, "fetch", "--quiet", "--no-tags", "origin", oid]);
		}
	}

	// Of the files changed from `oid` to `head`, the paths the pull request's
	// own change touched: with a merge between them, a file whose change from
	// its base is the same then and now changed only by what the merge
	// brought in, and is left out. A file both changed: `without` says what
	// its diff's old side is, the head it was viewed at with main's changes
	// put in, so only the pull request's own change shows, and a file that is
	// already that is left out; `overlap` names one where both changed the
	// same words, or which can't be merged and is compared from the head it
	// was viewed at. A file is followed through every move.
	async ownChanges(detail, oid, head, files) {
		const dir = this.owner.dir;
		const all = new Set(files.map((f) => f.path));
		const plain = { own: all, without: new Map(), overlap: new Set() };
		if (!files.length) return plain;
		const merges = await this.run("git", ["-C", dir, "rev-list", "--merges", `${oid}..${head}`]);
		if (merges.err || !merges.out.trim()) return plain;
		// The latest of main's commits in it, by this clone's main and by
		// GitHub's, as either can be behind the other
		const refs = [detail.base && `origin/${detail.base}`, detail.baseOid].filter(Boolean);
		const leftMain = async (commit) => {
			for (const of of [refs, ...refs.map((ref) => [ref])]) {
				const left = (await this.run("git", ["-C", dir, "merge-base", commit, ...of])).out.trim();
				if (left) return left;
			}
			return "";
		};
		const then = await leftMain(oid);
		// Of the head, not of this worktree, which can be behind it
		const fork = this.merged ? (await this.base()).fork : await leftMain(head);
		if (!then || !fork) return plain;
		const [viewedToHead, mainToHead, baseToViewed, baseToMain] = await Promise.all([this.movedBetween(oid, head), this.movedBetween(fork, head), this.movedBetween(then, oid), this.movedBetween(then, fork)]);
		const moves = { viewedToHead, mainToHead, baseToViewed, baseToMain };
		// Every path a file may have had
		const names = new Set(all);
		for (let round = 0; round < 2; round++)
			for (const { from, to } of Object.values(moves)) for (const name of [...names]) for (const other of [from.get(name), to.get(name)]) if (other) names.add(other);
		const at = {};
		let unread = false;
		for (const [copy, commit] of Object.entries({ viewed: oid, base: then, main: fork, head })) {
			const entries = await entriesAt(dir, commit, [...names]);
			unread = unread || !entries;
			at[copy] = entries || new Map();
		}
		const paths = new Map(files.map((f) => [f.path, pathsOf(f.path, moves, at)]));
		// What a diff changes, without where it sits; nothing when that can't
		// be told, as of a binary file
		const patch = async (from, to, ...names) => {
			const { err, out } = await this.run("git", ["--literal-pathspecs", "-C", dir, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--unified=0", "-M", from, to, "--", ...new Set(names.filter(Boolean))]);
			if (err || /^Binary files /m.test(out)) return undefined;
			return out
				.split("\n")
				.filter((l) => (/^[-+]/.test(l) && !/^(---|\+\+\+) /.test(l)) || /^(old|new) mode /.test(l))
				.join("\n");
		};
		const moved = (from, to) => !!from && !!to && from !== to;
		const own = new Set();
		for (const f of files) {
			const { viewed, base, main } = paths.get(f.path);
			const before = await patch(then, oid, base, viewed, viewed ? undefined : f.path);
			const now = await patch(fork, head, main, f.path);
			if (before === undefined || before !== now || moved(base, viewed) !== moved(main, f.path)) own.add(f.path);
		}
		const without = new Map();
		const overlap = new Set();
		if (!own.size || then === fork) return { own, without, overlap };
		const touched = await this.run("git", ["-C", dir, "diff", "--name-only", "--no-renames", then, fork]);
		const byMain = new Set(touched.err ? [] : touched.out.split("\n").filter(Boolean).map(listedPath));
		const merged = new Map();
		const clashing = new Map();
		for (const f of files) {
			const p = paths.get(f.path);
			if (!own.has(f.path) || ![f.path, p.viewed, p.base, p.main].some((name) => byMain.has(name))) continue;
			if (unread || (!p.viewed && !p.head)) {
				overlap.add(f.path);
				continue;
			}
			const copy = Object.fromEntries(Object.entries(p).map(([name, file]) => [name, at[name].get(file)]));
			// Main took it out, so it has nothing to put in; or the pull request
			// had taken it out, so all of it is new to you
			if (!copy.main || (!copy.viewed && copy.base)) continue;
			// Main added it since, so what main has isn't the pull request's
			if (!copy.viewed) {
				merged.set(f.path, { ...copy.main, file: p.main });
				continue;
			}
			// Where one side left it as it was, the other side's is it
			const either = (key) => {
				const was = copy.base && copy.base[key];
				if (copy.main[key] === was || copy.main[key] === copy.viewed[key]) return copy.viewed[key];
				return copy.viewed[key] === was ? copy.main[key] : undefined;
			};
			const file = p.viewed === p.base ? p.main : p.viewed;
			const mode = either("mode") || copy.viewed.mode;
			const blob = either("blob");
			if (blob) merged.set(f.path, { mode, blob, file });
			else if (Object.values(copy).every((entry) => !entry || entry.mode.startsWith("100"))) clashing.set(f.path, { mode, file, blobs: Object.fromEntries(Object.entries(copy).map(([name, entry]) => [name, entry && entry.blob])) });
			else overlap.add(f.path);
		}
		for (const [file, copy] of await this.mergedCopies(clashing)) {
			if (copy.blob) merged.set(file, copy);
			if (!copy.blob || copy.clashes) overlap.add(file);
		}
		for (const [file, copy] of merged) {
			const now = at.head.get(file);
			if (!now || now.blob !== copy.blob || now.mode !== copy.mode || copy.file !== file) continue;
			own.delete(file);
			overlap.delete(file);
			merged.delete(file);
		}
		const tree = merged.size && (await treeOf(dir, [...merged.values()].map((copy) => [copy.file, copy])));
		for (const [file, copy] of merged) {
			const old = copy.file === file ? undefined : copy.file;
			if (!tree) overlap.add(file);
			else without.set(file, { from: tree, old, ...(at.head.has(file) ? { change: old ? "RENAMED" : "MODIFIED" } : {}) });
		}
		return { own, without, overlap };
	}

	// Files both sides changed, merged; each once while its copies stay the
	// same, as a file ticked asks for them all again
	async mergedCopies(clashing) {
		this.copies = this.copies || new Map();
		const keyOf = ({ blobs }) => JSON.stringify(blobs);
		const fresh = [...clashing.values()].filter((copy) => !this.copies.has(keyOf(copy)));
		const found = await mergeCopies(this.owner.dir, fresh.map((copy) => copy.blobs));
		fresh.forEach((copy, i) => this.copies.set(keyOf(copy), found[i] || {}));
		return new Map([...clashing].map(([file, copy]) => [file, { ...copy, ...this.copies.get(keyOf(copy)) }]));
	}

	sinceKey() {
		const viewedAt = this.viewedAt();
		return JSON.stringify([this.key, this.detail.headOid, this.viewedFallback(viewedAt), viewedAt, this.detail.files.map((f) => [f.path, f.viewed, !!f.dismissed])]);
	}

	redraw() {
		this.findFresh();
		this.findSince();
		this.findBinaries();
		this.findGenerated();
		this.findRenames();
		this.findEntries();
		this.findOwners();
		this.updateGeneratedContext();
		this.filesChanged.fire();
		this.decorationsChanged.fire();
		this.describe();
		this.updateFileContext();
		this.updateFilterContext();
		this.changesChanged.fire();
	}

	// Which files have new comments, from the shared last-seen file; true when
	// that changed
	findFresh() {
		const files = (this.pr && this.detail && this.detail.files) || [];
		const data = files.length && this.owner.seen ? this.owner.seen.read() : {};
		const key = this.detail && seenKey(this.owner.repo, this.detail.number);
		const fresh = new Set(files.filter((f) => hasNewComments(f, data, key, this.owner.login)).map((f) => f.path));
		const same = fresh.size === this.fresh.size && [...fresh].every((p) => this.fresh.has(p));
		this.fresh = fresh;
		return !same;
	}

	// Whether there's a pull request here, and its files in this worktree, for
	// the buttons and menus shown on them
	updateFileContext() {
		const has = !!this.pr;
		const changed = has && this.detail && !this.merged ? this.detail.files.filter((f) => f.change !== "DELETED").map((f) => path.join(this.owner.dir, f.path)) : [];
		const key = JSON.stringify([has, changed, this.merged]);
		if (key === this.fileContext) return;
		this.fileContext = key;
		vscode.commands.executeCommand("setContext", "pullRequests.hasCurrent", has);
		vscode.commands.executeCommand("setContext", "pullRequests.changedFiles", changed);
	}

	// Each view's title line, and a line in place of its rows when there are
	// none to show
	describe() {
		const when = this.asking && this.detail ? "refreshing" : this.at ? `updated ${ago(this.at, Date.now())}` : undefined;
		const description = [this.merged && `${this.ended} #${this.pr.number}, read-only`, this.behind && `behind - ${commits(this.behind)}`, when].filter(Boolean).join(" · ") || undefined;
		const since = this.sinceChanges();
		for (const view of [this.filesView]) {
			if (!view) continue;
			view.message = this.message();
			const range = this.rangeChanges();
			const own =
				view === this.filesView
					? [
							range && range.label,
							!range && since && "since you viewed each file",
							!range && since && since.missing.length && `no ${since.missing[0].slice(0, 7)} here, Refresh to fetch it`,
							(range || since) && this.detail && `${this.detail.files.filter((f) => this.changedInRange(f.path)).length} of ${this.detail.files.length} files changed`,
							...this.filtersOn().map((f) => f[0]),
						]
							.filter(Boolean)
							.join(" · ") || undefined
					: undefined;
			view.description = this.pr ? [own, description].filter(Boolean).join(" · ") || undefined : undefined;
		}
	}

	// While gh isn't signed in there's no line, so the views' Sign in and
	// Retry links show in its place
	message() {
		if (!this.owner.repo) return this.owner.noRepoMessage("pull request") || undefined;
		if (!this.detail && (this.owner.signedOut || signedOut(this.error))) return undefined;
		if (this.owner.at && !this.pr) return "No pull request for this branch";
		if (!this.owner.at && this.owner.error) return `Couldn't ask GitHub: ${this.owner.error}`;
		if (this.pr && !this.detail && this.error && !this.asking) return `Couldn't ask GitHub: ${this.error}`;
		if (!this.pr || !this.detail || !this.detail.files.length) return undefined;
		const gone = this.headGoneMessage();
		if (gone) return gone;
		const since = this.sinceLastViewed && !this.merged && this.since;
		if (this.range && this.range.problem) return this.range.problem;
		if (since && since.problem === "missing") return `This worktree doesn't have ${since.oid.slice(0, 7)}, the pull request's head. Refresh to fetch it, or show changes from all commits.`;
		const { files, unlisted } = this.detail;
		if (this.shownFiles().length) return unlisted ? `GitHub lists ${files.length.toLocaleString("en")} of this pull request's ${(files.length + unlisted).toLocaleString("en")} files. The other ${unlisted.toLocaleString("en")} aren't shown here.` : undefined;
		// Every filter that's on named, as together they can leave nothing
		const on = this.filtersOn().map((f) => f[1]);
		if (!on.length) return undefined;
		return `No file is left with ${on.length === 1 ? "the filter" : "the filters"} ${and(on)} on. Filter Files turns ${on.length === 1 ? "it" : "them"} off.`;
	}

	// The filters that are on: what the Files title says of each, and its name
	filtersOn() {
		return [
			this.nameFilter && [`matching "${this.nameFilter}"`, `name "${this.nameFilter}"`],
			this.hideViewed && !this.merged && ["not yet viewed", "Not Yet Viewed"],
			this.onlyCommented && ["with comments", "Has Comments"],
			this.hideRenamed && ["renames hidden", "Hide Renamed Files"],
			this.ownedOnly() && ["yours", "Only Files I Own"],
		].filter(Boolean);
	}

	// The files the filters that are on leave in; every file stays, whichever
	// commits are shown
	shownFiles() {
		const named = fileFilter(this.nameFilter);
		const owned = this.ownedOnly();
		return this.listedFiles().filter(
			(f) =>
				!(this.hideViewed && !this.merged && f.viewed) &&
				!(this.onlyCommented && !this.commented(f)) &&
				!(this.hideRenamed && this.onlyMoved(f)) &&
				!(named && !named(f.path)) &&
				!(owned && !this.mine(f.path)),
		);
	}

	// Whether the commits shown change the file: always, while all commits
	// are shown
	changedInRange(filePath) {
		const range = this.rangeChanges();
		if (range) return range.files.has(filePath);
		const since = this.sinceChanges();
		return since ? since.files.has(filePath) : true;
	}

	// The base's CODEOWNERS, read from git once per base commit: the first of
	// GitHub's three places that the base has, at its commit or else at
	// origin's branch; the views drawn again once it's read
	async findOwners() {
		if (!this.pr || !this.detail) return;
		const { base, baseOid } = this.detail;
		const key = `${this.key}:${baseOid}`;
		if (this.owners && this.owners.key === key) return;
		if (this.ownersAsked === key) return;
		this.ownersAsked = key;
		let rules = [];
		find: for (const ref of [baseOid, base && `origin/${base}`].filter(Boolean))
			for (const place of codeOwners.LOCATIONS) {
				const { err, out } = await this.run("git", ["-C", this.owner.dir, "show", `${ref}:${place}`]);
				if (!err) {
					rules = codeOwners.parse(out);
					break find;
				}
			}
		if (this.ownersAsked !== key) return;
		this.owners = { key, rules };
		vscode.commands.executeCommand("setContext", OWNERS_KEY, rules.length > 0);
		this.updateFilterContext();
		this.filesChanged.fire();
		this.describe();
	}

	// The CODEOWNERS rules of the pull request shown, none while they aren't read
	ownerRules() {
		const key = this.detail && `${this.key}:${this.detail.baseOid}`;
		return this.owners && this.owners.key === key ? this.owners.rules : [];
	}

	// A file's owners by the base's CODEOWNERS
	ownersOf(filePath) {
		return codeOwners.ownersFor(this.ownerRules(), filePath);
	}

	// CODEOWNERS names you, not a team you're in, an owner of the file
	mine(filePath) {
		return codeOwners.ownedBy(this.ownersOf(filePath), this.owner.login);
	}

	// Only Files I Own, while it's on and the base has a CODEOWNERS
	ownedOnly() {
		return this.onlyOwned && this.ownerRules().length > 0;
	}

	// The Files title's funnel: one list of the filters, each with a box,
	// applied on Enter. By Name ticked opens the name box; unticked, it clears
	// the name. Clear All Filters ticked turns every filter off.
	async filterMenu() {
		const items = [
			{ label: "$(search) By Name…", description: this.nameFilter ? `"${this.nameFilter}"` : "", picked: !!this.nameFilter, pick: "name" },
			!this.merged && { label: "Not Yet Viewed", description: "leaves out the files you've marked viewed", picked: this.hideViewed, pick: HIDE_VIEWED_KEY },
			{ label: "Has Comments", description: "files with unresolved threads or new comments", picked: this.onlyCommented, pick: COMMENTED_KEY },
			{ label: "Hide Renamed Files", description: "leaves out the files moved with no line changed", picked: this.hideRenamed, pick: HIDE_RENAMED_KEY },
			this.ownerRules().length > 0 && { label: "Only Files I Own", description: "files CODEOWNERS names you an owner of", picked: this.onlyOwned, pick: OWNED_KEY },
			this.filtersOn().length && { label: "$(clear-all) Clear All Filters", picked: false, pick: "clear" },
		].filter(Boolean);
		const key = this.key;
		const picked = await vscode.window.showQuickPick(items, { title: "Filter Files", placeHolder: "Tick the filters to turn on, then press Enter", canPickMany: true });
		if (!picked || key !== this.key) return;
		const on = new Set(picked.map((i) => i.pick));
		if (on.has("clear")) return this.clearFilters();
		const now = { [HIDE_VIEWED_KEY]: this.hideViewed, [COMMENTED_KEY]: this.onlyCommented, [HIDE_RENAMED_KEY]: this.hideRenamed, [OWNED_KEY]: this.onlyOwned };
		for (const item of items) if (item.pick in now && now[item.pick] !== on.has(item.pick)) await this.setFilesOption(item.pick, on.has(item.pick));
		if (!on.has("name")) return this.setNameFilter("");
		if (!this.nameFilter) return this.filterFiles();
	}

	async clearFilters() {
		this.setNameFilter("");
		for (const key of [HIDE_VIEWED_KEY, COMMENTED_KEY, HIDE_RENAMED_KEY, OWNED_KEY]) await this.setFilesOption(key, false);
	}

	// Whether any filter is on, for the funnel's colour
	updateFilterContext() {
		const on = this.filtersOn().length > 0;
		if (on === this.filtered) return;
		this.filtered = on;
		vscode.commands.executeCommand("setContext", FILTER_KEY, on);
	}

	// Filter Files by Name: a box whose text narrows the list as you type;
	// Enter keeps it, Escape puts back what it was
	filterFiles() {
		const before = this.nameFilter;
		const box = vscode.window.createInputBox();
		box.title = "Filter Files";
		box.placeholder = "A name, a path or a glob such as *.md or docs/**; several split by spaces, a name with spaces in quotes";
		box.value = before;
		let kept = false;
		box.onDidChangeValue((value) => this.setNameFilter(value.trim()));
		box.onDidAccept(() => {
			kept = true;
			this.setNameFilter((box.value || "").trim());
			box.hide();
		});
		box.onDidHide(() => {
			if (!kept) this.setNameFilter(before);
			box.dispose();
		});
		box.show();
		return box;
	}

	setNameFilter(text) {
		if (text === this.nameFilter) return;
		this.nameFilter = text;
		this.updateFilterContext();
		this.filesChanged.fire();
		this.describe();
	}

	// Rows are grey bars until there's anything to show, never an empty view;
	// while gh isn't signed in the view is left empty, for its Sign in and
	// Retry links to show
	get waiting() {
		return !this.detail && !this.message() && !this.owner.signedOut && !signedOut(this.error);
	}

	// The Files view's rows: a folder tree, or one list by path, with the
	// files the filters leave in
	fileChildren(node) {
		if (node) return node.children;
		if (this.waiting) return skeletonRows();
		if (!this.pr || !this.detail) return [];
		const files = this.shownFiles();
		if (!this.asList) return this.indexRows(fileTree(files));
		return this.indexRows([...files].sort((a, b) => a.path.localeCompare(b.path)).map((file) => ({ kind: "file", name: path.posix.basename(file.path), path: file.path, file, listed: true })));
	}

	// The rows last drawn, each file's row by its path and each row's folder,
	// which revealing a row needs
	indexRows(rows) {
		const parents = new Map();
		const byPath = new Map();
		const walk = (list, parent) => {
			for (const row of list) {
				if (parent) parents.set(row, parent);
				if (row.kind === "file") byPath.set(row.path, row);
				else if (row.children) walk(row.children, row);
			}
		};
		walk(rows);
		this.rowParents = parents;
		this.rowsByPath = byPath;
		return rows;
	}

	// The file's row selected in Files, while Files shows; focus moves to it
	// only when asked, as Cmd+E from the list keeps it there
	async revealFile(filePath, focus = false) {
		if (!this.filesView || !this.filesView.visible) return;
		const row = this.rowsByPath && this.rowsByPath.get(filePath);
		if (!row) return;
		try {
			await this.filesView.reveal(row, { select: true, focus, expand: true });
		} catch {}
	}

	// Cmd+E and Cmd+Q: the file after or before the one in front, or the row
	// selected in Files when the list has focus, in the order Files lists
	// them with its filters on; folders, and files the commits shown don't
	// change, are passed over. A file the filters leave out counts at its
	// place among all the files. Nothing at either end.
	async stepFile(step, { fromList = false, from } = {}) {
		if (!this.detail || !this.pr) return;
		const reached = this.reachedFiles();
		const order = filesInOrder(this.listedFiles(), this.asList);
		const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
		if (!fromList && isRenderedPage(tab && tab.input)) await this.findPageFile();
		const selected = fromList && this.filesView && this.filesView.selection && this.filesView.selection[0];
		let at;
		if (selected && selected.kind === "folder") {
			const first = filesUnder(selected)[0];
			at = order.findIndex((f) => f.path === (first && first.path)) - 0.5;
		} else {
			const current = from || (selected ? selected.path : this.activeFile() || this.lastOpened);
			const index = order.findIndex((f) => f.path === current);
			at = index < 0 ? (step > 0 ? -1 : order.length) : index;
		}
		const candidates = order.map((f, i) => [f, i]).filter(([f, i]) => reached(f) && (step > 0 ? i > at : i < at));
		const next = step > 0 ? candidates[0] : candidates.at(-1);
		if (next) return this.openFile(next[0].path, { preserveFocus: fromList, asFile: !!this.fileViews.inFront() });
		if (this.rangeChanges() || this.sinceChanges()) vscode.window.setStatusBarMessage(step > 0 ? "No more changed files in these commits" : "No earlier changed files in these commits", 3000);
	}

	// The files Cmd+E, Cmd+Q and Cmd+Enter move between: the ones Files
	// lists with its filters on, that the commits shown change
	reachedFiles() {
		const shown = new Set(this.fileChildren().flatMap(filesUnder).map((f) => f.path));
		return (f) => shown.has(f.path) && this.changedInRange(f.path);
	}

	// A file's change in the commits shown, when that's not its whole change
	partOf(filePath) {
		const range = this.rangeChanges();
		const since = !range && this.sinceChanges();
		const part = (range || since) && (range || since).files.get(filePath);
		return part && (range || part.from) ? part : undefined;
	}

	// What changed since you viewed each file, while Since You Viewed Each File is on
	// and git could say
	sinceChanges() {
		if (!this.sinceLastViewed || this.merged || !this.detail || !this.since || !this.since.files) return undefined;
		// The key reads every file, so the rows drawn together share one
		if (this.keyNow === undefined) {
			this.keyNow = this.sinceKey();
			queueMicrotask(() => (this.keyNow = undefined));
		}
		return this.since.key === this.keyNow ? this.since : undefined;
	}

	// A file kept in Git LFS, of which git has only a pointer
	inLfs(filePath) {
		return !!(this.binaries && this.binaries.key === this.binaryKey() && this.binaries.lfs && this.binaries.lfs.has(filePath));
	}

	// Its size on each side it has, in words
	async lfsSizes(file, part) {
		const { fork, renames } = await this.headBase();
		const { change } = part || file;
		const sides = part ? [`${part.from}:${part.old}`, `${part.to}:${part.at}`] : [`${fork}:${renames.get(file.path) || file.path}`, `${this.detail.headOid}:${file.path}`];
		const wanted = [change !== "ADDED" && sides[0], change !== "DELETED" && sides[1]].filter(Boolean);
		const sizes = await Promise.all(
			wanted.map(async (side) => {
				const { out } = await gitBytes(this.owner.dir, ["cat-file", "blob", side]);
				const kept = imageView.pointerSize(out);
				return imageView.sizeText(kept === undefined ? out.length : kept);
			}),
		);
		return sizes.join(" → ");
	}

	isBinary(filePath) {
		return !!(this.binaries && this.binaries.key === this.binaryKey() && this.binaries.paths.has(filePath));
	}

	// One ask of git at a time for a base and head: a file opened while one
	// goes on waits for its answer
	once(name, key, find) {
		const going = this.going.get(name);
		if (going && going.key === key) return going.done;
		const ask = { key };
		ask.done = find().finally(() => this.going.get(name) === ask && this.going.delete(name));
		this.going.set(name, ask);
		return ask.done;
	}

	binaryKey() {
		return this.detail ? `${this.key}:${this.detail.baseOid}:${this.detail.headOid}:${this.pulls}` : "";
	}

	// A file of this base and head, for a diff loaded once to stay loaded
	heldKey(filePath) {
		return this.detail ? `${this.key}:${this.detail.baseOid}:${this.detail.headOid}:${filePath}` : "";
	}

	// The worktree's commit may have moved, by a commit made here: git asked
	// again of the files when it has
	async headMoved(first = false) {
		if (!this.owner.dir) return;
		const head = (await this.run("git", ["-C", this.owner.dir, "rev-parse", "HEAD"])).out.trim();
		if (!head || head === this.localHead) return;
		this.localHead = head;
		if (first || !this.pr) return;
		this.pulls++;
		this.redraw();
	}

	// Each renamed file's old path, from git diff -M, as GitHub's list shows
	// it; asked once per base and head, then the rows drawn again
	async findRenames() {
		if (!this.detail || !this.pr || !this.detail.files.some((f) => f.change === "RENAMED")) return;
		const key = this.binaryKey();
		if ((this.renamed && this.renamed.key === key) || this.findingRenames === key) return;
		this.findingRenames = key;
		try {
			const { renames } = await this.headBase();
			if (key !== this.binaryKey()) return;
			this.renamed = { key, renames };
			if (renames.size) this.filesChanged.fire();
		} finally {
			if (this.findingRenames === key) this.findingRenames = undefined;
		}
	}

	// Each file's modes and content on both sides, from git, asked once per
	// base and head, then the rows drawn again
	findEntries() {
		if (!this.detail || !this.pr) return undefined;
		const key = this.binaryKey();
		if (this.entries && this.entries.key === key) return undefined;
		const { baseOid, headOid } = this.detail;
		return this.once("entries", key, async () => {
			const { fork } = await this.base();
			// The head as GitHub has it, as a worktree behind it lacks its changes
			let files = baseOid && headOid && (await this.rawDiff([`${baseOid}...${headOid}`]));
			if (!files && fork) files = await this.rawDiff([fork, this.merged ? headOid : "HEAD"]);
			if (key !== this.binaryKey()) return;
			this.entries = { key, files: files || undefined };
			this.filesChanged.fire();
		});
	}

	// Each file's added and removed lines between two commits, and whether
	// git counts it as binary, by its path; empty when git can't say
	async linesBetween(from, to, paths = []) {
		const { err, out } = await this.run("git", ["--literal-pathspecs", "-C", this.owner.dir, "diff", "--numstat", "-z", "-M", from, to, "--", ...paths]);
		const files = new Map();
		const parts = err ? [] : String(out || "").split("\0");
		for (let i = 0; i < parts.length; i++) {
			const [, added, removed, name] = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(parts[i]) || [];
			// A moved file's two names follow its counts
			if (added !== undefined) files.set(name || parts[(i += 2)], { additions: Number(added) || 0, deletions: Number(removed) || 0, binary: added === "-" });
		}
		return files;
	}

	// git's raw diff of two commits, each file's entry by its path; undefined
	// when git hasn't them or finds no change at all
	async rawDiff(range, paths = []) {
		const { err, out } = await this.run("git", ["--literal-pathspecs", "-C", this.owner.dir, "diff", "--raw", "-z", "--no-abbrev", "-M", ...range, "--", ...paths]);
		const files = err ? undefined : rawEntries(out);
		return files && files.size ? files : undefined;
	}

	// Whether a file is a symlink or submodule on every side it has, so its
	// name says nothing of what's in it
	onlyKept(file) {
		const files = this.entries && this.entries.key === this.binaryKey() && this.entries.files;
		const entry = this.partOf(file.path) || (files && files.get(file.path));
		const modes = entry && entry.oldMode ? [entry.oldMode, entry.newMode].filter((mode) => !/^0+$/.test(mode)) : [];
		return modes.length > 0 && modes.every((mode) => mode.startsWith("12") || mode.startsWith("16"));
	}

	// A file's entry in the pull request's whole change
	entryOf(file) {
		if (file.change === "ADDED" || file.change === "DELETED") return undefined;
		const files = this.entries && this.entries.key === this.binaryKey() && this.entries.files;
		return files ? files.get(file.path) : undefined;
	}

	// A file's entry in the change it opens to: the commits compared's, since
	// you viewed it, or the whole change
	async shownEntry(file, whole = false) {
		const range = !whole && this.rangeChanges();
		if (range) return range.files.get(file.path);
		const since = !whole && this.sinceChanges();
		const change = since && since.files.get(file.path);
		if (change && change.from) {
			const files = await this.rawDiff([change.from, since.head], [...new Set([change.old || file.path, file.path])]);
			return files && files.get(file.path);
		}
		await this.findEntries();
		return this.entryOf(file);
	}

	// A changed file GitHub gives no changed lines for, as it does for a diff
	// too big for it to work out. One whose permissions alone change has none
	// either, so it isn't called large until git has said which it is
	uncounted(file) {
		if (file.additions || file.deletions || this.onlyEncoding(file)) return false;
		const entry = this.entryOf(file);
		// One moved and edited counts only when git knows it was edited
		if (file.change === "RENAMED") return onBothSides(entry) && !sameContent(entry);
		if (file.change !== "MODIFIED" || !this.entries || this.entries.key !== this.binaryKey()) return false;
		return !sameContent(entry);
	}

	// A file moved with nothing else changed, its permissions included
	onlyMoved(file) {
		if (file.change !== "RENAMED" || file.additions || file.deletions) return false;
		const entry = this.entryOf(file);
		return !onBothSides(entry) || movedOnly(entry);
	}

	oldPathOf(filePath) {
		return this.renamed && this.renamed.key === this.binaryKey() ? this.renamed.renames.get(filePath) : undefined;
	}

	// Which files git counts as binary, from git diff --numstat, which shows
	// "-" for their lines; asked once per base and head, then the rows drawn again
	findBinaries() {
		if (!this.detail || !this.pr) return undefined;
		const key = this.binaryKey();
		this.useCounts();
		if (this.binaries && this.binaries.key === key && !this.going.has("binaries")) return undefined;
		return this.once("binaries", key, async () => {
			const { fork, head } = await this.headBase();
			const { err, out } = fork ? await this.run("git", ["-C", this.owner.dir, "diff", "--numstat", "--no-renames", fork, head]) : { err: "no base" };
			if (key !== this.binaryKey()) return;
			const paths = new Set(err ? [] : out.split("\n").filter((l) => l.startsWith("-\t-\t")).map((l) => listedPath(l.slice(4))));
			// A UTF-16 text file git calls binary, by the first bytes of either side
			const utf16 = new Set();
			await Promise.all(
				[...paths].map(async (p) => {
					for (const side of [`${head}:${p}`, `${fork}:${p}`]) {
						const { out: start } = await gitBytes(this.owner.dir, ["cat-file", "blob", side], 2);
						if (start.length < 2) continue;
						if (utf16Mark(start)) utf16.add(p);
					}
				}),
			);
			// Those .gitattributes keeps in Git LFS, which git has only a pointer to
			const attributes = await this.run("git", ["-C", this.owner.dir, "check-attr", "-z", "filter", "--", ...this.detail.files.map((f) => f.path)]);
			const fields = attributes.err ? [] : String(attributes.out || "").split("\0");
			const lfs = new Set(fields.filter((name, i) => i % 3 === 0 && fields[i + 1] === "filter" && fields[i + 2] === "lfs"));
			if (key !== this.binaryKey()) return;
			for (const p of utf16) paths.delete(p);
			this.binaries = { key, paths, utf16, lfs };
			const counts = await this.countLines(utf16, fork, head);
			if (key !== this.binaryKey()) return;
			this.binaries.counts = counts;
			this.useCounts();
			const endings = fork ? await this.findEndings(err ? "" : out, paths, fork, head) : new Map();
			if (key !== this.binaryKey()) return;
			this.endings = { key, files: endings };
			const whitespace = fork ? await this.findWhitespace(err ? "" : out, paths, fork, head) : new Set();
			if (key !== this.binaryKey()) return;
			this.whitespace = { key, paths: whitespace };
			if (whitespace.size || paths.size || utf16.size || lfs.size || endings.size) this.filesChanged.fire();
			if (endings.size) this.markEndings();
		});
	}

	// The files whose line endings change, from git diff --numstat counting
	// the same files again with a carriage return at a line's end ignored:
	// a file it counts differently has a line whose ending changed. Only
	// those files' two sides are read, to say which lines and whether that
	// is the whole change
	async findEndings(numstat, binaries, fork, head) {
		const counted = (text) => {
			const counts = new Map();
			for (const line of String(text || "").split("\n")) {
				const [added, removed, ...name] = line.split("\t");
				if (name.length && added !== "-") counts.set(listedPath(name.join("\t")), `${added}\t${removed}`);
			}
			return counts;
		};
		const all = counted(numstat);
		if (!all.size) return new Map();
		const { err, out } = await this.run("git", ["-C", this.owner.dir, "diff", "--numstat", "--no-renames", "--ignore-cr-at-eol", fork, head]);
		if (err) return new Map();
		const ignored = counted(out);
		const { renames } = await this.headBase();
		const files = new Map(this.detail.files.map((f) => [f.path, f]));
		const found = new Map();
		const both = (p) => files.has(p) && files.get(p).change !== "ADDED" && files.get(p).change !== "DELETED";
		await Promise.all(
			[...all]
				// git counts a moved file as a new one here, so it's read to see
				.filter(([p, counts]) => !binaries.has(p) && both(p) && (ignored.get(p) !== counts || (renames.has(p) && files.get(p).deletions > 0)))
				.map(async ([p]) => {
					const side = async (spec) => textOf((await gitBytes(this.owner.dir, ["cat-file", "blob", spec])).out);
					const [before, after] = await Promise.all([side(`${fork}:${renames.get(p) || p}`), side(`${head}:${p}`)]);
					const change = endingChanges(before, after);
					if (change.lines.length) found.set(p, change);
				}),
		);
		return found;
	}

	// The files whose lines change only in the spaces at their start or end:
	// of those git counts no change in with whitespace left out, the ones
	// whose two sides' lines are the same trimmed
	async findWhitespace(numstat, binaries, fork, head) {
		const counted = (text) => new Map(String(text || "").split("\n").map((line) => line.split("\t")).filter((parts) => parts.length > 2).map(([added, removed, ...name]) => [listedPath(name.join("\t")), Number(added) + Number(removed)]));
		const files = new Map(this.detail.files.map((f) => [f.path, f]));
		const all = [...counted(numstat)].filter(([p, lines]) => lines > 0 && !binaries.has(p) && files.has(p) && files.get(p).change === "MODIFIED");
		if (!all.length) return new Set();
		const { err, out } = await this.run("git", ["-C", this.owner.dir, "diff", "--numstat", "--no-renames", "--ignore-all-space", fork, head]);
		if (err) return new Set();
		const left = counted(out);
		const found = new Set();
		const maybe = all.map(([p]) => p).filter((p) => !left.get(p) && !(this.endingsOf(p) || {}).only);
		for (let i = 0; i < maybe.length; i += READ_AT_ONCE)
			await Promise.all(
				maybe.slice(i, i + READ_AT_ONCE).map(async (p) => {
					const [before, after] = await Promise.all([fork, head].map(async (ref) => textOf((await gitBytes(this.owner.dir, ["cat-file", "blob", `${ref}:${p}`])).out)));
					if (before !== after && sameTrimmed(before, after)) found.add(p);
				}),
			);
		return found;
	}

	// Whether the file's lines change only in spaces VS Code's diff leaves out
	onlyWhitespace(filePath) {
		return !!(this.whitespace && this.whitespace.key === this.binaryKey() && this.whitespace.paths.has(filePath)) && diffHidesWhitespace();
	}

	// A UTF-16 file whose text is the same on both sides
	onlyEncoding(file) {
		return !!(this.binaries && this.binaries.key === this.binaryKey() && this.binaries.utf16 && this.binaries.utf16.has(file.path)) && file.change === "MODIFIED" && !file.additions && !file.deletions;
	}

	// The part of a file's change the commits shown open it at, with its own
	// lines added and taken out: { from, to, old, at, additions, deletions,
	// binary }, old and at being its path at each end. Undefined for the pull
	// request's whole change
	async partShown(file, whole = false) {
		if (whole || this.merged) return undefined;
		const range = this.rangeChanges();
		const since = this.sinceChanges();
		const change = (range || since) && (range || since).files.get(file.path);
		if (!change || (!range && !change.from)) return undefined;
		const at = change.at || file.path;
		const part = { from: range ? range.from : change.from, to: range ? range.to : since.head, old: change.old || at, at, change: change.change, additions: 0, deletions: 0, binary: false };
		const { out } = await this.run("git", ["--literal-pathspecs", "-C", this.owner.dir, "diff", "--numstat", "-M", part.from, part.to, "--", ...new Set([part.old, part.at])]);
		for (const line of String(out || "").split("\n").filter(Boolean)) {
			const [added, removed] = line.split("\t");
			if (added === "-") part.binary = !(this.binaries && this.binaries.utf16 && this.binaries.utf16.has(file.path));
			part.additions += Number(added) || 0;
			part.deletions += Number(removed) || 0;
		}
		return part;
	}

	// A change VS Code's diff shows as two copies alike, its whole change in
	// line endings, encoding or the spaces at lines' ends: { weight, ... },
	// read from its two sides
	async quietChange(file, part) {
		const { change } = part || file;
		if (change !== "MODIFIED" && change !== "RENAMED") return undefined;
		const { fork, renames } = await this.headBase();
		const sides = part ? [`${part.from}:${part.old}`, `${part.to}:${part.at}`] : [`${fork}:${renames.get(file.path) || file.path}`, `${this.detail.headOid}:${file.path}`];
		const [a, b] = await Promise.all(sides.map((side) => gitBytes(this.owner.dir, ["cat-file", "blob", side])));
		if (a.err || b.err || a.out.equals(b.out)) return undefined;
		const [before, after] = [textOf(a.out), textOf(b.out)];
		if (before === after) return { weight: "encoding", from: encodingOf(a.out), to: encodingOf(b.out) };
		const [was, now] = [linesOf(before).lines, linesOf(after).lines];
		if (was.length === now.length && was.every((line, i) => line === now[i])) return { weight: "endings", endings: endingChanges(before, after) };
		return diffHidesWhitespace() && sameTrimmed(before, after) ? { weight: "whitespace" } : undefined;
	}

	// A file whose line endings change: which lines, and whether that is all
	// that changes, for the base and head shown
	endingsOf(filePath) {
		return this.endings && this.endings.key === this.binaryKey() ? this.endings.files.get(filePath) : undefined;
	}

	// Each line whose ending changed, marked at its end on both sides of a
	// diff in view: the old ending on the old side and the new on the new,
	// as VS Code reads a file with one line ending throughout and shows
	// these lines as unchanged
	async markEndings() {
		if (!this.endings || !this.endings.files.size || !this.detail) return;
		const forks = [(await this.base()).fork, (await this.headBase()).fork];
		const dir = this.owner.dir;
		const sideOf = (uri) => {
			if (!uri) return undefined;
			if (uri.scheme === SCHEME) {
				try {
					const { ref, file } = JSON.parse(uri.query);
					if (forks.includes(ref)) return { file, old: true };
					if (ref === this.detail.headOid) return { file, old: false };
				} catch {}
				return undefined;
			}
			if (uri.scheme === "file" && uri.fsPath.startsWith(dir + path.sep)) return { file: path.relative(dir, uri.fsPath).split(path.sep).join("/"), old: false };
			return undefined;
		};
		const sides = (vscode.window.visibleTextEditors || []).map((editor) => ({ editor, side: sideOf(editor.document && editor.document.uri) }));
		const withOld = new Set(sides.filter((s) => s.side && s.side.old).map((s) => s.side.file));
		for (const { editor, side } of sides) {
			const change = side && this.endingsOf(side.file);
			// The new side alone is a file opened on its own, not a diff
			if (!change || (!side.old && !withOld.has(side.file))) continue;
			editor.setDecorations(
				side.old ? this.endingTypes.old : this.endingTypes.now,
				change.lines.map(([oldLine, newLine, oldEnding, newEnding]) => {
					const line = side.old ? oldLine : newLine;
					return { range: new vscode.Range(line, 0, line, 0), renderOptions: { after: { contentText: ` ↵ ${side.old ? oldEnding : newEnding}` } } };
				}),
			);
		}
	}

	// The UTF-16 files' counts given to GitHub's list of the files, which it
	// gives none of, each time it lists them
	useCounts() {
		if (!this.binaries || this.binaries.key !== this.binaryKey() || !this.binaries.counts) return;
		for (const file of this.detail.files) if (!file.additions && !file.deletions) Object.assign(file, this.binaries.counts.get(file.path));
	}

	// A UTF-16 file's added and removed lines, from its two sides read as
	// text, when GitHub gave it none
	async countLines(paths, fork, head) {
		const uncountedFiles = this.detail.files.filter((f) => paths.has(f.path) && !f.additions && !f.deletions);
		return Promise.all(
			uncountedFiles.map(async (file) => {
				const side = async (ref) => (ref ? textOf((await gitBytes(this.owner.dir, ["cat-file", "blob", `${ref}:${file.path}`])).out) : "");
				const [before, after] = await Promise.all([side(file.change !== "ADDED" && fork), side(file.change !== "DELETED" && head)]);
				return [file.path, lineCounts(before, after)];
			}),
		).then((counts) => new Map(counts));
	}

	// Which files GitHub counts as generated: linguist-generated in the
	// .gitattributes at the pull request's head, or this worktree's when the
	// head isn't here, and otherwise Linguist's own rules, by path and then by
	// the text at the head; asked once per base and head, then the rows drawn
	// again
	findGenerated() {
		if (!this.detail || !this.pr) return undefined;
		const key = this.binaryKey();
		if (this.generated && this.generated.key === key && !this.going.has("generated")) return undefined;
		return this.once("generated", key, async () => {
			const paths = this.detail.files.map((f) => f.path);
			const ask = (source) => this.run("git", ["-C", this.owner.dir, "check-attr", "-z", ...(source ? ["--source", source] : []), "linguist-generated", "--", ...paths]);
			let answer = await ask(this.detail.headOid);
			if (answer.err && !this.merged) answer = await ask();
			if (key !== this.binaryKey()) return;
			const said = answer.err ? new Map() : generatedAttributes(answer.out);
			const found = new Set(paths.filter((p) => (said.has(p) ? said.get(p) : linguist.generatedByPath(p))));
			this.generated = { key, paths: found, said };
			this.updateGeneratedContext();
			if (found.size) this.filesChanged.fire();
			// Linguist's rules that read the file's text, at the head
			const head = this.detail.headOid;
			const removed = new Set(this.detail.files.filter((f) => f.change === "DELETED").map((f) => f.path));
			const unread = paths.filter((p) => !said.has(p) && !found.has(p) && !removed.has(p) && linguist.needsContent(p));
			let more = false;
			for (let i = 0; head && i < unread.length; i += READ_AT_ONCE) {
				const batch = unread.slice(i, i + READ_AT_ONCE);
				const texts = await Promise.all(batch.map((p) => this.run("git", ["-C", this.owner.dir, "show", "--no-textconv", `${head}:${p}`])));
				if (key !== this.binaryKey()) return;
				batch.forEach((p, j) => {
					if (texts[j].err || !linguist.generated(p, texts[j].out)) return;
					found.add(p);
					more = true;
				});
			}
			if (!more) return;
			this.updateGeneratedContext();
			this.filesChanged.fire();
		});
	}

	isGenerated(filePath) {
		return !!(this.generated && this.generated.key === this.binaryKey() && this.generated.paths.has(filePath));
	}

	// Whether a generated file is left to mark viewed, for the Command
	// Palette's Mark Generated Files as Viewed; a held-back file's page shown
	// again with its viewed mark and the count left
	updateGeneratedContext() {
		if (this.notePanel && this.notePanel.held) this.drawHeld(this.notePanel);
		const left = !!this.detail && !!this.pr && !this.merged && this.detail.files.some((f) => !f.viewed && this.isGenerated(f.path));
		if (left === this.generatedLeft) return;
		this.generatedLeft = left;
		vscode.commands.executeCommand("setContext", GENERATED_KEY, left);
	}

	// Every generated file marked viewed in one go
	async markGeneratedViewed() {
		await this.findGenerated();
		if (!this.detail || this.merged) return;
		return this.setViewed(this.detail.files.filter((f) => !f.viewed && this.isGenerated(f.path)).map((f) => f.path), true);
	}

	// A binary file, a generated one, or one with a large change, is held back
	// as GitHub collapses them: a page in place of its diff says why, with Load
	// Diff (which then opens it, and from then on without the page), Open File
	// for a binary one, Mark Viewed, and for a generated one Mark All Generated
	// Files as Viewed. True when the diff should open.
	// A file moved, or whose permissions change, with nothing else changed has
	// a page saying so, and no diff.
	async askHeavy(file, preserveFocus = false, entry = undefined, whole = false) {
		if (sameContent(entry) && !(await this.editedHere(file))) {
			this.showHeld(file, modeOnly(entry) ? "mode" : "moved", preserveFocus, { entry });
			return false;
		}
		await this.findBinaries();
		if (this.inLfs(file.path)) {
			const part = await this.partShown(file, whole);
			this.showHeld(file, "lfs", preserveFocus, { entry, sizes: await this.lfsSizes(file, part) });
			return false;
		}
		if (this.loadedHeavy.has(this.heldKey(file.path))) return true;
		await this.findGenerated();
		const bytes = await this.bytesOf(file);
		await this.findEntries();
		const part = await this.partShown(file, whole);
		const counted = part ? { ...file, additions: part.additions, deletions: part.deletions } : file;
		const uncounted = !part && this.uncounted(file);
		const endings = !part && this.endingsOf(file.path);
		let weight = heavy(counted, part ? part.binary : this.isBinary(file.path), bytes, this.isGenerated(file.path), uncounted);
		const quiet = weight ? undefined : endings && endings.only ? { weight: "endings", endings } : await this.quietChange(file, part);
		weight = weight || (quiet && quiet.weight);
		if (!weight) return true;
		this.showHeld(file, weight, preserveFocus, { large: !part && isLarge(file, bytes, uncounted), bytes, entry, quiet, lines: counted.additions + counted.deletions });
		return false;
	}

	// Whether this worktree's copy differs from the pull request's head, so
	// its diff has something to show though the pull request's doesn't
	async editedHere(file) {
		const local = path.join(this.owner.dir, file.path);
		if (this.merged || this.behind || this.rangeChanges() || this.sinceChanges() || keptByGit(local)) return false;
		const [here, head] = await Promise.all([
			this.run("git", ["-C", this.owner.dir, "hash-object", "--", local]),
			this.run("git", ["-C", this.owner.dir, "rev-parse", "--verify", "--quiet", `${this.detail.headOid}:${file.path}`]),
		]);
		return !here.err && !head.err && !!here.out.trim() && !!head.out.trim() && here.out.trim() !== head.out.trim();
	}

	// The size of a file in the worktree, or 0 when it isn't there
	async bytesOf(file) {
		let local = 0;
		if (file.change !== "DELETED")
			try {
				local = (await vscode.workspace.fs.stat(vscode.Uri.file(path.join(this.owner.dir, file.path)))).size || 0;
			} catch {}
		return Math.max(local, ...(await this.sideBytes(file)));
	}

	// The size of each side of a file's diff, from git without reading
	// either: its old side at the base and its new side at the head
	async sideBytes(file) {
		const { fork, renames } = await this.headBase();
		const sides = [file.change !== "ADDED" && fork && `${fork}:${renames.get(file.path) || file.path}`, file.change !== "DELETED" && this.detail.headOid && `${this.detail.headOid}:${file.path}`].filter(Boolean);
		return Promise.all(sides.map(async (side) => Number((await this.run("git", ["-C", this.owner.dir, "cat-file", "-s", side])).out.trim()) || 0));
	}

	// Whether a held-back file's diff, once loaded, opens as the file in the
	// worktree with its changes drawn on it: a large one's does, as VS Code's
	// diff takes seconds to show it
	async loadsAsFile(file) {
		return file.change === "MODIFIED" && !this.isBinary(file.path) && this.loadedHeavy.has(this.heldKey(file.path)) && isLarge(file, await this.bytesOf(file), this.uncounted(file));
	}

	// Load Diff on a held-back file's page: its diff in the page's place, and
	// from then on without the page
	loadHeld(filePath) {
		this.loadedHeavy.add(this.heldKey(filePath));
		return this.openFile(filePath);
	}

	// Open File on a held-back binary file's page: the file itself, an image
	// in VS Code's image preview
	openHeldFile(filePath) {
		const local = vscode.Uri.file(path.join(this.owner.dir, filePath));
		return vscode.commands.executeCommand(isImage(filePath) ? "vscode.openWith" : "vscode.open", local, ...(isImage(filePath) ? ["imagePreview.previewEditor"] : []), { preview: true });
	}

	// Why a generated file counts as generated, for its page
	generatedWhy(filePath) {
		const said = this.generated && this.generated.said;
		return said && said.get(filePath) ? "the pull request's .gitattributes marks it linguist-generated" : "GitHub Linguist's rules count it as generated";
	}

	// The files the two commits compared change, once git has said
	rangeChanges() {
		return !this.merged && this.range && this.range.files ? this.range : undefined;
	}

	// Compare Changes From Here: the commit row picked, then a second commit
	// picked; the Files list then lists, and opens, only what changed from
	// before the older of them to the newer, as GitHub's commit range does
	async compareFrom(node) {
		const commits = (this.detail && this.detail.commits) || [];
		const first = node && node.commit;
		if (this.merged) return vscode.window.showInformationMessage(`A ${this.ended} pull request's files are its whole change, so commits can't be compared here.`);
		if (!first || !commits.length) return;
		const at = commits.findIndex((c) => c.oid === first.oid);
		const key = this.key;
		const picked = await vscode.window.showQuickPick(
			commits.map((c, i) => ({ label: c.subject, description: [c.oid.slice(0, 7), i === at && "this commit only"].filter(Boolean).join(" · "), commit: c, i })),
			{ title: `Compare changes from ${first.oid.slice(0, 7)} to…`, placeHolder: "The other end of the range" },
		);
		// Another pull request shown while it was open: its commits aren't these
		if (!picked || key !== this.key) return;
		// Newest first, so the older commit is the later one in the list
		const [older, newer] = picked.i >= at ? [picked.commit, first] : [first, picked.commit];
		return this.compareCommits(older.oid, newer.oid, key);
	}

	// What changed from just before older to newer, both included
	async compareCommits(older, newer, key = this.key) {
		if (key !== this.key) return;
		const dir = this.owner.dir;
		const from = `${older}^`;
		const label = older === newer ? older.slice(0, 7) : `${older.slice(0, 7)}..${newer.slice(0, 7)}`;
		const ends = { older, newer };
		const [{ err, out }, entries, lines] = await Promise.all([this.run("git", ["-C", dir, "diff", "--name-status", "-M", from, newer]), this.rawDiff([from, newer]), this.linesBetween(from, newer)]);
		if (key !== this.key) return;
		const files = new Map(commitFiles(err ? "" : out).map((f) => [f.path, { ...(entries && entries.get(f.path)), ...lines.get(f.path), ...f }]));
		// A file a later commit moves, under the path it has at the head
		const { files: listed = [], headOid } = this.detail || {};
		const names = new Set(listed.map((f) => f.path));
		if (newer !== headOid && [...files.keys()].some((p) => !names.has(p))) {
			const { to } = await this.movedBetween(newer, headOid);
			if (key !== this.key) return;
			for (const [was, f] of [...files]) if (!names.has(was) && names.has(to.get(was)) && !files.has(to.get(was))) files.set(to.get(was), { ...f, at: was });
		}
		if (err) this.setRange({ key, label, ...ends, problem: `This worktree doesn't have the commits ${label}. Refresh to fetch them, or Stop Comparing.` });
		else {
			const undone = await this.undoneIn(from, newer, files, names);
			if (key === this.key) this.setRange({ key, from, to: newer, label, ...ends, files, undone });
		}
	}

	// The files the pull request's own commits between two change that a later
	// one puts back, so the pull request doesn't list them: what a merge
	// brings in from the base isn't its own
	async undoneIn(from, to, files, names) {
		const others = [...files].filter(([p, f]) => !names.has(p) && !f.at);
		if (!others.length) return [];
		const { err, out } = await this.run("git", ["-C", this.owner.dir, "log", "--first-parent", "--no-merges", "--no-renames", "--format=", "--name-only", "-z", `${from}..${to}`]);
		const own = new Set(err ? [] : out.split("\0").map((name) => name.trim()));
		const moved = new Set([...files.values()].map((f) => f.at).filter(Boolean));
		return others.filter(([p]) => own.has(p) && !moved.has(p)).map(([p, f]) => ({ path: p, change: f.change, additions: f.additions || 0, deletions: f.deletions || 0, comments: 0, threads: [], undone: true }));
	}

	// The pull request's files, then those the commits shown change that a
	// later one puts back
	listedFiles() {
		const range = this.rangeChanges();
		return range && range.undone && range.undone.length ? [...this.detail.files, ...range.undone] : this.detail.files;
	}

	// The Show Changes From view's rows: which commits' changes Files shows,
	// for this branch's open pull request once its commits are known
	changesRows() {
		if (!this.pr || this.merged || !this.detail || this.detail.number !== this.pr.number) return [];
		const range = this.range && this.range.key === this.key && this.range.older ? this.range : undefined;
		return rowsOf({ commits: this.detail.commits || [], mode: range ? "range" : this.sinceLastViewed ? "since" : "all", range });
	}

	changesItem(row) {
		const item = new vscode.TreeItem(row.label, vscode.TreeItemCollapsibleState.None);
		item.id = row.oid ? `commit:${row.oid}` : row.pick;
		item.description = row.description || undefined;
		if (row.pick === "commit") {
			item.checkboxState = row.ticked ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
			item.tooltip = `${row.label}\n${row.oid.slice(0, 7)}\nTick a commit for its changes, then another for every commit between them`;
			item.command = { command: "pullRequests.tickCommit", title: "Tick Commit", arguments: [row.oid, !row.ticked] };
			item.contextValue = "pullRequestCommitChoice";
		} else {
			item.iconPath = new vscode.ThemeIcon(row.on ? "check" : "blank");
			item.tooltip = row.pick === "all" ? "Every commit's changes, the pull request's whole change" : "Each file from the commit you marked it viewed at";
			item.command = { command: "pullRequests.showChangesFrom", title: "Show Changes From", arguments: [row.pick] };
		}
		return item;
	}

	// All commits or Since you viewed each file picked, which unticks every
	// commit
	async showChangesFrom(pick) {
		if (this.merged || !this.detail) return;
		if (pick === "since") return this.setSince(true);
		if (this.range) this.setRange(undefined);
		return this.setFilesOption(SINCE_KEY, false);
	}

	// A commit's box ticked or unticked: the commits ticked become the range
	// Files shows, and none ticked goes back to all commits
	async tickCommit(oid, ticked) {
		if (this.merged || !this.detail) return;
		const commits = this.detail.commits || [];
		const now = this.range && this.range.key === this.key && this.range.older ? this.range : undefined;
		const next = nextRange(commits, now, oid, ticked);
		if (!next) return this.showChangesFrom("all");
		return this.compareCommits(next.older, next.newer, this.key);
	}

	// Commits compared turn off Since You Viewed Each File, as the two are
	// one choice
	setRange(range) {
		this.range = range;
		if (range && this.sinceLastViewed) {
			this.sinceLastViewed = false;
			this.context.globalState.update(SINCE_KEY, false);
			vscode.commands.executeCommand("setContext", SINCE_KEY, false);
		}
		vscode.commands.executeCommand("setContext", "pullRequests.comparingCommits", !!range);
		this.updateRangeContext();
		if (this.filesView) this.redraw();
		this.changesChanged.fire();
	}

	updateRangeContext() {
		vscode.commands.executeCommand("setContext", RANGE_ON_KEY, !!(this.range || this.sinceLastViewed));
	}

	// Each file from the commit you viewed it at, kept for the next window,
	// in place of commits compared
	async setSince(on) {
		if (on && this.range) this.setRange(undefined);
		await this.setFilesOption(SINCE_KEY, on);
	}

	// Show Changes From from the Command Palette, the same choices as the
	// Show Changes From view's rows: every commit's changes, each
	// file's since you viewed it, or a commit or range of commits picked, as
	// GitHub's commit picker gives. Every file stays listed.
	async pickCommitRange() {
		if (this.merged) return vscode.window.showInformationMessage(`A ${this.ended} pull request's files are its whole change, so commits can't be picked here.`);
		const commits = (this.detail && this.detail.commits) || [];
		const now = this.range ? "range" : this.sinceLastViewed ? "since" : "all";
		const tick = (mode) => (mode === now ? "$(check)" : "$(blank)");
		const all = { label: `${tick("all")} All Commits`, description: "the pull request's whole change", pick: "all" };
		const since = { label: `${tick("since")} Since You Viewed Each File`, description: "each file from the commit you marked it viewed at", pick: "since" };
		const items = [
			...(now === "all" ? [since, all] : [all, since]),
			this.range && { label: `${tick("range")} Commits ${this.range.label}`, description: "the commits compared now", pick: "range" },
			commits.length && { label: "One commit", kind: vscode.QuickPickItemKind.Separator },
			...commits.map((c) => ({ label: `$(git-commit) ${c.subject}`, description: c.oid.slice(0, 7), commit: c })),
			commits.length > 1 && { label: "", kind: vscode.QuickPickItemKind.Separator },
			commits.length > 1 && { label: "$(git-compare) Range of Commits…", description: "pick the first commit, then the last", pick: "between" },
		].filter(Boolean);
		const key = this.key;
		const picked = await vscode.window.showQuickPick(items, { title: "Show Changes From", placeHolder: this.range ? `Now ${this.range.label}` : "Which commits' changes the files open to" });
		if (!picked || key !== this.key || picked.pick === "range") return;
		if (picked.commit) return this.compareCommits(picked.commit.oid, picked.commit.oid, key);
		if (picked.pick === "between") {
			const start = await vscode.window.showQuickPick(
				commits.map((c) => ({ label: `$(git-commit) ${c.subject}`, description: c.oid.slice(0, 7), commit: c })),
				{ title: "Range of Commits", placeHolder: "One end of the range" },
			);
			if (!start || key !== this.key) return;
			return this.compareFrom({ commit: start.commit });
		}
		if (picked.pick === "since") return this.setSince(true);
		if (this.range) this.setRange(undefined);
		return this.setFilesOption(SINCE_KEY, false);
	}

	// A file with an unresolved thread or a new comment
	commented(file) {
		return file.comments > 0 || this.fresh.has(file.path);
	}

	fileItem(node) {
		if (node instanceof vscode.TreeItem) return node;
		const files = filesUnder(node).filter((f) => !f.undone);
		const viewed = files.every((f) => f.viewed);
		const state = viewed ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
		if (node.kind === "folder") {
			const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Expanded);
			item.id = `folder:${node.path}`;
			item.iconPath = vscode.ThemeIcon.Folder;
			item.resourceUri = rowUri(node.path);
			// A merged pull request's files can't be marked viewed
			if (!this.merged && files.length) item.checkboxState = state;
			item.tooltip = `${node.path}\n${files.filter((f) => f.viewed).length} of ${files.length} files viewed`;
			item.contextValue = `pullRequestFolder:${this.folderState(node.path)}`;
			return item;
		}
		const file = node.file;
		const [letter, , label] = CHANGES[file.change] || CHANGES.MODIFIED;
		// A renamed file shows where it came from: its old name alone when it
		// stayed in its folder, else its old path
		const old = this.oldPathOf(file.path);
		const from = old && (path.posix.dirname(old) === path.posix.dirname(file.path) ? path.posix.basename(old) : old);
		const item = new vscode.TreeItem(from ? `${from} → ${node.name}` : node.name, vscode.TreeItemCollapsibleState.None);
		item.id = `file:${file.path}`;
		const fresh = this.fresh.has(file.path);
		const unchanged = !this.merged && !this.changedInRange(file.path);
		item.resourceUri = rowUri(file.path, file.change, unchanged);
		// A blue dot in place of the file's icon, as a decoration's colour
		// would be shared with its change's letter
		if (fresh) item.iconPath = new vscode.ThemeIcon("circle-filled", new vscode.ThemeColor("charts.blue"));
		if (!this.merged && !file.undone) item.checkboxState = state;
		const folder = node.listed && path.posix.dirname(file.path) !== "." ? path.posix.dirname(file.path) : undefined;
		// What the commits shown change of it, else its whole change
		const part = this.partOf(file.path);
		const { change, additions = 0, deletions = 0 } = part && part.additions !== undefined ? part : file;
		const binary = part && part.binary !== undefined ? part.binary && !(this.binaries && this.binaries.utf16 && this.binaries.utf16.has(file.path)) : this.isBinary(file.path);
		const entry = part || this.entryOf(file);
		const mode = modeChange(entry);
		const onlyMode = modeOnly(entry);
		const onlyMoved = movedOnly(entry);
		const weight = sameContent(entry) ? "" : heavy({ additions, deletions }, binary, 0, this.isGenerated(file.path), !part && this.uncounted(file));
		const lfs = !sameContent(entry) && this.inLfs(file.path);
		const owners = this.ownersOf(file.path);
		const mine = codeOwners.ownedBy(owners, this.owner.login);
		const endings = !part && !weight && this.endingsOf(file.path);
		const whitespace = !part && !weight && this.onlyWhitespace(file.path);
		const alone = part || (this.entries && this.entries.key === this.binaryKey() && this.entries.files && this.entries.files.get(file.path));
		const counts = unchanged ? "" : lfs ? "Git LFS" : (change === "ADDED" || change === "DELETED") && !weight && emptyFile(alone) ? "empty file" : onlyMode ? "" : onlyMoved ? "moved only" : weight === "binary" ? "binary" : endings && endings.only ? endingWords(endings).short : !part && !weight && this.onlyEncoding(file) ? "encoding only" : `+${additions} −${deletions}`;
		const said = !unchanged;
		item.description = [folder, counts, said && mode && (onlyMode ? `${mode.text} · ${mode.modes}` : mode.text), said && change === "ADDED" && addedExecutable(alone) && "executable", said && weight === "large" && "large diff", said && weight === "generated" && "generated", said && whitespace && "whitespace only", file.comments && `${file.comments} unresolved`, mine && "yours", file.undone && "undone by a later commit", unchanged && "unchanged"].filter(Boolean).join(" · ");
		item.tooltip = [
			old ? `${old} → ${file.path}` : file.path,
			[`${label} (${letter})`, said && !sameContent(entry) && `+${additions} −${deletions}`, said && mode && `${mode.text} (${mode.modes})`].filter(Boolean).join(", "),
			file.undone && "Undone by a later commit, so not in the pull request's whole change",
			!this.merged && !file.undone && (file.viewed ? "Viewed" : file.dismissed ? "Changed since last viewed" : "Not viewed yet"),
			file.comments && `${file.comments} unresolved thread${file.comments === 1 ? "" : "s"}`,
			weight === "generated" && "Generated, so its diff waits for Load Diff, as on GitHub",
			fresh && "New comments since you last looked",
			unchanged && "No changes in these commits",
			this.ownerRules().length > 0 && (owners.length ? `Code owners: ${owners.join(", ")}` : "No code owner"),
		]
			.filter(Boolean)
			.join("\n");
		// The change, for right-click entries that suit only some, such as
		// Reveal in Finder on a file the pull request deletes, and whether it's
		// Markdown or HTML, for the exports: a list's menu is told only this
		item.contextValue = `${file.undone ? "pullRequestUndoneFile" : "pullRequestFile"}:${file.change || "MODIFIED"}${isMarkdownFile(file.path) ? ":markdown" : /\.html?$/i.test(file.path) ? ":html" : ""}`;
		item.command = { command: "pullRequests.openFile", title: "Open Changes", arguments: [file.path] };
		return item;
	}

	// Where a folder is, for the right-click entries that need it: HERE in
	// this worktree and the pull request's head, HEAD only in the head, DISK
	// only in this worktree, as a folder the pull request deletes that still
	// holds ignored files, or GONE, deleted by the pull request. The files a
	// filter hides count too.
	folderState(folder) {
		const inHead = this.detail.files.some((f) => f.change !== "DELETED" && f.path.startsWith(`${folder}/`));
		if (fs.existsSync(path.join(this.owner.dir, folder))) return inHead ? "HERE" : "DISK";
		return inHead ? "HEAD" : "GONE";
	}

	// A row's change letter in its colour, and grey bars for the waiting rows
	provideFileDecoration(uri) {
		if (uri.scheme === SKELETON_SCHEME) return new vscode.FileDecoration(undefined, undefined, new vscode.ThemeColor("disabledForeground"));
		if (uri.scheme !== ROW_SCHEME) return undefined;
		const [change, unchanged] = uri.query.split(":");
		if (!CHANGES[change]) return undefined;
		const [letter, color, label] = CHANGES[change];
		if (unchanged) return new vscode.FileDecoration(letter, `${label}, no changes in these commits`, new vscode.ThemeColor("disabledForeground"));
		return new vscode.FileDecoration(letter, label, new vscode.ThemeColor(color));
	}

	// Where the pull request leaves its base: the commit the diff is taken
	// from, as GitHub takes it
	base() {
		const { base, baseOid, headOid, number } = this.detail;
		const key = `${this.merged ? "merged" : base}:${number}:${baseOid}:${headOid}:${this.pulls}`;
		if (!this.bases.has(key)) this.bases.set(key, this.merged ? this.mergedBase() : this.branchBase());
		return this.bases.get(key);
	}

	// Where the pull request's head on GitHub leaves its base, for what's
	// compared with that head: base() is where this worktree does, which may
	// be behind the head or ahead of it. base() when git hasn't the head.
	headBase() {
		if (this.merged) return this.base();
		const { base, baseOid, headOid, number } = this.detail;
		const key = `head:${base}:${number}:${baseOid}:${headOid}`;
		if (!this.bases.has(key))
			this.bases.set(
				key,
				this.branchBase(headOid).then((found) => {
					if (found) return found;
					this.bases.delete(key);
					return this.base();
				}),
			);
		return this.bases.get(key);
	}

	// GitHub's base commit first: GitHub counts the files' changes from it,
	// and origin's branch can be newer, when the head has merged in commits
	// GitHub hasn't compared from yet
	async branchBase(head = "HEAD") {
		const { base, baseOid } = this.detail;
		const dir = this.owner.dir;
		let fork = "";
		for (const ref of [baseOid, `origin/${base}`]) {
			if (!ref) continue;
			fork = (await this.run("git", ["-C", dir, "merge-base", ref, head])).out.trim();
			if (fork) break;
		}
		if (!fork && head !== "HEAD") return undefined;
		fork = fork || baseOid;
		const renames = new Map();
		const { out } = await this.run("git", ["-C", dir, "diff", "--name-status", "-M", fork, head]);
		for (const file of commitFiles(out)) if (file.old) renames.set(file.path, file.old);
		return { fork, renames, head };
	}

	// A merged or closed pull request's commits fetched by its number, which
	// GitHub keeps after its branch is deleted, and where its head left the
	// base it was opened against; the base's commit fetched too when this
	// clone lacks it. When GitHub has no head for that number and this clone
	// lacks the head, there's nothing to compare, and the Files view says so.
	async mergedBase() {
		const { number, baseOid, headOid } = this.detail;
		const dir = this.owner.dir;
		const fetch = (ref) => this.run("git", ["-C", dir, "fetch", "--quiet", "--no-tags", "origin", ref]);
		const fetched = await fetch(`+pull/${number}/head:${mergedRef(number)}`);
		if (fetched.err && /couldn't find remote ref/i.test(fetched.err) && (await this.lackedCommits([headOid])).length) {
			this.headGone = `${number}:${headOid}`;
			this.describe();
			return { fork: baseOid || "", renames: new Map(), head: headOid, gone: true };
		}
		const forkOf = async () => (await this.run("git", ["-C", dir, "merge-base", baseOid, headOid])).out.trim();
		let fork = await forkOf();
		if (!fork && baseOid) {
			await fetch(baseOid);
			fork = await forkOf();
		}
		fork = fork || baseOid;
		const renames = new Map();
		const { out } = await this.run("git", ["-C", dir, "diff", "--name-status", "-M", fork, headOid]);
		for (const file of commitFiles(out)) if (file.old) renames.set(file.path, file.old);
		return { fork, renames, head: headOid };
	}

	// A merged or closed pull request's file: its changes from the base to
	// its head, both sides from git; an added or deleted one its one side on
	// its own; nothing but a note when GitHub no longer has its head
	async openMergedFile(file, show = { preview: true }, mode = "") {
		const dir = this.owner.dir;
		const { fork, renames, gone } = await this.base();
		if (gone) return vscode.window.showInformationMessage(this.headGoneMessage());
		const left = gitUri(dir, fork, renames.get(file.path) || file.path, file.path);
		const right = gitUri(dir, this.detail.headOid, file.path);
		return this.openSides(file.change, left, right, `${path.posix.basename(file.path)} (#${this.detail.number}${mode})`, show, file.path);
	}

	// Two sides from git as a diff; an added file its new side on its own and
	// a deleted one its old side, which can't be edited, as a diff against an
	// empty side shows an empty line added or removed that GitHub doesn't.
	// An image file, by its path, opens to the image page instead, and a PDF
	// to the PDF page.
	openSides(change, left, right, title, show, filePath) {
		const file = filePath && this.detail && this.listedFiles().find((f) => f.path === filePath);
		if (file && this.onlyKept(file)) {
			// VS Code's own editor for an image is kept off it too
			if (ownPage(filePath)) show = { ...show, override: false };
			filePath = undefined;
		}
		if (filePath && isImage(filePath)) return this.showImage(filePath, change, left, right, title, show);
		if (filePath && isPdf(filePath)) return this.showPdf(filePath, change, left, right, title, show);
		const alone = change === "ADDED" ? right : change === "DELETED" ? left : undefined;
		if (!alone) return vscode.commands.executeCommand("vscode.diff", left, right, title, show);
		this.openedAlone.add(alone.toString());
		return vscode.commands.executeCommand("vscode.openWith", alone, change === "ADDED" && isRendered(filePath || alone.path) ? "markdownDiff.file" : "default", show);
	}

	// A file's changes since the pull request's base, the old side from git
	// and the new side the file in this worktree; a Markdown file's diff is
	// then shown rendered by Markdown Diff. An added file opens on its own, as
	// the GitHub Pull Requests extension opens one: a Markdown file rendered
	// by Markdown Diff, any other in a text editor. A deleted file opens its
	// text at the base on its own, which can't be edited.
	// While less than all commits are shown, a file they don't change opens
	// no tab but a note saying so, with Open Whole Diff.
	// preserveFocus: the Files list keeps focus, as Cmd+E from the list does;
	// whole: the file's whole change, whichever commits are shown; asFile: the
	// worktree's file in place of its diff, when it can be
	async openFile(filePath, { preserveFocus = false, whole = false, visit = true, asFile = false } = {}) {
		const file = this.detail && this.listedFiles().find((f) => f.path === filePath);
		if (!file) return;
		if (visit) this.recordVisit(file.path);
		const show = { preview: true, preserveFocus };
		this.lastOpened = file.path;
		this.revealFile(file.path, preserveFocus);
		if (!this.merged) {
			this.rememberHead(this.detail.headOid);
			// A result found for another head or other viewed marks waited for
			if (!whole && this.sinceLastViewed && !this.sinceChanges()) await this.findSince();
			if (!whole && !this.changedInRange(file.path)) {
				this.closeImage();
				this.closePdf();
				return this.showUnchanged(file, preserveFocus);
			}
		}
		const entry = await this.shownEntry(file, whole);
		await this.findEntries();
		const own = ownPage(file.path) && !this.onlyKept(file);
		if ((!own || sameContent(entry)) && !(await this.askHeavy(file, preserveFocus, entry, whole))) {
			this.closeImage();
			this.closePdf();
			return;
		}
		if (!asFile && !own && !isRendered(file.path)) asFile = await this.loadsAsFile(file);
		if (this.notePanel && this.notePanel.held) this.closeUnchanged();
		if (!own || !isImage(file.path)) this.closeImage();
		if (!own || !isPdf(file.path)) this.closePdf();
		// Said in the diff's title, as its lines don't show it
		const changed = modeChange(entry);
		const mode = changed ? `, ${changed.text}` : "";
		if (this.merged) return this.openMergedFile(file, show, mode);
		const dir = this.owner.dir;
		this.closeUnchanged();
		const range = !whole && this.rangeChanges();
		const ranged = range && range.files.get(file.path);
		if (ranged) {
			// The two commits compared, both sides from git
			const left = gitUri(dir, range.from, ranged.old || ranged.at || file.path, file.path);
			const right = gitUri(dir, range.to, ranged.at || file.path, file.path);
			return this.openSides(ranged.change, left, right, `${path.posix.basename(file.path)} (${range.label}${mode})`, show, file.path);
		}
		const local = vscode.Uri.file(path.join(dir, file.path));
		const since = !whole && this.sinceChanges();
		const change = since && since.files.get(file.path);
		if (change) {
			// Only what's new to you, against the pull request's head as the
			// list has it, so a worktree behind it shows the same changes:
			// from the head it was viewed at, or its whole change when never
			// viewed or that head is gone
			const name = path.posix.basename(file.path);
			let left;
			let title;
			if (change.from) {
				left = gitUri(dir, change.from, change.old || file.path, file.path);
				const viewed = (change.viewed || change.from).slice(0, 7);
				const note = change.from !== (change.viewed || change.from) ? `, without main's changes${change.overlap ? ", except where both changed the same words" : ""}` : change.overlap ? ", with main's changes: they touch the same lines" : "";
				title = `${name} (since ${viewed}${note}${mode})`;
			} else {
				const { fork, renames } = await this.headBase();
				left = gitUri(dir, fork, renames.get(file.path) || file.path, file.path);
				const gone = { rewritten: `${(change.oid || "").slice(0, 7)} viewed, since force-pushed away`, missing: `${(change.oid || "").slice(0, 7)} viewed, not in this worktree` };
				title = `${name} (#${this.detail.number}, ${gone[change.gone] ? `whole change: ${gone[change.gone]}` : "not viewed"}${mode})`;
			}
			// An added Markdown file never viewed is its whole self: opened from
			// the worktree when it's up to date, so its page has its comments
			if (change.change === "ADDED" && !change.from && !this.behind && isRendered(file.path) && (await exists(local))) {
				this.openedAlone.add(local.toString());
				return vscode.commands.executeCommand("vscode.openWith", local, "markdownDiff.file", show);
			}
			const right = gitUri(dir, since.head, file.path);
			return this.openSides(change.change, left, right, title, show, file.path);
		}
		const inGit = file.change !== "DELETED" && keptByGit(local.fsPath);
		if (inGit) {
			await this.fetchMissing([this.detail.headOid]);
			const { fork, renames } = await this.headBase();
			return this.openSides(file.change, gitUri(dir, fork, renames.get(file.path) || file.path, file.path), gitUri(dir, this.detail.headOid, file.path), `${path.posix.basename(file.path)} (#${this.detail.number}${mode})`, show, file.path);
		}
		if (file.change !== "DELETED" && !(await exists(local))) return this.missing(file);
		if (file.change === "ADDED" && own) return this.openSides(file.change, undefined, local, path.posix.basename(file.path), show, file.path);
		if (file.change === "ADDED") {
			this.openedAlone.add(local.toString());
			if (isRendered(file.path)) return vscode.commands.executeCommand("vscode.openWith", local, "markdownDiff.file", show);
			return vscode.commands.executeCommand("vscode.open", local, show);
		}
		if (file.change === "DELETED") return this.openSides(file.change, gitUri(dir, (await this.headBase()).fork, file.path), undefined, undefined, show, file.path);
		const { fork, renames } = await this.base();
		const left = gitUri(dir, fork, renames.get(file.path) || file.path, file.path);
		const title = `${path.posix.basename(file.path)} (#${this.detail.number}${mode})`;
		if (own) return this.openSides(file.change, left, local, title, show, file.path);
		if (asFile && !isRendered(file.path)) return this.fileViews.open({ uri: local, left, path: file.path, title }, { preserveFocus });
		return vscode.commands.executeCommand("vscode.diff", left, local, title, show);
	}

	// The file of the diff in front when it can show as the file instead: its
	// new side is the worktree's, and it shows as text
	diffAsFile() {
		const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
		const input = tab && tab.input;
		if (!(input instanceof vscode.TabInputTextDiff) || input.original.scheme !== SCHEME || input.modified.scheme !== "file") return undefined;
		const { file } = JSON.parse(input.original.query);
		return isRendered(file) || ownPage(file) ? undefined : file;
	}

	// The diff in front as its file, with the cursor on the row of the screen
	// it was on in the diff
	async showInFile() {
		const file = this.diffAsFile();
		if (!file) return undefined;
		const diff = vscode.window.activeTextEditor;
		const row = diff && rowOf(diff, diff.selection.active.line);
		const editor = await this.fileViews.fromDiff(file);
		if (editor && row !== undefined) {
			await showing(editor, editor.selection.active.line);
			await putBack(editor, { line: editor.selection.active.line, row });
		}
		return editor;
	}

	// A fold command given in the diff: the file shown in its place, then
	// folded there with the cursor kept on its row of the screen; anywhere
	// else the command as it is
	async foldInFile(command) {
		if (!this.diffAsFile()) return vscode.commands.executeCommand(command);
		const editor = await this.showInFile();
		const place = placeOf(editor);
		const shown = editor && settled(editor);
		await vscode.commands.executeCommand(command);
		await shown;
		await putBack(editor, place);
	}

	// A file the commits shown don't change: one page, reused as a preview
	// tab is, saying so, with Open Whole Diff
	showUnchanged(file, preserveFocus) {
		const name = path.posix.basename(file.path);
		const range = this.rangeChanges();
		const which = range ? `the commits ${range.label}` : "the commits since you viewed it";
		const panel = this.notePanelFor(name, preserveFocus);
		panel.file = file.path;
		panel.held = undefined;
		panel.title = `${name} (no changes)`;
		const link = `command:pullRequests.openWholeDiff?${encodeURIComponent(JSON.stringify([file.path]))}`;
		panel.webview.html = notePage(file.path, `No changes in these commits: ${which} leave this file as it was.`, `<a href="${link}">Open Whole Diff</a>`);
		return panel;
	}

	// A held-back file: the same page as an unchanged file's, saying why its
	// diff isn't shown, with what can be done instead
	showHeld(file, weight, preserveFocus, { large = false, bytes = 0, entry, quiet, lines, sizes } = {}) {
		const name = path.posix.basename(file.path);
		const panel = this.notePanelFor(name, preserveFocus);
		panel.file = file.path;
		panel.held = weight;
		panel.large = large;
		panel.bytes = bytes;
		panel.entry = entry;
		panel.quiet = quiet;
		panel.lines = lines;
		panel.sizes = sizes;
		panel.title = `${name} (${{ mode: weight === "mode" && modeChange(entry).text, moved: "moved", lfs: "Git LFS", binary: "binary", generated: "generated", large: "large diff", endings: "line endings", encoding: "encoding", whitespace: "whitespace" }[weight]})`;
		this.drawHeld(panel);
		return panel;
	}

	// The held-back page drawn from the file's state: again when its viewed
	// mark or the generated files left to view change
	drawHeld(panel) {
		const file = this.detail && this.listedFiles().find((f) => f.path === panel.file);
		if (!file) return;
		const weight = panel.held;
		const lines = panel.lines === undefined ? (file.additions || 0) + (file.deletions || 0) : panel.lines;
		const { endings, from, to } = panel.quiet || {};
		const mode = weight === "mode" && modeChange(panel.entry);
		const nothing = weight === "mode" || weight === "moved";
		const also = !mode && modeChange(panel.entry);
		const moved = mode && panel.entry.old ? `Moved from ${panel.entry.old}. ` : "";
		const why = {
			mode: mode && `${moved}${mode.kind ? "The kind of file changed" : "File permissions changed"}: ${mode.text} (${mode.modes}). Its contents are the same.`,
			moved: panel.entry && `Moved from ${panel.entry.old}, with nothing else changed.`,
			lfs: `This file is kept in Git LFS, so its diff isn't shown: ${panel.sizes}.`,
			endings: endings && endingWords(endings).long,
			encoding: from === to ? "Only bytes that aren't UTF-8 changed, which VS Code shows as the same character." : `Only the file's encoding changed: ${from} → ${to}. Its text is the same.`,
			whitespace: "Only spaces at the start or end of lines changed, which diffs leave out. The diff's Show Leading/Trailing Whitespace Differences button shows them.",
			binary: "This is a binary file, so its diff isn't shown.",
			generated: `This is a generated file: ${this.generatedWhy(file.path)}, so its diff isn't shown, as on GitHub.`,
			large:
				lines > LARGE_LINES
					? `This file has a large diff (${lines.toLocaleString("en")} lines changed), so it isn't loaded yet.`
					: panel.bytes > LARGE_BYTES
						? `This file is ${(panel.bytes / 1024 / 1024).toFixed(1)} MB, so its diff isn't loaded yet.`
						: "This file's diff may be too large to show: GitHub gives no count of its changed lines, so it isn't loaded yet.",
		}[weight];
		const asFile = panel.large && file.change === "MODIFIED" && weight !== "binary" ? " Load Diff shows it as the file with its changes marked, as a diff this large takes seconds to show." : "";
		const link = (command, args, text) => `<a href="command:${command}?${encodeURIComponent(JSON.stringify(args))}">${text}</a>`;
		const generatedLeft = this.merged ? 0 : this.detail.files.filter((f) => !f.viewed && this.isGenerated(f.path)).length;
		const actions = [
			!nothing && weight !== "lfs" && link("pullRequests.loadHeldDiff", [file.path], panel.quiet ? "Show Diff" : "Load Diff"),
			(weight === "binary" || weight === "lfs" || nothing) && !this.merged && !file.undone && file.change !== "DELETED" && link("pullRequests.openHeldFile", [file.path], "Open File"),
			!this.merged && !file.undone && (file.viewed ? "Viewed" : link("pullRequests.markFileViewed", [file.path], "Mark Viewed")),
			!this.merged && !file.undone && file.change !== "DELETED" && (nothing || panel.quiet) && !ownPage(file.path) && link("reviewComments.commentOnFile", [{ path: file.path }], "Comment on File"),
			weight === "generated" && generatedLeft > 0 && link("pullRequests.markGeneratedViewed", [], `Mark All Generated Files as Viewed (${generatedLeft})`),
		].filter(Boolean);
		const drawn = `${!!file.viewed}:${generatedLeft}`;
		if (panel.drawn === `${panel.file}:${weight}:${drawn}`) return;
		panel.drawn = `${panel.file}:${weight}:${drawn}`;
		panel.webview.html = notePage(file.path, why + (also ? ` It was also ${also.text} (${also.modes}).` : "") + asFile, actions.join(" · "));
	}

	// The one page for unchanged and held-back files, reused as a preview tab is
	notePanelFor(name, preserveFocus) {
		let panel = this.notePanel;
		if (panel) panel.reveal(undefined, preserveFocus);
		else {
			panel = vscode.window.createWebviewPanel(NOTE_VIEW, name, { viewColumn: vscode.ViewColumn.Active, preserveFocus }, { enableCommandUris: NOTE_COMMANDS });
			panel.onDidDispose(() => this.notePanel === panel && (this.notePanel = undefined));
			this.notePanel = panel;
		}
		panel.drawn = undefined;
		return panel;
	}

	closeUnchanged() {
		if (this.notePanel) this.notePanel.dispose();
	}

	// An image file's change as GitHub shows it: an added one's new image, a
	// deleted one's old image, a changed one's both side by side. One page,
	// reused as a preview tab is. An SVG's Show Text Diff opens its text as
	// any other file's sides open; Open File opens the image in VS Code's
	// image preview.
	async showImage(filePath, change, left, right, title, show = {}) {
		const source = (uri) => {
			if (!uri) return undefined;
			if (uri.scheme !== SCHEME) return { uri };
			const { dir, ref } = JSON.parse(uri.query);
			return ref ? { dir, ref, file: uri.path.slice(1) } : undefined;
		};
		const read = { execFile: require("child_process").execFile, files: vscode.workspace.fs };
		const [old, now] = await Promise.all([change === "ADDED" ? undefined : imageView.readSide(source(left), read), change === "DELETED" ? undefined : imageView.readSide(source(right), read)]);
		let panel = this.imagePanel;
		if (panel) panel.reveal(undefined, show.preserveFocus);
		else {
			panel = vscode.window.createWebviewPanel(IMAGE_VIEW, path.posix.basename(filePath), { viewColumn: vscode.ViewColumn.Active, preserveFocus: !!show.preserveFocus }, { enableScripts: true });
			panel.onDidDispose(() => this.imagePanel === panel && (this.imagePanel = undefined));
			panel.webview.onDidReceiveMessage((msg) => {
				const shown = panel.shown;
				if (!shown || !msg) return;
				if (msg.type === "text") shown.text();
				else if (msg.type === "open" && shown.opens) vscode.commands.executeCommand("vscode.openWith", shown.opens, "imagePreview.previewEditor", { preview: true });
			});
			this.imagePanel = panel;
		}
		panel.file = filePath;
		panel.title = title || path.posix.basename(filePath);
		const textTitle = `${path.posix.basename(filePath)} (text)`;
		// VS Code's image preview reads only files on disk
		const local = vscode.Uri.file(path.join(this.owner.dir, filePath));
		const opens = change === "DELETED" ? undefined : right && right.scheme === "file" ? right : !this.merged && (await exists(local)) ? local : undefined;
		panel.shown = { opens, text: () => this.openSides(change, left, right, textTitle, { preview: true }) };
		panel.webview.html = imageView.imageHtml({ file: filePath, change, left: old, right: now, canOpen: !!opens, nonce: crypto.randomBytes(16).toString("base64") });
		return panel;
	}

	closeImage() {
		if (this.imagePanel) this.imagePanel.dispose();
	}

	// A PDF file's change: its old and new versions drawn side by side by the
	// PDF Viewer extension's page, page beside page so they scroll together;
	// an added one its new version alone and a deleted one its old. Both are
	// read from git, or the new one from the worktree, as the image page reads
	// them. One page, reused as a preview tab is; Open File opens the new
	// version, which the PDF Viewer shows.
	async showPdf(filePath, change, left, right, title, show = {}) {
		const source = (uri) => {
			if (!uri) return undefined;
			if (uri.scheme !== SCHEME) return { uri };
			const { dir, ref } = JSON.parse(uri.query);
			return ref ? { dir, ref, file: uri.path.slice(1) } : undefined;
		};
		const read = { execFile: require("child_process").execFile, files: vscode.workspace.fs };
		const [old, now] = await Promise.all([change === "ADDED" ? undefined : imageView.readSide(source(left), read), change === "DELETED" ? undefined : imageView.readSide(source(right), read)]);
		const viewerDir = vscode.Uri.file(siblingDir("pdf-viewer"));
		let panel = this.pdfPanel;
		if (panel) panel.reveal(undefined, show.preserveFocus);
		else {
			panel = vscode.window.createWebviewPanel(
				PDF_VIEW,
				path.posix.basename(filePath),
				{ viewColumn: vscode.ViewColumn.Active, preserveFocus: !!show.preserveFocus },
				{ enableScripts: true, enableFindWidget: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(viewerDir, "media"), vscode.Uri.joinPath(viewerDir, ...PDFJS)] },
			);
			panel.onDidDispose(() => this.pdfPanel === panel && (this.pdfPanel = undefined));
			panel.webview.onDidReceiveMessage((msg) => {
				const shown = panel.shown;
				if (!msg || !shown) return;
				if (msg.type === "ready") panel.webview.postMessage(shown.load);
				else if (msg.type === "open" && shown.right) vscode.commands.executeCommand("vscode.open", shown.right, { preview: true });
				else if (msg.type === "drawn") panel.drawn = msg;
			});
			this.pdfPanel = panel;
		}
		const side = (which, version) => {
			if (!version) return undefined;
			const label = { old: change === "DELETED" ? "Deleted" : "Before", new: change === "ADDED" ? "Added" : "After" }[which];
			if (version.data) return { side: which, label, data: new Uint8Array(version.data) };
			const note = version.lfs ? "Kept in Git LFS, and not downloaded here." : version.large ? `${imageView.sizeText(version.bytes)} is too large to show here. Open the file to see it.` : "This version couldn't be read.";
			return { side: which, label, note };
		};
		panel.file = filePath;
		panel.title = title || path.posix.basename(filePath);
		panel.drawn = undefined;
		const opens = change !== "DELETED" ? right : undefined;
		panel.shown = { right: opens, load: { type: "load", canOpen: !!opens, sides: [side("old", old), side("new", now)].filter(Boolean) } };
		const own = (...parts) => panel.webview.asWebviewUri(vscode.Uri.joinPath(viewerDir, ...parts)).toString();
		panel.webview.html = diffPageHtml({
			cspSource: panel.webview.cspSource,
			nonce: crypto.randomBytes(16).toString("base64"),
			viewer: own("media", "diff.js"),
			pdfjs: own(...PDFJS, "pdf.min.mjs"),
			worker: own(...PDFJS, "pdf.worker.min.mjs"),
			title: panel.title,
		});
		return panel;
	}

	closePdf() {
		if (this.pdfPanel) this.pdfPanel.dispose();
	}

	// A side of a diff from these views, read from git as bytes: undefined
	// when it isn't one of ours, can't be read, or is past the page's limit
	async readBytes(uri) {
		const at = typeof uri === "string" ? vscode.Uri.parse(uri) : uri;
		if (!at || at.scheme !== SCHEME) return undefined;
		const { dir, ref } = JSON.parse(at.query);
		if (!ref) return undefined;
		const side = await imageView.readSide({ dir, ref, file: at.path.slice(1) }, { execFile: require("child_process").execFile, files: vscode.workspace.fs });
		return side && side.data ? new Uint8Array(side.data) : undefined;
	}

	// A file the pull request has on GitHub that this worktree doesn't: no
	// tab, but why, and a Pull button when pulling is safe
	async missing(file) {
		const name = path.posix.basename(file.path);
		const result = await this.catchUp(false);
		const behind = result && result.behind;
		const lead = `${name} is in the pull request on GitHub but not in this worktree`;
		if (!behind) return vscode.window.showWarningMessage(`${lead}.`);
		const why = `${lead}, because this branch is ${commits(behind)} behind`;
		if (result.state === "changes") return vscode.window.showWarningMessage(`${why} and has uncommitted changes to files the pull changes (${named(result.files)}), so it can't be pulled. Commit or stash them, then Pull.`);
		if (result.state === "diverged") return vscode.window.showWarningMessage(`${why} and has commits the pull request doesn't, so it can't be fast-forwarded. Rebase or merge by hand, then Pull.`);
		if ((await vscode.window.showWarningMessage(`${why}.`, "Pull")) !== "Pull") return;
		await this.pull();
		if (await exists(vscode.Uri.file(path.join(this.owner.dir, file.path)))) return this.openFile(file.path);
	}

	// The file a right-click menu, a title button or a command names: a row,
	// a path, else the file in front
	fileOf(arg) {
		if (!this.detail) return undefined;
		const wanted = typeof arg === "string" ? arg : arg && arg.file ? arg.file.path : this.activeFile() || this.localFile();
		return this.detail.files.find((f) => f.path === wanted);
	}

	// The path in the pull request of the worktree file in front, when it's
	// one the pull request changes
	localFile() {
		const editor = vscode.window.activeTextEditor;
		const uri = editor && editor.document.uri;
		if (!uri || uri.scheme !== "file" || !this.detail || this.merged) return undefined;
		const relative = path.relative(this.owner.dir, uri.fsPath).split(path.sep).join("/");
		return this.detail.files.some((f) => f.path === relative) ? relative : undefined;
	}

	webUrl() {
		return repoUrl(this.owner.repo);
	}

	// The file in this worktree, in a text editor, a Markdown one too
	openLocalFile(arg) {
		const file = this.fileOf(arg);
		if (!file || file.change === "DELETED" || this.merged) return undefined;
		return vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(path.join(this.owner.dir, file.path)), "default");
	}

	// A Markdown or HTML file exported as Markdown Diff exports it, as it is in the
	// worktree
	exportFile(arg, format) {
		const file = this.fileOf(arg);
		if (!file || file.change === "DELETED" || this.merged) return undefined;
		const command = format === "pdf" ? "markdownDiff.exportPdf" : "markdownDiff.exportText";
		return vscode.commands.executeCommand(command, vscode.Uri.file(path.join(this.owner.dir, file.path)));
	}

	// A Markdown file's rendered changes since the pull request's base, as
	// Markdown Diff's Export Changes as PDF saves them from its page
	async exportFileChanges(arg) {
		const file = this.fileOf(arg);
		if (!file || file.change === "DELETED" || file.change === "ADDED" || this.merged) return undefined;
		const { fork, renames } = await this.base();
		const dir = this.owner.dir;
		return vscode.commands.executeCommand("markdownDiff.exportChanges", {
			original: gitUri(dir, fork, renames.get(file.path) || file.path, file.path),
			modified: vscode.Uri.file(path.join(dir, file.path)),
			comparedWith: `the pull request's base (${fork.slice(0, 7)})`,
			pullRequest: this.detail.number,
		});
	}

	// The file as the pull request's head has it on github.com; a deleted one
	// as it was where the branch left its base
	async openFileOnGitHub(arg) {
		const file = this.fileOf(arg);
		if (!file) return undefined;
		const ref = file.change === "DELETED" ? (await this.headBase()).fork || this.detail.baseOid : this.detail.headOid;
		return vscode.env.openExternal(vscode.Uri.parse(fileUrl(this.owner.repo, ref, file.path)));
	}

	// Where the pull request's branch is on GitHub: its fork when it comes from
	// one, or its head commit once that fork is deleted
	headOnGitHub() {
		const { fork, headOid } = this.detail || {};
		return fork === "" ? { repo: this.owner.repo, ref: headOid } : { repo: fork || this.owner.repo, ref: this.pr.branch };
	}

	// A folder's page on github.com, at a commit or branch
	folderUrl(ref, folder, repo = this.owner.repo) {
		const encode = (p) => p.split("/").map(encodeURIComponent).join("/");
		return `${repoUrl(repo)}/tree/${encode(ref)}/${encode(folder)}`;
	}

	openFolderOnGitHub(node) {
		if (!node || node.kind !== "folder" || !this.detail) return undefined;
		return vscode.env.openExternal(vscode.Uri.parse(this.folderUrl(this.detail.headOid, node.path)));
	}

	async copyGitHubFolderLink(node) {
		if (!node || node.kind !== "folder" || !this.pr || !this.pr.branch || this.merged) return;
		const { repo, ref } = this.headOnGitHub();
		await this.copyLink(this.folderUrl(ref, node.path, repo));
	}

	// The whole folder as the pull request's head has it, zipped by git, so
	// nothing uncommitted or ignored is in it. Asking again while it's being
	// written does nothing. The zip is put in place only once it's whole.
	async exportFolderZip(node) {
		if (!node || node.kind !== "folder" || !this.detail) return undefined;
		const dir = this.owner.dir;
		const { number, headOid } = this.detail;
		const { merged } = this;
		const folder = node.path;
		const tree = `${headOid}:${folder}`;
		if (this.zipping.has(tree)) return undefined;
		this.zipping.add(tree);
		// Given up once the zip is written, not when its toast is answered, and
		// only once, as a later export may hold it by then
		let held = true;
		const release = () => {
			if (held) this.zipping.delete(tree);
			held = false;
		};
		const name = path.posix.basename(folder);
		const write = async (target) => {
			try {
				await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `Exporting ${name}…` }, () => this.zipTree({ dir, number, headOid, folder, merged, zip: target }));
			} finally {
				release();
			}
		};
		try {
			const kind = { filters: { Zip: ["zip"] }, title: "Export Folder as Zip", open: false };
			return await saveExport(vscode, { kind, name: `${name}.zip`, folder: os.homedir() }, write);
		} finally {
			release();
		}
	}

	// A folder at the pull request's head written to `zip`, its commit fetched
	// first when this worktree lacks it
	async zipTree({ dir, number, headOid, folder, merged, zip }) {
		const lacks = async () => !!(await this.run("git", ["-C", dir, "cat-file", "-e", `${headOid}^{commit}`])).err;
		if (merged && (await lacks())) await this.run("git", ["-C", dir, "fetch", "--quiet", "--no-tags", "origin", `+pull/${number}/head:${mergedRef(number)}`]);
		await this.fetchMissing([headOid]);
		if (await lacks()) throw new Error(`${headOid.slice(0, 7)}, the pull request's last commit, couldn't be fetched.`);
		const tree = `${headOid}:${folder}`;
		const type = await this.run("git", ["-C", dir, "cat-file", "-t", tree]);
		if (type.err || type.out.trim() !== "tree") throw new Error(`${folder} isn't in the pull request's last commit.`);
		const gitDir = await this.run("git", ["-C", dir, "rev-parse", "--absolute-git-dir"]);
		if (gitDir.err) throw new Error(gitDir.err);
		// Archived from the folder's place in an empty worktree, so the commit's
		// .gitattributes above it count: the folder's tree alone would leave a
		// Git LFS file as its pointer and put export-ignore files in
		const top = path.join(path.dirname(zip), "tree");
		const at = path.join(top, folder);
		fs.mkdirSync(at, { recursive: true });
		const made = await this.run("git", ["-C", at, `--git-dir=${gitDir.out.replace(/\n$/, "")}`, `--work-tree=${top}`, "archive", "--format=zip", `--prefix=${path.posix.basename(folder)}/`, "-o", zip, headOid]);
		if (made.err) throw new Error(made.err);
	}

	// A link to the file on the pull request's branch, which follows later
	// pushes
	async copyGitHubFileLink(arg) {
		const file = this.fileOf(arg);
		if (!file || !this.pr || !this.pr.branch || this.merged) return;
		const encode = (p) => p.split("/").map(encodeURIComponent).join("/");
		const { repo, ref } = this.headOnGitHub();
		await this.copyLink(`${repoUrl(repo)}/blob/${encode(ref)}/${encode(file.path)}`);
	}

	// The file in the pull request's Files changed tab, which GitHub finds by
	// the SHA-256 of its path
	pullRequestFileUrl(arg) {
		const file = this.fileOf(arg);
		if (!file || !this.detail) return undefined;
		const anchor = crypto.createHash("sha256").update(file.path).digest("hex");
		return `${this.webUrl()}/pull/${this.detail.number}/files#diff-${anchor}`;
	}

	async copyGitHubPullRequestFileLink(arg) {
		const url = this.pullRequestFileUrl(arg);
		if (url) await this.copyLink(url);
	}

	openDiffOnGitHub(arg) {
		const url = this.pullRequestFileUrl(arg);
		return url ? vscode.env.openExternal(vscode.Uri.parse(url)) : undefined;
	}

	async copyLink(url) {
		await vscode.env.clipboard.writeText(url);
		vscode.window.setStatusBarMessage("Copied link", 3000);
	}

	// The file as the pull request's base has it, on its own and read-only
	async openOriginalFile(arg) {
		const file = this.fileOf(arg);
		if (!file || file.change === "ADDED") return undefined;
		const { fork, renames } = await this.headBase();
		return vscode.commands.executeCommand("vscode.openWith", gitUri(this.owner.dir, fork, renames.get(file.path) || file.path, file.path), "default", { preview: true });
	}

	// What's changed in this worktree since the pull request's last pushed
	// commit
	compareHeadWithLocal(arg) {
		const file = this.fileOf(arg);
		if (!file || file.change === "DELETED" || this.merged) return undefined;
		const left = gitUri(this.owner.dir, this.detail.headOid, file.path);
		const on = path.join(this.owner.dir, file.path);
		const local = keptByGit(on) ? gitUri(this.owner.dir, LOCAL_REF, file.path) : vscode.Uri.file(on);
		const title = `${path.posix.basename(file.path)} (#${this.detail.number} head ↔ local)`;
		return local.scheme === SCHEME ? vscode.commands.executeCommand("vscode.diff", left, local, title, { preview: true, override: false }) : vscode.commands.executeCommand("vscode.diff", left, local, title);
	}

	// Every file's changes in one editor, as GitHub's Files changed tab shows
	// them
	async openAllChanges() {
		if (!this.detail) await this.refresh();
		if (!this.detail) return undefined;
		const here = await this.base();
		const onHead = await this.headBase();
		const dir = this.owner.dir;
		await this.findBinaries();
		await this.findGenerated();
		await this.findEntries();
		if (!this.merged && this.sinceLastViewed && !this.sinceChanges()) await this.findSince();
		const range = this.rangeChanges();
		const since = !range && this.sinceChanges();
		const files = this.listedFiles().filter((f) => this.merged || this.changedInRange(f.path));
		if (!files.length) return void vscode.window.showInformationMessage("No changes in these commits.");
		const weigh = (f) => {
			const part = this.partOf(f.path);
			return heavy(part && part.additions !== undefined ? part : f, part && part.binary !== undefined ? part.binary : this.isBinary(f.path), 0, this.isGenerated(f.path), !part && this.uncounted(f));
		};
		// One whose permissions alone change has no lines to show
		const onlyMode = files.filter((f) => modeOnly(this.partOf(f.path) || this.entryOf(f)));
		const lfs = files.filter((f) => !onlyMode.includes(f) && this.inLfs(f.path));
		const namesOf = (files) => and(files.map((f) => path.posix.basename(f.path)));
		// Binary, generated and large diffs are left out, as GitHub holds them
		// back, unless their diff was asked for
		const left = (f) => !this.loadedHeavy.has(this.heldKey(f.path)) && weigh(f);
		const out = files.filter((f) => !onlyMode.includes(f) && !lfs.includes(f) && left(f));
		if (lfs.length) vscode.window.showInformationMessage(`Left out of All Changes, as ${lfs.length === 1 ? "it's" : "they're"} in Git LFS: ${namesOf(lfs)}.`);
		if (onlyMode.length) vscode.window.showInformationMessage(`Left out of All Changes, as only ${onlyMode.length === 1 ? "its" : "their"} permissions change: ${namesOf(onlyMode)}.`);
		if (out.length) {
			vscode.window.showInformationMessage(`Left out of All Changes, as large, binary or generated: ${namesOf(out)}.`, "Open Them Too").then((picked) => {
				if (picked !== "Open Them Too") return;
				for (const f of out) this.loadedHeavy.add(this.heldKey(f.path));
				this.openAllChanges();
			});
		}
		const resources = files.filter((f) => !onlyMode.includes(f) && !lfs.includes(f) && !left(f)).map((file) => {
			const local = vscode.Uri.file(path.join(dir, file.path));
			const part = this.partOf(file.path);
			if (part) {
				const at = part.at || file.path;
				return [local, part.change === "ADDED" ? undefined : gitUri(dir, range ? range.from : part.from, part.old || at, file.path), part.change === "DELETED" ? undefined : gitUri(dir, range ? range.to : since.head, at, file.path)];
			}
			const right = file.change === "DELETED" ? undefined : this.merged || since || keptByGit(local.fsPath) ? gitUri(dir, this.detail.headOid, file.path) : local;
			const { fork, renames } = right === local ? here : onHead;
			const left = file.change === "ADDED" ? undefined : gitUri(dir, fork, renames.get(file.path) || file.path, file.path);
			return [local, left, right];
		});
		return vscode.commands.executeCommand("vscode.changes", `#${this.detail.number}: ${this.pr ? this.pr.title : "changes"}${range ? ` (${range.label})` : since ? " (since you viewed each file)" : ""}`, resources);
	}

	// The overview's View changes: that commit kept as the one last viewed,
	// Since You Viewed Each File turned on, then every file changed from it to the
	// pull request's head as one diff; false when it isn't this branch's pull
	// request or git lacks either commit, for the overview to open GitHub's
	// page instead
	async openChangesSince(since, head, number) {
		if (!this.pr || (number && this.pr.number !== number)) return false;
		this.rememberSeen(since);
		await this.setSince(true);
		const dir = this.owner.dir;
		const to = (this.detail && this.detail.headOid) || head;
		const has = async (oid) => !!oid && !(await this.run("git", ["-C", dir, "cat-file", "-e", `${oid}^{commit}`])).err;
		await this.fetchMissing([since, to]);
		if (!(await has(since)) || !(await has(to))) return false;
		const { err, out } = await this.run("git", ["-C", dir, "diff", "--name-status", "-M", since, to]);
		if (err) return false;
		const entries = await this.rawDiff([since, to]);
		const changed = commitFiles(out);
		// One whose permissions alone change has no lines to show
		const onlyMode = changed.filter((f) => modeOnly(entries && entries.get(f.path)));
		const files = changed.filter((f) => !onlyMode.includes(f));
		if (onlyMode.length) vscode.window.showInformationMessage(`Only permissions changed since ${since.slice(0, 7)}: ${and(onlyMode.map((f) => path.posix.basename(f.path)))}.`);
		if (!changed.length) {
			vscode.window.showInformationMessage(`Nothing has changed since ${since.slice(0, 7)}`);
			return true;
		}
		if (!files.length) return true;
		const resources = files.map((file) => {
			const left = file.change === "ADDED" ? undefined : gitUri(dir, since, file.old || file.path, file.path);
			const right = file.change === "DELETED" ? undefined : gitUri(dir, to, file.path);
			return [vscode.Uri.file(path.join(dir, file.path)), left, right];
		});
		await vscode.commands.executeCommand("vscode.changes", `#${this.pr.number}: changes since ${since.slice(0, 7)}`, resources);
		return true;
	}

	// The diff of the worktree file in front, as its row opens it
	openDiffFromEditor() {
		const file = this.localFile();
		return file && this.openFile(file);
	}

	// Every tab showing one of the pull request's files or diffs closed
	closeEditors() {
		const dir = this.owner.dir;
		const files = new Set(this.detail ? this.detail.files.map((f) => path.join(dir, f.path)) : []);
		const ours = (uri) => uri && (uri.scheme === SCHEME || (uri.scheme === "file" && files.has(uri.fsPath)));
		const tabs = vscode.window.tabGroups.all
			.flatMap((g) => g.tabs)
			.filter(({ input }) => input && (input.original ? ours(input.original) || ours(input.modified) : ours(input.uri)));
		this.closeImage();
		this.closePdf();
		this.closeUnchanged();
		return tabs.length ? vscode.window.tabGroups.close(tabs) : undefined;
	}

	// Show Commits: Cmd+6's overlay with only this pull request's commits,
	// where a click lists a commit's files and a double-click opens its
	// changes; GitHub's Commits tab when Better Git isn't installed. A head
	// or base this clone lacks, as a merged pull request's deleted branch
	// leaves, is fetched first, into a ref of its own, never a branch
	async showCommits() {
		if (!this.pr || !this.detail) return;
		const { number, headOid, baseOid } = this.detail;
		const known = await vscode.commands.getCommands(true);
		if (!(known.includes("betterGit.showPullRequestCommits") && headOid && baseOid)) return vscode.env.openExternal(vscode.Uri.parse(`${this.webUrl()}/pull/${number}/commits`));
		const missing = await this.lackedCommits([headOid, baseOid]);
		if (missing.length) {
			await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `Loading the commits of #${number}…` }, () => this.fetchPullRequestCommits(number, headOid, baseOid));
			const still = await this.lackedCommits([headOid, baseOid]);
			const gone = this.headGoneMessage();
			if (still.length && gone) return vscode.window.showInformationMessage(gone);
			if (still.length) return vscode.window.showErrorMessage(`Couldn't fetch the commits of #${number} from GitHub, so Cmd+6 can't show them. Check the network and that origin is GitHub, then try again.`);
		}
		return vscode.commands.executeCommand("betterGit.showPullRequestCommits", { number, head: headOid, base: baseOid });
	}

	// Show Checks: the Actions page of the pull request's last commit
	showChecks() {
		if (!this.pr || !this.detail || !this.detail.headOid) return;
		return vscode.commands.executeCommand("pullRequests.showActions", { sha: this.detail.headOid, number: this.detail.number, title: this.pr.title });
	}

	// The commits of `oids` this clone's git doesn't have
	async lackedCommits(oids) {
		const dir = this.owner.dir;
		const lacked = [];
		for (const oid of oids) if ((await this.run("git", ["-C", dir, "cat-file", "-e", `${oid}^{commit}`])).err) lacked.push(oid);
		return lacked;
	}

	// The pull request's commits by its number, which GitHub keeps after its
	// branch is deleted, then any head or base still missing by its sha
	async fetchPullRequestCommits(number, headOid, baseOid) {
		const dir = this.owner.dir;
		await this.run("git", ["-C", dir, "fetch", "--quiet", "--no-tags", "origin", `+pull/${number}/head:${mergedRef(number)}`]);
		await this.fetchMissing([headOid, baseOid]);
	}

	// A Files option turned on or off, kept for the next window
	async setFilesOption(key, on) {
		if (key === HIDE_VIEWED_KEY) this.hideViewed = on;
		else if (key === COMMENTED_KEY) this.onlyCommented = on;
		else if (key === HIDE_RENAMED_KEY) this.hideRenamed = on;
		else if (key === SINCE_KEY) this.sinceLastViewed = on;
		else if (key === OWNED_KEY) this.onlyOwned = on;
		else this.asList = on;
		await this.context.globalState.update(key, on);
		vscode.commands.executeCommand("setContext", key, on);
		if (key === SINCE_KEY) this.updateRangeContext();
		this.redraw();
		if (key === SINCE_KEY) await this.findSince();
	}

	// A symlink or submodule in the worktree, as git would keep it now
	async keptHere(local) {
		try {
			if (fs.lstatSync(local).isSymbolicLink()) return fs.readlinkSync(local);
		} catch {
			return "";
		}
		const { err, out } = await this.run("git", ["-C", local, "rev-parse", "HEAD"]);
		return err ? "" : `Subproject commit ${out.trim()}\n`;
	}

	async provideTextDocumentContent(uri) {
		const { dir, ref } = JSON.parse(uri.query);
		if (!ref) return "";
		if (ref === LOCAL_REF) return this.keptHere(path.join(dir, uri.path.slice(1)));
		const { err, out } = await gitBytes(dir, ["show", `${ref}:${uri.path.slice(1)}`]);
		if (!err) return textOf(out);
		// A submodule's commit isn't in this repository, so git can't show it
		const entry = await this.run("git", ["-C", dir, "ls-tree", ref, "--", uri.path.slice(1)]);
		const submodule = (entry.out || "").match(/^160000 commit ([0-9a-f]+)\t/);
		return submodule ? `Subproject commit ${submodule[1]}\n` : "";
	}

	// Files marked viewed or not: the boxes and the list's bar change at
	// once, then GitHub is told in one request; one GitHub refuses goes back. The file in
	// front, when it's one of them and unticked, opens again as its row now
	// would; a ticked one stays as it is.
	async setViewed(paths, viewed) {
		const detail = this.detail;
		if (!detail || !this.owner.source || this.merged) return;
		const changed = detail.files.filter((f) => paths.includes(f.path) && f.viewed !== viewed);
		if (!changed.length) return;
		for (const file of changed) {
			file.viewed = viewed;
			if (this.asking) this.ticked.set(file.path, viewed);
		}
		const before = this.viewedAt();
		const at = { oid: detail.headOid, at: new Date().toISOString() };
		this.keepViewedAt(Object.fromEntries(changed.map((f) => [f.path, viewed ? at : undefined])));
		this.viewedChanged();
		const front = !viewed && this.reopenFront(changed);
		const answer = await this.owner.source.setViewedMany(detail.id, changed.map((f) => f.path), viewed);
		const refused = answer.refused.map(([p, error]) => [changed.find((f) => f.path === p), error]);
		if (!refused.length) return;
		for (const [file] of refused) {
			const now = this.detail && this.detail.files.find((f) => f.path === file.path);
			if (now) now.viewed = !viewed;
			if (this.ticked) this.ticked.delete(file.path);
		}
		this.keepViewedAt(Object.fromEntries(refused.map(([f]) => [f.path, before[f.path]])));
		this.viewedChanged();
		if (front) await front.catch(() => undefined).then(() => this.reopenFront(refused.map(([f]) => f)));
		vscode.window.showErrorMessage(`Couldn't mark ${refused.length === 1 ? refused[0][0].path : `${refused.length} files`} ${viewed ? "viewed" : "not viewed"}: ${refused[0][1]}`);
	}

	// While Since You Viewed Each File decides what a file opens, the file
	// in front among these opened again, keeping focus where it is
	reopenFront(files) {
		if (!this.sinceLastViewed || this.merged || this.rangeChanges()) return undefined;
		const current = this.activeFile();
		if (!current || !files.some((f) => f.path === current)) return undefined;
		return Promise.resolve(this.openFile(current, { preserveFocus: true }));
	}

	viewedChanged() {
		this.saveCache();
		this.progressChanged();
		this.findSince();
		this.filesChanged.fire();
		this.updateContext(true);
		this.updateGeneratedContext();
	}

	// The list's bar for this pull request follows the boxes
	progressChanged() {
		const pr = this.pr;
		if (!pr || !this.detail || pr.number !== this.detail.number || this.merged) return;
		pr.files = this.detail.files.length;
		pr.viewed = this.detail.files.filter((f) => f.viewed).length;
		this.owner.saveList();
		this.owner.show();
	}

	// The file of the diff in front, when it was opened from these views
	activeFile() {
		const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
		const input = tab && tab.input;
		if (input instanceof vscode.TabInputTextDiff && input.original.scheme === SCHEME) return JSON.parse(input.original.query).file;
		if (isRenderedPage(input)) return this.pageFile;
		if (input instanceof vscode.TabInputWebview && input.viewType.endsWith(NOTE_VIEW) && this.notePanel) return this.notePanel.file;
		if (input instanceof vscode.TabInputWebview && input.viewType.endsWith(IMAGE_VIEW) && this.imagePanel) return this.imagePanel.file;
		if (input instanceof vscode.TabInputWebview && input.viewType.endsWith(PDF_VIEW) && this.pdfPanel) return this.pdfPanel.file;
		const view = this.fileViews.inFront();
		if (view) return view.path;
		const alone = (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom) && input.uri;
		if (!alone || !this.openedAlone.has(alone.toString())) return undefined;
		return alone.scheme === SCHEME ? JSON.parse(alone.query).file : path.relative(this.owner.dir, alone.fsPath).split(path.sep).join("/");
	}

	// The file of the rendered page in front, which Markdown Diff draws in
	// place of a Markdown file's diff: asked of Markdown Diff, as the page's
	// tab names no file. Its old side is ours when it was opened from Files.
	async findPageFile() {
		const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
		if (!isRenderedPage(tab && tab.input)) return (this.pageFile = undefined);
		const page = await Promise.resolve(vscode.commands.executeCommand("markdownDiff.activePage")).catch(() => undefined);
		const original = page && vscode.Uri.parse(page.original);
		this.pageFile = original && original.scheme === SCHEME ? JSON.parse(original.query).file : undefined;
		return this.pageFile;
	}

	recordVisit(filePath) {
		const number = this.detail && this.detail.number;
		if (this.visits.number !== number) this.visits = { number, entries: [], at: -1 };
		const visits = this.visits;
		this.savePlace();
		if (visits.entries[visits.at] && visits.entries[visits.at].path === filePath) return;
		visits.entries = visits.entries.slice(0, visits.at + 1).concat({ path: filePath });
		if (visits.entries.length > MAX_VISITS) visits.entries = visits.entries.slice(-MAX_VISITS);
		visits.at = visits.entries.length - 1;
		this.visitContext();
	}

	// Where the cursor and scroll were in the file being left, put back when
	// Cmd+[ or Cmd+] returns to it
	savePlace() {
		const entry = this.visits.entries[this.visits.at];
		const editor = vscode.window.activeTextEditor;
		if (!entry || !editor || this.activeFile() !== entry.path) return;
		const input = (vscode.window.tabGroups.activeTabGroup.activeTab || {}).input || {};
		const uri = editor.document.uri.toString();
		if (![input.original, input.modified, input.uri].some((side) => side && side.toString() === uri)) return;
		const top = editor.visibleRanges && editor.visibleRanges[0];
		entry.place = { uri: editor.document.uri.toString(), line: editor.selection.active.line, character: editor.selection.active.character, top: top ? top.start.line : undefined };
	}

	restorePlace(entry) {
		const place = entry.place;
		if (!place) return;
		const editor = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === place.uri);
		if (!editor) return;
		const at = new vscode.Position(place.line, place.character);
		editor.selection = new vscode.Selection(at, at);
		if (place.top !== undefined) editor.revealRange(new vscode.Range(place.top, 0, place.top, 0), vscode.TextEditorRevealType.AtTop);
	}

	// Cmd+[ and Cmd+] in a file opened from these views: the spot before or
	// after, in this file or the one opened before or after it; past either
	// end, VS Code's own Go Back or Go Forward
	async stepVisit(step) {
		const visits = this.visits;
		const current = this.activeFile();
		if (current && visits.entries[visits.at] && visits.entries[visits.at].path !== current) {
			const found = visits.entries.map((e) => e.path).lastIndexOf(current);
			if (found >= 0) visits.at = found;
		}
		const to = visits.at + step;
		if (visits.number !== (this.detail && this.detail.number) || to < 0 || to >= visits.entries.length) {
			return vscode.commands.executeCommand(step < 0 ? "workbench.action.navigateBack" : "workbench.action.navigateForward");
		}
		this.savePlace();
		visits.at = to;
		this.visitContext();
		const entry = visits.entries[to];
		if (entry.path !== current) await this.openFile(entry.path, { visit: false, asFile: !!this.fileViews.inFront() });
		this.restorePlace(entry);
	}

	// A jump of the cursor in the file in front, as VS Code's Go Back counts
	// one: a go-to, a click on another line, or a move of JUMP_LINES or more.
	// Smaller moves update where the file's last spot is.
	onSelection(event) {
		const visits = this.visits;
		const entry = visits.entries[visits.at];
		const current = this.activeFile();
		if (!entry || !current || entry.path !== current || visits.number !== (this.detail && this.detail.number)) return;
		const editor = event.textEditor;
		const selection = event.selections[0];
		const top = editor.visibleRanges && editor.visibleRanges[0];
		const place = { uri: editor.document.uri.toString(), line: selection.active.line, character: selection.active.character, top: top ? top.start.line : undefined };
		if (event.kind === undefined) return entry.place || (entry.place = place);
		const last = entry.place;
		const kinds = vscode.TextEditorSelectionChangeKind;
		const moved = last && last.uri === place.uri ? Math.abs(place.line - last.line) : 0;
		const jump = moved > 0 && (event.kind === kinds.Command || (event.kind === kinds.Mouse && selection.isEmpty) || moved >= JUMP_LINES);
		if (!jump) return (entry.place = place);
		visits.entries = visits.entries.slice(0, visits.at + 1).concat({ path: current, place });
		if (visits.entries.length > MAX_VISITS) visits.entries = visits.entries.slice(-MAX_VISITS);
		visits.at = visits.entries.length - 1;
		this.visitContext();
	}

	visitContext() {
		const { entries, at } = this.visits;
		vscode.commands.executeCommand("setContext", "pullRequests.canGoBackFile", at > 0);
		vscode.commands.executeCommand("setContext", "pullRequests.canGoForwardFile", at >= 0 && at < entries.length - 1);
	}

	// Cmd+Enter: the file in front marked viewed, then the next file not yet
	// viewed opened, passing over the ones Cmd+E does; with none left, the
	// pull request's block in front. On a merged or closed pull request,
	// which can't be marked, the next file Cmd+E would open.
	async markViewedAndNext() {
		const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
		if (isRenderedPage(tab && tab.input)) await this.findPageFile();
		const current = this.activeFile();
		if (!current || !this.detail) return;
		if (this.merged) {
			const order = filesInOrder(this.detail.files, this.asList);
			const reached = this.reachedFiles();
			const next = order.slice(order.findIndex((f) => f.path === current) + 1).find(reached);
			return next ? this.openFile(next.path) : vscode.commands.executeCommand("pullRequests.block.focus");
		}
		const asFile = !!this.fileViews.inFront();
		await this.setViewed([current], true);
		const next = nextUnviewed(this.detail.files, current, this.asList, this.reachedFiles());
		if (next) return this.openFile(next.path, { asFile });
		vscode.window.showInformationMessage(nextUnviewed(this.detail.files, current, this.asList) ? "All shown files viewed" : "All files viewed");
		return vscode.commands.executeCommand("pullRequests.block.focus");
	}

	// Whether the file in front was opened from these views, for Cmd+Enter,
	// and whether it's marked viewed, for its Mark as Viewed button
	updateContext(force) {
		const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
		if (!isRenderedPage(tab && tab.input)) return (this.contextAsk = undefined), this.applyContext(force);
		// The page may say it's in front a while after its tab does, longest
		// the first time, while Markdown Diff starts; asked again until it
		// does, unless another tab comes in front first
		const asked = (this.contextAsk = {});
		const ask = async (waits) => {
			const file = await this.findPageFile();
			if (file || !waits.length || this.contextAsk !== asked) return;
			await new Promise((r) => setTimeout(r, waits[0]));
			return ask(waits.slice(1));
		};
		return ask([150, 300, 600, 1200, 2400]).then(() => this.contextAsk === asked && this.applyContext(force));
	}

	applyContext(force) {
		const active = this.activeFile();
		const inDiff = !!active;
		const file = active && this.detail && this.detail.files.find((f) => f.path === active);
		const viewed = !!(file && file.viewed);
		const inFile = !!this.fileViews.inFront();
		const canShowFile = !!this.diffAsFile();
		if (!force && inDiff === this.inDiff && viewed === this.activeViewed && inFile === this.inFile && canShowFile === this.canShowFile) return;
		this.inFile = inFile;
		this.canShowFile = canShowFile;
		vscode.commands.executeCommand("setContext", "pullRequests.inFileView", inFile);
		vscode.commands.executeCommand("setContext", "pullRequests.canShowFile", canShowFile);
		this.inDiff = inDiff;
		this.activeViewed = viewed;
		vscode.commands.executeCommand("setContext", "pullRequests.activeFileViewed", viewed);
		vscode.commands.executeCommand("setContext", IN_DIFF_KEY, inDiff);
	}

	register() {
		const files = {
			getChildren: (n) => this.fileChildren(n),
			getTreeItem: (n) => this.fileItem(n),
			getParent: (n) => this.rowParents && this.rowParents.get(n),
			onDidChangeTreeData: this.filesChanged.event,
		};
		this.filesView = vscode.window.createTreeView("pullRequests.files", { treeDataProvider: files, showCollapseAll: false, manageCheckboxStateManually: true });
		const changes = { getChildren: (n) => (n ? [] : this.changesRows()), getTreeItem: (row) => this.changesItem(row), onDidChangeTreeData: this.changesChanged.event };
		this.changesView = vscode.window.createTreeView("pullRequests.changesFrom", { treeDataProvider: changes, manageCheckboxStateManually: true });
		// Showing Files asks GitHub again, at most once every REFRESH_GAP_MS
		// for the same pull request
		const shown = (e) => e.visible && this.pr && !quiet() && this.changedSince(this.pr) && this.asked(this.key) && this.refresh();
		this.context.subscriptions.push(
			this.filesView,
			this.changesView,
			this.endingTypes.old,
			this.endingTypes.now,
			vscode.window.onDidChangeVisibleTextEditors(() => this.markEndings()),
			// One box at a time, as a tick can only add or take away one commit
			this.changesView.onDidChangeCheckboxState((e) => {
				for (const [row, state] of e.items) if (row.oid) return this.tickCommit(row.oid, state === vscode.TreeItemCheckboxState.Checked);
			}),
			vscode.commands.registerCommand("pullRequests.tickCommit", (oid, ticked) => this.tickCommit(oid, ticked)),
			vscode.commands.registerCommand("pullRequests.showChangesFrom", (pick) => this.showChangesFrom(pick)),
			this.filesView.onDidChangeVisibility(shown),
			this.filesView.onDidChangeCheckboxState((e) => {
				const ticked = new Map();
				for (const [node, state] of e.items) for (const file of filesUnder(node)) ticked.set(file.path, state === vscode.TreeItemCheckboxState.Checked);
				for (const viewed of [true, false]) this.setViewed([...ticked].filter(([, v]) => v === viewed).map(([p]) => p), viewed);
			}),
			vscode.window.registerFileDecorationProvider({ provideFileDecoration: (uri) => this.provideFileDecoration(uri), onDidChangeFileDecorations: this.decorationsChanged.event }),
			vscode.workspace.registerTextDocumentContentProvider(SCHEME, { provideTextDocumentContent: (uri) => this.provideTextDocumentContent(uri) }),
			// A side of a diff from these views as bytes, for a page that draws
			// a binary file, as the text provider gives only text
			vscode.commands.registerCommand("pullRequests.readBytes", (uri) => this.readBytes(uri)),
			vscode.commands.registerCommand("pullRequests.openFile", (filePath) => this.openFile(filePath)),
			vscode.commands.registerCommand("pullRequests.openWholeDiff", (filePath) => this.openFile(filePath, { whole: true })),
			vscode.commands.registerCommand("pullRequests.refreshThisPullRequest", () => (this.refreshEverything ? this.refreshEverything("thisPullRequest") : this.refreshAll())),
			vscode.commands.registerCommand("pullRequests.pull", () => this.pull()),
			vscode.commands.registerCommand("pullRequests.markViewed", () => {
				const file = this.activeFile();
				return file && this.setViewed([file], true);
			}),
			vscode.commands.registerCommand("pullRequests.markGeneratedViewed", () => this.markGeneratedViewed()),
			vscode.commands.registerCommand("pullRequests.loadHeldDiff", (filePath) => this.loadHeld(filePath)),
			vscode.commands.registerCommand("pullRequests.openHeldFile", (filePath) => this.openHeldFile(filePath)),
			vscode.commands.registerCommand("pullRequests.markFileViewed", (filePath) => filePath && this.setViewed([filePath], true)),
			vscode.commands.registerCommand("pullRequests.markNotViewed", () => {
				const file = this.activeFile();
				return file && this.setViewed([file], false);
			}),
			// Space on a file in Files ticks or unticks it, as its box does
			vscode.commands.registerCommand("pullRequests.toggleViewedInFiles", (node) => {
				if (!node || node.kind !== "file") return;
				return this.setViewed([node.file.path], !node.file.viewed);
			}),
			vscode.commands.registerCommand("pullRequests.openLocalFile", (arg) => this.openLocalFile(arg)),
			vscode.commands.registerCommand("pullRequests.exportPdf", (arg) => this.exportFile(arg, "pdf")),
			vscode.commands.registerCommand("pullRequests.exportText", (arg) => this.exportFile(arg, "text")),
			vscode.commands.registerCommand("pullRequests.exportChanges", (arg) => this.exportFileChanges(arg)),
			vscode.commands.registerCommand("pullRequests.openFileOnGitHub", (arg) => this.openFileOnGitHub(arg)),
			vscode.commands.registerCommand("pullRequests.copyGitHubFileLink", (arg) => this.copyGitHubFileLink(arg)),
			vscode.commands.registerCommand("pullRequests.copyGitHubPullRequestFileLink", (arg) => this.copyGitHubPullRequestFileLink(arg)),
			vscode.commands.registerCommand("pullRequests.openDiffOnGitHub", (arg) => this.openDiffOnGitHub(arg)),
			vscode.commands.registerCommand("pullRequests.openFolderOnGitHub", (node) => this.openFolderOnGitHub(node)),
			vscode.commands.registerCommand("pullRequests.copyGitHubFolderLink", (node) => this.copyGitHubFolderLink(node)),
			vscode.commands.registerCommand("pullRequests.exportFolderZip", (node) => this.exportFolderZip(node)),
			vscode.commands.registerCommand("pullRequests.openOriginalFile", (arg) => this.openOriginalFile(arg)),
			vscode.commands.registerCommand("pullRequests.compareHeadWithLocal", (arg) => this.compareHeadWithLocal(arg)),
			vscode.commands.registerCommand("pullRequests.openAllChanges", () => this.openAllChanges()),
			vscode.commands.registerCommand("pullRequests.openChangesSince", (since, head, number) => this.openChangesSince(since, head, number)),
			vscode.commands.registerCommand("pullRequests.openDiffFromEditor", () => this.openDiffFromEditor()),
			vscode.commands.registerCommand("pullRequests.showInFile", () => this.showInFile()),
			vscode.commands.registerCommand("pullRequests.showAsDiff", () => this.fileViews.toDiff()),
			...FOLDS.map((f) => vscode.commands.registerCommand(f.own, () => this.foldInFile(f.command))),
			vscode.commands.registerCommand("pullRequests.peekRemoved", (...args) => this.fileViews.peek(...args)),
			vscode.commands.registerCommand("pullRequests.closeEditors", () => this.closeEditors()),
			vscode.commands.registerCommand("pullRequests.showCommits", () => this.showCommits()),
			vscode.commands.registerCommand("pullRequests.showChecks", () => this.showChecks()),
			vscode.commands.registerCommand("pullRequests.viewFilesAsList", () => this.setFilesOption(AS_LIST_KEY, true)),
			vscode.commands.registerCommand("pullRequests.viewFilesAsTree", () => this.setFilesOption(AS_LIST_KEY, false)),
			vscode.commands.registerCommand("pullRequests.pickCommitRange", () => this.pickCommitRange()),
			vscode.commands.registerCommand("pullRequests.pickCommitRangeOn", () => this.pickCommitRange()),
			vscode.commands.registerCommand("pullRequests.compareFrom", (node) => this.compareFrom(node)),
			vscode.commands.registerCommand("pullRequests.stopComparing", () => this.setRange(undefined)),
			vscode.commands.registerCommand("pullRequests.filterFiles", () => this.filterMenu()),
			vscode.commands.registerCommand("pullRequests.filterFilesOn", () => this.filterMenu()),
			vscode.commands.registerCommand("pullRequests.filterFilesByName", () => this.filterFiles()),
			vscode.commands.registerCommand("pullRequests.clearFilesFilter", () => this.clearFilters()),
			vscode.commands.registerCommand("pullRequests.markViewedAndNext", () => this.markViewedAndNext()),
			vscode.commands.registerCommand("pullRequests.nextFile", (args) => this.stepFile(1, args)),
			vscode.commands.registerCommand("pullRequests.previousFile", (args) => this.stepFile(-1, args)),
			vscode.commands.registerCommand("pullRequests.goBackFile", () => this.stepVisit(-1)),
			vscode.commands.registerCommand("pullRequests.goForwardFile", () => this.stepVisit(1)),
			vscode.window.tabGroups.onDidChangeTabs(() => this.updateContext()),
			vscode.window.onDidChangeActiveTextEditor(() => this.updateContext()),
			vscode.window.onDidChangeTextEditorSelection((event) => this.onSelection(event)),
			this.owner.listChanged.event(() => this.sync()),
			this.owner.branchChanged.event(() => this.sync()),
			this.owner.headChanged.event(() => this.headMoved()),
		);
		vscode.commands.executeCommand("setContext", HIDE_VIEWED_KEY, this.hideViewed);
		vscode.commands.executeCommand("setContext", AS_LIST_KEY, this.asList);
		vscode.commands.executeCommand("setContext", COMMENTED_KEY, this.onlyCommented);
		vscode.commands.executeCommand("setContext", HIDE_RENAMED_KEY, this.hideRenamed);
		vscode.commands.executeCommand("setContext", SINCE_KEY, this.sinceLastViewed);
		vscode.commands.executeCommand("setContext", OWNED_KEY, this.onlyOwned);
		this.updateRangeContext();
		this.updateFilterContext();
		this.watchSeen();
		this.sync();
		this.headMoved(true);
	}

	// A thread opened in either extension clears its file's dot: the shared
	// last-seen file's folder watched, the dots found again a moment after
	watchSeen() {
		const seen = this.owner.seen;
		if (!seen) return;
		let waiting;
		const watch = seen.watch(() => {
			clearTimeout(waiting);
			waiting = setTimeout(() => this.findFresh() && this.redraw(), 200);
		});
		this.context.subscriptions.push({ dispose: () => (clearTimeout(waiting), watch.dispose()) });
	}
}

module.exports = { ThisPullRequest, textOf, fileTree, filesUnder, filesInOrder, nextUnviewed, hasNewComments, commitFiles, mergedRef, SCHEME, IN_DIFF_KEY };
