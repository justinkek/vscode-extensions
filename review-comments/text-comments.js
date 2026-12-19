// A pull request's review threads in text editors and text diffs, through
// VS Code's own comment boxes, from the same saved review as the rendered
// page: a thread shows on the pull request's file in the worktree, on the
// base side of a diff from the This Pull Request side bar, and on the commit
// it was left on when it's outdated. The boxes take comments, replies, edits,
// deletions, resolving and reopening, and apply a suggested change, as the
// page does, with reactions, a comment hidden on GitHub folded to a note,
// and a file attached from disk, pasted or dropped. The GitHub Pull Requests extension draws its own boxes on the
// same files, so these show only while it isn't there, unless
// reviewComments.textComments says otherwise.
const { threadsOf, onShownLines, signedMarkdownImages } = require("../shared/review/comments");
const { suggestionParts, lineBreaks } = require("../shared/suggestion");
const { withUploadedMarkdownImages } = require("../shared/upload");
const { unify, lineMover, pairedLines } = require("../shared/review/head-lines");
const { confirmDiscardReview } = require("../shared/confirm");
const { threadSince, newCount } = require("../shared/seen");
const { sendOnce } = require("../shared/review/once");
const { sendsOf } = require("../shared/review/sends");
const { FOCUS_GAP_MS } = require("../shared/refresh-gap");
const { quiet } = require("../shared/github-limit");
const { withThread, withReply, withEdit, withoutComment, postedThread, threadIdIn, HIDE_REASONS } = require("../shared/review/review");
const { REACTIONS } = require("../shared/review/thread-html");
const { newIssueUrl } = require("../shared/comment-links");
const { askFinish, openFinishBox, pendingCount } = require("../shared/review/finish-review");

const CONTROLLER = "reviewComments.text";
const GITHUB_EXTENSION = "GitHub.vscode-pull-request-github";
// Set while you have a pending review, for the reply box's buttons
const REVIEWING_KEY = "reviewComments.reviewing";
// Set while the text editor in front is a pull request file, for Comment on
// File in its menus
const PR_FILE_KEY = "reviewComments.textPrFile";
// Coming back to the window loads the threads again at most this often, as
// the rendered page does
const FOCUS_MS = FOCUS_GAP_MS;
// How long a thread asked to open may take to be drawn
const OPENING_MS = 15000;
// Typing in a pull request file works out its comment lines and its lines
// not on GitHub again once it pauses this long
const EDIT_MS = 300;
const NOT_PUSHED = "Not on GitHub yet - push to comment here";
// The context of a thread whose box is being sent, after its resolved or
// unresolved, or of a comment whose edit is being saved, which turns its
// buttons off (each command's enablement in package.json)
const SENDING = "sending";
const sendingContext = (was) => (was ? `${was}-${SENDING}` : SENDING);

// Whether these boxes show: "on" and "off" say so, and "auto" shows them
// only while the GitHub Pull Requests extension isn't installed or is off
function textCommentsOn(setting, githubExtension) {
	if (setting === "on") return true;
	if (setting === "off") return false;
	return !githubExtension;
}

function textCommentsSetting(configuration) {
	const own = configuration("reviewComments").inspect("textComments") || {};
	const chosen = [own.workspaceFolderValue, own.workspaceValue, own.globalValue].find((value) => value !== undefined);
	if (chosen !== undefined) return chosen;
	return configuration("markdownDiff").get("textComments", configuration("reviewComments").get("textComments", "auto"));
}

// The new side's line ranges in a unified diff, 1-based [start, end]: the
// lines GitHub takes a comment on. A file the diff adds is all one hunk.
function hunkLines(diff) {
	const ranges = [];
	for (const m of String(diff).matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
		const start = Number(m[1]);
		const count = m[2] === undefined ? 1 : Number(m[2]);
		if (count > 0) ranges.push([start, start + count - 1]);
	}
	return ranges;
}

// The old side's line ranges in a unified diff, 1-based [start, end]: the
// base's removed lines and the lines around them, which GitHub takes a
// comment on too. A file the diff deletes is all one hunk.
function oldHunkLines(diff) {
	const ranges = [];
	for (const m of String(diff).matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/gm)) {
		const start = Number(m[1]);
		const count = m[2] === undefined ? 1 : Number(m[2]);
		if (count > 0) ranges.push([start, start + count - 1]);
	}
	return ranges;
}

// A comment's body for its box: its text as Markdown, and each suggested
// change as the lines it replaces and the lines it suggests, as a diff
function commentMarkdown(body, replaced) {
	return suggestionParts(body)
		.map((p) => {
			if (!p.suggestion) return lineBreaks(p.text.trim());
			const lines = [...(replaced || []).map((l) => `- ${l}`), ...p.suggestion.map((l) => `+ ${l}`)];
			return ["**Suggested change**", "", "```diff", ...lines, "```"].join("\n");
		})
		.join("\n\n");
}

// The threads on a document: a place is { path, side, outdated }, side
// "right" for the file now (or at the outdated commit) and "left" for the
// base. An outdated thread shows at the commit it was left on, and on the
// file now at the line it was left on, as the rendered page shows it.
function threadsOn(threads, place) {
	return threadsOf(threads, place.path, place.outdated).filter((t) => t.side === place.side);
}

// What a comment's menus offer, read by package.json's when clauses: a
// comment hidden on GitHub is "folded" while its note shows, "unfolded" once
// its text does. An outdated thread on the file now is only replied to and
// resolved there: its comments offer no edit, deletion, hiding or suggestion.
const commentContext = (c, suggests, unfolded, readOnly) =>
	[!readOnly && c.canEdit && "canEdit", !readOnly && c.canDelete && "canDelete", !readOnly && c.canMinimize && (c.minimized ? "canUnminimize" : "canMinimize"), !readOnly && suggests && "hasSuggestion", c.pending && "pending", c.minimized && (unfolded ? "unfolded" : "folded")]
		.filter(Boolean)
		.join(" ") || "none";

// A hidden comment folded to one line saying why, in the rendered page's
// words, with a link that shows it again on GitHub when you can
const hiddenNote = (c) =>
	`*This comment was marked as ${c.minimized}.*` + (c.canMinimize ? ` · [Unhide](command:reviewComments.text.unminimize?${encodeURIComponent(JSON.stringify([c.id]))})` : "");

// A reaction's picture for VS Code's reaction bar, which shows a picture
// and not text: the emoji drawn in a square
const emojiIcon = (emoji) =>
	`data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><text x="8" y="13" font-size="13" text-anchor="middle">${emoji}</text></svg>`)}`;

// A comment's reactions as VS Code's reaction bar takes them: every one of
// GitHub's, so its picker offers them all, with how many and whether you
// gave it. A comment in your pending review takes none
function reactionsOf(c, toIcon) {
	if (c.pending) return [];
	const given = new Map((c.reactions || []).map((r) => [r.content, r]));
	return Object.entries(REACTIONS).map(([content, emoji]) => ({
		label: emoji,
		iconPath: toIcon(emojiIcon(emoji)),
		count: given.has(content) ? given.get(content).count : 0,
		authorHasReacted: !!(given.has(content) && given.get(content).mine),
		content,
	}));
}

// The people in a thread, in the order they first wrote: "sam", "sam and
// me", "sam, me and kim"
function participants(comments) {
	const names = [...new Set(comments.map((c) => c.author || "ghost"))];
	return names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// A resolved thread's title, read folded as the rendered page's "Resolved:
// author - summary": who started it and the first line they wrote
function resolvedLabel(comments) {
	const first = comments[0] || {};
	const line = String(first.body || "")
		.split("\n")
		.map((l) => l.trim())
		.find(Boolean);
	return ["Resolved", [first.author || "ghost", line].filter(Boolean).join(" - ")].join(" · ");
}

// A file's type for GitHub's upload, from its name
const FILE_TYPES = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	svg: "image/svg+xml",
	mp4: "video/mp4",
	mov: "video/quicktime",
	pdf: "application/pdf",
	txt: "text/plain",
	log: "text/plain",
	zip: "application/zip",
};
const typeOf = (name) => FILE_TYPES[String(name).split(".").pop().toLowerCase()] || "application/octet-stream";

// The kind a pasted or dropped file's link is given: VS Code's own Markdown
// paste, which would save the file next to the box's document and fail, as
// that document is in memory only, gives way to an edit of this kind
const ATTACH_KIND = ["markdown", "link", "image", "attachment"];
const ATTACH_MIMES = ["files", "image/*"];

class TextComments {
	// deps: {
	//   placeOf(uri, head): the document's pull request and path, or
	//     undefined: { folder, owner, repo, number, path, side, outdated,
	//     canAdd, hunks, hunksAt }; hunksAt, for a file in the worktree, the
	//     head its hunks number lines at, head when given
	//   saved(pr): the review as last saved, or undefined
	//   load(pr, fresh): the review loaded from GitHub
	//   run(folder): gh, run in folder
	//   watchers: a Set the review loads call with (key, review)
	//   keyOf(pr): a review's key
	//   applySuggestion(uri, suggestion)
	//   seen: the shared last-seen file, or undefined
	//   seenKeyOf(pr): a pull request's entry in it
	//   postSingle(pr, { start, end, side, body }): a comment posted at once
	//   headText(pr, head): the file at the pull request's head, optional
	// }
	constructor(vscode, deps) {
		this.vscode = vscode;
		this.deps = { sends: sendsOf(undefined, deps.review), ...deps };
		// Documents with threads drawn: uri -> { place, threads: Map(id -> thread) }
		this.documents = new Map();
		this.reviews = new Map();
		// What each of VS Code's thread objects stands for, kept beside it, as
		// those objects take no fields of their own: { prThread, place, uri, editing }
		this.meta = new WeakMap();
		// Comments, replies and edits sent, each once
		this.sends = sendOnce();
		// The comments hidden on GitHub whose text you asked to see
		this.unfolded = new Set();
	}

	start(context) {
		const vscode = this.vscode;
		this.controller = vscode.comments.createCommentController(CONTROLLER, "Pull Request");
		this.controller.options = { prompt: "Comment, or start a review", placeHolder: "Leave a comment" };
		this.controller.reactionHandler = (comment, reaction) => this.react(comment, reaction);
		this.controller.commentingRangeProvider = {
			provideCommentingRanges: async (document) => {
				const place = await this.placeOf(document.uri);
				if (!place || !place.canAdd) return [];
				const lines = await this.commentLines(document, place);
				return lines.map(([start, end]) => new vscode.Range(start - 1, 0, Math.min(end, document.lineCount) - 1, 0));
			},
		};
		// A line of a pull request file in the worktree edited here and not yet
		// pushed: GitHub has no line for it, so it takes no comment
		this.notPushed = vscode.window.createTextEditorDecorationType({
			isWholeLine: true,
			borderWidth: "0 0 0 3px",
			borderStyle: "solid",
			borderColor: new vscode.ThemeColor("editorWarning.foreground"),
			overviewRulerColor: new vscode.ThemeColor("editorWarning.foreground"),
			...(vscode.OverviewRulerLane ? { overviewRulerLane: vscode.OverviewRulerLane.Left } : {}),
		});
		const watch = (key, loaded) => this.reviewChanged(key, loaded);
		this.deps.watchers.add(watch);
		context.subscriptions.push(
			this.controller,
			this.notPushed,
			vscode.workspace.onDidChangeTextDocument((e) => this.edited(e.document)),
			vscode.workspace.onDidSaveTextDocument((doc) => this.edited(doc)),
			{ dispose: () => this.deps.watchers.delete(watch) },
			vscode.window.onDidChangeVisibleTextEditors(() => this.showVisible()),
			vscode.window.onDidChangeActiveTextEditor((editor) => this.markActive(editor)),
			// @-mentions while typing in a comment box, whose text VS Code keeps
			// in a document of its own scheme
			vscode.languages.registerCompletionItemProvider({ scheme: "comment" }, { provideCompletionItems: (doc, position) => this.mentions(doc, position) }, "@"),
			...this.pasteProviders(),
			vscode.workspace.onDidCloseTextDocument((doc) => this.forget(doc.uri)),
			// Back to the window: asked again, at most every FOCUS_MS
			vscode.window.onDidChangeWindowState((w) => {
				if (!w.focused || quiet() || Date.now() - (this.focusLoaded || 0) < FOCUS_MS) return;
				this.focusLoaded = Date.now();
				this.showVisible();
			}),
			...this.commands(),
		);
		this.showVisible();
		this.markActive(vscode.window.activeTextEditor);
	}

	// Whether the editor in front is a pull request file taking comments
	async markActive(editor) {
		const place = editor && editor.document && (await this.placeOf(editor.document.uri));
		const on = !!(place && !place.outdated);
		if (editor !== this.vscode.window.activeTextEditor && editor) return;
		this.vscode.commands.executeCommand("setContext", PR_FILE_KEY, on);
	}

	// A comment on the whole file, from the editor's menus: an empty box at
	// the top of the file, above its first line, as GitHub shows a file's
	// comments. It is the box a line takes, so it is written, previewed and
	// sent as one: Add Comment, Start Review or Add Review Comment.
	async commentOnFile(target) {
		const vscode = this.vscode;
		const editor = vscode.window.activeTextEditor;
		const uri = target && target.scheme ? target : editor && editor.document.uri;
		const place = uri && (await this.placeOf(uri));
		if (!place || place.outdated) return void vscode.window.showErrorMessage("This file isn't in the pull request.");
		// One empty box per file: asked again, the one already open is shown
		const open = this.fileBoxes && this.fileBoxes.get(String(uri));
		if (open && !open.comments.length) {
			open.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
			return open;
		}
		const thread = this.controller.createCommentThread(uri, undefined, []);
		thread.canReply = true;
		thread.label = "Comment on File";
		thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
		Object.assign(this.about(thread), { place, uri, file: true });
		if (!this.fileBoxes) this.fileBoxes = new Map();
		this.fileBoxes.set(String(uri), thread);
		return thread;
	}

	// The pull request a review action is on: the thread's, from its title
	// bar, else the file in front's, else any file drawn
	async reviewPlace(thread) {
		const about = thread && this.meta.has(thread) ? this.about(thread) : {};
		if (about.place) return about.place;
		const editor = this.vscode.window.activeTextEditor;
		const place = editor && editor.document && (await this.placeOf(editor.document.uri));
		if (place) return place;
		const drawn = [...this.documents.values()][0];
		return drawn && drawn.place;
	}

	// Your pending review finished in the overview's review box, else in
	// place with the choices asked here: Comment, Approve
	// or Request changes with an overall comment, or Discard review
	async submitReview(thread) {
		const vscode = this.vscode;
		const place = await this.reviewPlace(thread);
		const review = place && this.review(place);
		if (!review || !review.pendingReview) return void vscode.window.showInformationMessage("You have no review in progress.");
		if (await openFinishBox(vscode, { folder: place.folder, number: place.number })) return;
		const chosen = await askFinish(vscode, { yours: review.yours, pending: pendingCount(review) });
		if (!chosen) return;
		if (chosen.discard) return void (await this.act(place, "discard", "Review discarded", () => this.deps.sends.discard(this.deps.run(place.folder), review)));
		await this.act(place, "review", "Review submitted", () => this.deps.sends.submit(this.deps.run(place.folder), review, chosen.event, chosen.body));
	}

	// Your pending review deleted on GitHub with every comment in it, once
	// you say so
	async discardReview(thread) {
		const vscode = this.vscode;
		const place = await this.reviewPlace(thread);
		const review = place && this.review(place);
		if (!review || !review.pendingReview) return void vscode.window.showInformationMessage("You have no review in progress.");
		const count = (review.threads || []).flatMap((t) => t.comments.nodes).filter((c) => c.state === "PENDING").length;
		if (!(await confirmDiscardReview(vscode, count))) return;
		await this.act(place, "discard", "Review discarded", () => this.deps.sends.discard(this.deps.run(place.folder), review));
	}

	// The people to @-mention, for the pull request in front: those in its
	// threads first, then everyone who can be assigned in the repository,
	// asked of GitHub once per pull request. GitHub refusing leaves the ones
	// in the threads.
	peopleOf(place) {
		const key = this.deps.keyOf(place);
		if (!this.people) this.people = new Map();
		if (!this.people.has(key))
			this.people.set(
				key,
				Promise.resolve()
					.then(() => this.deps.review.people(this.deps.run(place.folder), place))
					.catch(() => []),
			);
		return this.people.get(key).then((assignable) => {
			const seen = new Map();
			for (const t of (this.review(place) || {}).threads || [])
				for (const c of t.comments.nodes) if (c.author && c.author.login && !seen.has(c.author.login)) seen.set(c.author.login, { login: c.author.login });
			for (const p of assignable || []) if (p && p.login) seen.set(p.login, { ...seen.get(p.login), ...p });
			return [...seen.values()];
		});
	}

	// The @-mentions offered at the cursor in a comment box, right after an @
	async mentions(doc, position) {
		const vscode = this.vscode;
		const before = doc.lineAt(position.line).text.slice(0, position.character);
		const typed = before.match(/(?:^|[^\w`])@([\w-]*)$/);
		if (!typed) return [];
		const place = await this.reviewPlace();
		if (!place) return [];
		const range = new vscode.Range(position.line, position.character - typed[1].length, position.line, position.character);
		return (await this.peopleOf(place)).map((p, i) => {
			const item = new vscode.CompletionItem({ label: p.login, description: p.name || undefined }, vscode.CompletionItemKind.User);
			Object.assign(item, { insertText: p.login, filterText: `${p.login} ${p.name || ""}`.trim(), sortText: String(i).padStart(4, "0"), range });
			return item;
		});
	}

	// The place of a document, asked once per document
	placeOf(uri) {
		const key = uri.toString();
		if (!this.places) this.places = new Map();
		if (!this.places.has(key)) this.places.set(key, Promise.resolve(this.deps.placeOf(uri)).catch(() => undefined));
		return this.places.get(key);
	}

	// A file in the worktree whose comment lines were worked out at an older
	// head than the pull request's now: asked again at the new head, then its
	// comment lines and its lines not on GitHub worked out again
	movePlace(uri, head) {
		const key = uri.toString();
		if (!this.moving) this.moving = new Map();
		if (this.moving.get(key) === head) return;
		this.moving.set(key, head);
		const asked = Promise.resolve(this.deps.placeOf(uri, head)).catch(() => undefined);
		this.places.set(key, asked);
		asked.then((place) => {
			if (!place || this.places.get(key) !== asked) return;
			const doc = this.documents.get(key);
			if (doc) doc.place = place;
			this.refreshLines(uri);
		});
	}

	// The document's lines taking new comments, 1-based [start, end]: the
	// place's hunks. A file in the worktree has its hunks numbered as the pull
	// request's head has them, moved onto the document's lines; a line edited
	// here and not yet pushed has no line on GitHub, so it takes none and is
	// marked
	async commentLines(document, place) {
		const uri = document.uri;
		const key = uri.toString();
		const entry = place.hunksAt && this.atHead(uri, place, place.hunksAt);
		const pairs = entry && pairedLines(await entry.read, document.getText());
		if (!pairs) {
			this.markNotPushed(uri, []);
			return place.hunks;
		}
		if (!this.mapped) this.mapped = new Set();
		this.mapped.add(key);
		const inHunk = (line) => place.hunks.some(([start, end]) => start <= line && line <= end);
		const lines = [];
		const notPushed = [];
		pairs.forEach((head, index) => {
			const line = index + 1;
			if (!head) notPushed.push(line);
			if (!head || !inHunk(head)) return;
			const last = lines.at(-1);
			if (last && last[1] === line - 1) last[1] = line;
			else lines.push([line, line]);
		});
		this.markNotPushed(uri, notPushed);
		return lines;
	}

	// The lines not on GitHub marked in every editor showing the document
	markNotPushed(uri, lines) {
		const key = uri.toString();
		if (!this.notPushedLines) this.notPushedLines = new Map();
		if (lines.length) this.notPushedLines.set(key, lines);
		else if (!this.notPushedLines.delete(key)) return;
		this.paintNotPushed(key);
	}

	paintNotPushed(only) {
		if (!this.notPushed) return;
		const vscode = this.vscode;
		const hover = new vscode.MarkdownString(NOT_PUSHED);
		for (const editor of vscode.window.visibleTextEditors || []) {
			const key = editor.document.uri.toString();
			if ((only && key !== only) || typeof editor.setDecorations !== "function") continue;
			const lines = (this.notPushedLines && this.notPushedLines.get(key)) || [];
			const ranges = [];
			for (const line of lines) {
				const last = ranges.at(-1);
				if (last && last[1] === line - 1) last[1] = line;
				else ranges.push([line, line]);
			}
			editor.setDecorations(
				this.notPushed,
				ranges.map(([start, end]) => ({ range: new vscode.Range(start - 1, 0, end - 1, 0), hoverMessage: hover })),
			);
		}
	}

	// A file in the worktree typed in or saved: its comment lines and its
	// lines not on GitHub worked out again once typing pauses
	edited(document) {
		const key = document && document.uri && document.uri.toString();
		if (!key || !this.mapped || !this.mapped.has(key)) return;
		if (!this.editTimers) this.editTimers = new Map();
		clearTimeout(this.editTimers.get(key));
		this.editTimers.set(
			key,
			setTimeout(() => {
				this.editTimers.delete(key);
				this.refreshLines(document.uri);
			}, EDIT_MS),
		);
	}

	// VS Code asks for the comment lines again when the provider is set again
	async refreshLines(uri) {
		const key = uri.toString();
		const document = (this.vscode.workspace.textDocuments || []).find((d) => d.uri.toString() === key);
		const place = document && (await this.placeOf(uri));
		if (place && place.canAdd) await this.commentLines(document, place);
		if (this.controller) this.controller.commentingRangeProvider = this.controller.commentingRangeProvider;
	}

	// Threads on every editor in view: from the saved review at once, then as
	// GitHub says
	async showVisible() {
		const docs = new Map();
		for (const editor of this.vscode.window.visibleTextEditors || []) docs.set(editor.document.uri.toString(), editor.document.uri);
		this.paintNotPushed();
		await Promise.all([...docs.values()].map((uri) => this.show(uri)));
	}

	async show(uri, fresh) {
		const place = await this.placeOf(uri);
		if (!place) return;
		const key = this.deps.keyOf(place);
		const saved = this.deps.saved(place);
		if (saved) this.draw(uri, place, saved);
		// An editor coming into view while GitHub's limits are low keeps the
		// saved copy
		if (saved && !fresh && quiet()) return key;
		try {
			const loaded = await this.deps.load(place, fresh);
			this.draw(uri, place, loaded);
			// Drawn in an editor in view: its threads count as looked at, so
			// "New" shows on them this once
			const ids = threadsOn(loaded.threads, place).map((t) => t.id);
			if (this.deps.seen && this.deps.seenKeyOf && ids.length) {
				const entryKey = this.deps.seenKeyOf(place);
				const now = new Date().toISOString();
				this.deps.seen.update((d) => {
					const entry = (d[entryKey] = d[entryKey] || { first: now, threads: {} });
					entry.threads = entry.threads || {};
					for (const id of ids) entry.threads[id] = now;
				});
			}
		} catch {}
		return key;
	}

	// Every drawn document drawn again from its review, as Filter Comments
	// changed
	redrawAll() {
		for (const doc of [...this.documents.values()]) {
			const loaded = this.review(doc.place);
			if (loaded) this.draw(doc.uri, doc.place, loaded);
		}
	}

	reviewChanged(key, loaded) {
		this.reviews.set(key, loaded);
		this.setReviewing(loaded);
		for (const doc of this.documents.values()) if (this.deps.keyOf(doc.place) === key) this.draw(doc.uri, doc.place, loaded);
	}

	setReviewing(loaded) {
		const reviewing = !!(loaded && loaded.pendingReview);
		if (reviewing === this.reviewing) return;
		this.reviewing = reviewing;
		this.vscode.commands.executeCommand("setContext", REVIEWING_KEY, reviewing);
	}

	// A thread's box opened by its id, the others left as they are: now if
	// it's drawn, else as it's drawn, the file still opening
	openThread(uri, id) {
		const key = uri.toString();
		const doc = this.documents.get(key);
		const thread = doc && doc.threads.get(id);
		this.opening = thread ? undefined : { key, id, until: Date.now() + OPENING_MS };
		if (thread) thread.collapsibleState = this.vscode.CommentThreadCollapsibleState.Expanded;
	}

	// The document's threads drawn, each kept and changed in place, so a box
	// you're typing in stays as it is. A thread with a comment being edited
	// waits until the edit is saved or cancelled.
	draw(uri, place, loaded) {
		const vscode = this.vscode;
		const key = uri.toString();
		this.reviews.set(this.deps.keyOf(place), loaded);
		this.setReviewing(loaded);
		if (place.hunksAt && loaded.head && loaded.head !== place.hunksAt) this.movePlace(uri, loaded.head);
		let doc = this.documents.get(key);
		if (!doc) this.documents.set(key, (doc = { uri, place, threads: new Map() }));
		const seen = this.deps.seen ? this.deps.seen.read() : {};
		const seenKey = this.deps.seenKeyOf && this.deps.seenKeyOf(place);
		const viewer = (loaded.viewer && loaded.viewer.login) || "";
		let wanted = threadsOn(loaded.threads, place);
		// Filter Comments: resolved and unresolved shown as the rendered page
		// shows them; a thread holding a comment in your pending review always
		// shows, so a comment opened from a search lands on it
		const filter = this.deps.commentFilter && this.deps.commentFilter();
		if (filter) wanted = wanted.filter((t) => (t.resolved ? filter.resolved : filter.unresolved) || t.comments.some((c) => c.pending));
		const toShown = this.toShownLines(uri, place, loaded);
		if (toShown) wanted = onShownLines(wanted, toShown);
		const ids = new Set(wanted.map((t) => t.id));
		for (const [id, thread] of doc.threads)
			if (!ids.has(id) && !this.about(thread).editing) {
				thread.dispose();
				doc.threads.delete(id);
			}
		const lines = this.linesOf(uri);
		for (const t of wanted) {
			let thread = doc.threads.get(t.id);
			if (thread && this.about(thread).editing) continue;
			// A comment on the whole file is on no line: VS Code shows it at the
			// top. An outdated thread on the file now sits at the line it was
			// left on, within the file's lines.
			const old = t.outdated && !place.outdated;
			const last = old && lines ? Math.max(1, lines.length) : Infinity;
			const [start, end] = [Math.min(t.start, last), Math.min(t.end, last)];
			const range = t.file ? undefined : new vscode.Range(start - 1, 0, end - 1, 0);
			const replaced = lines && !old ? lines.slice(t.start - 1, t.end) : [];
			const comments = t.comments.map((c) => this.comment(c, replaced, t, old));
			const fresh = seenKey && newCount(t.comments, threadSince(seen, seenKey, t.id), viewer) > 0;
			if (!thread) {
				thread = this.controller.createCommentThread(uri, range, comments);
				thread.collapsibleState = t.resolved
					? vscode.CommentThreadCollapsibleState.Collapsed
					: vscode.CommentThreadCollapsibleState.Expanded;
				doc.threads.set(t.id, thread);
				const opening = this.opening;
				if (opening && opening.key === key && opening.id === t.id) {
					this.opening = undefined;
					if (Date.now() < opening.until) thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
				}
			} else {
				thread.range = range;
				thread.comments = comments;
			}
			Object.assign(this.about(thread), { prThread: t, place, uri });
			thread.canReply = true;
			thread.label = t.resolved
				? resolvedLabel(t.comments)
				: [participants(t.comments), t.file ? "File" : "", t.outdated ? "Outdated" : "", fresh ? "New" : ""].filter(Boolean).join(" · ") || undefined;
			// A thread whose box is being sent keeps its buttons off as it's
			// drawn again, and gets the state drawn once GitHub has answered
			const state = t.resolved ? "resolved" : "unresolved";
			const about = this.about(thread);
			if (about.sending) about.was = state;
			thread.contextValue = about.sending ? sendingContext(state) : state;
			if (vscode.CommentThreadState) thread.state = t.resolved ? vscode.CommentThreadState.Resolved : vscode.CommentThreadState.Unresolved;
		}
	}

	// The pull request's file at its head, for a file in the worktree, whose
	// lines a local edit or a push not yet pulled can move from GitHub's: read
	// once per head. { head, read, text }, text undefined until read or when
	// git can't read it
	atHead(uri, place, head) {
		if (!this.deps.headText || !head || uri.scheme !== "file" || place.side !== "right" || place.outdated) return undefined;
		const key = uri.toString();
		if (!this.heads) this.heads = new Map();
		let entry = this.heads.get(key);
		if (!entry || entry.head !== head) {
			entry = { head };
			entry.read = Promise.resolve()
				.then(() => this.deps.headText(place, head))
				.then(
					(text) => (entry.text = unify(text)),
					() => undefined,
				);
			this.heads.set(key, entry);
		}
		return entry;
	}

	// The head's lines onto the document's, as far as the head is read; the
	// threads are drawn again once it is
	toShownLines(uri, place, loaded) {
		const entry = this.atHead(uri, place, loaded.head);
		if (!entry) return undefined;
		if (entry.text === undefined && !entry.redraw)
			entry.redraw = entry.read.then((text) => {
				const key = uri.toString();
				if (text !== undefined && this.documents.has(key) && this.heads.get(key) === entry) this.draw(uri, place, this.review(place) || loaded);
			});
		return lineMover(entry.text, this.textOf(uri), true);
	}

	// The document's lines onto the head's, for a new comment's lines
	async toHeadLines(uri, place, head) {
		const entry = this.atHead(uri, place, head);
		return entry && lineMover(await entry.read, this.textOf(uri), false);
	}

	textOf(uri) {
		const lines = this.linesOf(uri);
		return lines && lines.join("\n");
	}

	// The document's lines, for a suggestion's replaced lines; none for a
	// document not open
	linesOf(uri) {
		const doc = (this.vscode.workspace.textDocuments || []).find((d) => d.uri.toString() === uri.toString());
		return doc ? doc.getText().split(/\r?\n/) : undefined;
	}

	comment(c, replaced, thread, readOnly) {
		const vscode = this.vscode;
		const suggests = suggestionParts(c.body).some((p) => p.suggestion);
		const unfolded = this.unfolded.has(c.id);
		const folded = c.minimized && !unfolded;
		// Images uploaded to GitHub at the signed addresses GitHub gave, and an
		// image put in as HTML, as github.com pastes one, drawn as on the page
		const body = new vscode.MarkdownString(folded ? hiddenNote(c) : signedMarkdownImages(commentMarkdown(c.body, replaced), c.bodyHtml));
		if (!folded) body.supportHtml = true;
		if (folded && c.canMinimize) body.isTrusted = { enabledCommands: ["reviewComments.text.unminimize"] };
		return {
			body,
			mode: vscode.CommentMode.Preview,
			author: { name: c.author || "ghost", iconPath: c.avatar ? vscode.Uri.parse(c.avatar) : undefined },
			// VS Code shows the label after the author's name, beside the time
			label: [c.pending ? "Pending" : c.minimized ? "Hidden" : "", c.edited ? "edited" : ""].filter(Boolean).join(" · ") || undefined,
			timestamp: c.at ? new Date(c.at) : undefined,
			reactions: folded ? [] : reactionsOf(c, (icon) => vscode.Uri.parse(icon)),
			contextValue: commentContext(c, suggests && thread.side === "right" && !thread.outdated && !thread.file, unfolded, readOnly),
			// Ours, for the commands
			prComment: c,
			prThread: thread,
		};
	}

	about(thread) {
		if (!this.meta.has(thread)) this.meta.set(thread, {});
		return this.meta.get(thread);
	}

	forget(uri) {
		const key = uri.toString();
		const doc = this.documents.get(key);
		if (doc) for (const thread of doc.threads.values()) thread.dispose();
		this.documents.delete(key);
		if (this.places) this.places.delete(key);
	}

	review(place) {
		return this.reviews.get(this.deps.keyOf(place)) || this.deps.saved(place);
	}

	// An action on GitHub, then the review loaded again; a refusal shows and
	// leaves the box as it was. Gives whether it went through. An action that
	// gives back the review as GitHub's answer leaves it has that drawn at
	// once, and the load goes on behind it
	async act(place, what, note, action) {
		let answered;
		try {
			answered = await this.vscode.window.withProgress({ location: this.vscode.ProgressLocation.Window, title: `Sending the ${what}…` }, action);
		} catch (err) {
			this.vscode.window.showErrorMessage(`GitHub didn't take the ${what}: ${err.message}`);
			return false;
		}
		const told = typeof note === "function" ? note() : note;
		if (told) this.vscode.window.setStatusBarMessage(told, 3000);
		const shown = answered && answered.threads;
		if (shown) this.reviewChanged(this.deps.keyOf(place), answered);
		// The load tells nobody when it says what the load before it said, which
		// what's drawn from the answer may not match, so it's drawn here too,
		// unless a later action has drawn since
		const reloading = (this.reloading = Promise.resolve()
			.then(() => this.deps.load(place, true))
			.then((loaded) => {
				const key = this.deps.keyOf(place);
				if (this.reloading === reloading && loaded && loaded.threads && this.reviews.get(key) !== loaded) this.reviewChanged(key, loaded);
			})
			.catch(() => {}));
		if (!shown) await reloading;
		return true;
	}

	// A thread's id on GitHub: a comment just posted at once shows as a
	// thread whose id is known only once the review has loaded again
	async threadId(place, id) {
		const now = threadIdIn(this.review(place), id);
		if (now) return now;
		await this.reloading;
		const loaded = threadIdIn(this.review(place), id);
		if (!loaded) throw new Error("GitHub doesn't list this comment yet; try again in a moment");
		return loaded;
	}

	// A reply box's text sent: on a new thread, a new comment on its lines;
	// on a thread, a reply. inReview: into your pending review (started when
	// you have none), else posted at once. The same text sent again on the
	// same box while the first is going, or a moment after, is dropped.
	// with: { resolve } the thread resolved or not after it, { attach } a file
	// uploaded before it, its link put after the text
	async send(reply, inReview, more = {}) {
		const thread = reply.thread;
		const body = (reply.text || "").trim();
		if (!body && !more.attach) return;
		const range = thread.range && [thread.range.start.line, thread.range.end.line];
		const key = JSON.stringify(["send", String(thread.uri), range, this.about(thread).prThread && this.about(thread).prThread.id, body, more.attach && more.attach.name]);
		const { value } = await this.sends(key, () => this.whileSending(thread, () => this.sendNow(thread, body, inReview, more)));
		return value;
	}

	// While a box's text is sent, by its button or by Cmd+Enter, its buttons
	// are off, so nothing is sent twice, the thread being drawn again
	// meanwhile included; they come back when GitHub has answered
	async whileSending(thread, send) {
		const about = this.about(thread);
		about.was = thread.contextValue;
		about.sending = true;
		thread.contextValue = sendingContext(about.was);
		try {
			return await send();
		} finally {
			about.sending = false;
			if (!thread.disposed && thread.contextValue === sendingContext(about.was))
				try {
					thread.contextValue = about.was;
				} catch {}
		}
	}

	// A suggested change of a box's lines, in a comment to finish in the
	// thread, as VS Code lets an extension type nothing into the box itself:
	// what the box has, then the lines as they are now, to change in place.
	// Save sends it as the box's buttons would, Cancel puts it away. Only on
	// the pull request's file as it is now.
	async suggest(reply) {
		const vscode = this.vscode;
		const thread = reply && reply.thread;
		if (!thread) return;
		const about = this.about(thread);
		const place = about.place || (await this.placeOf(thread.uri));
		const t = about.prThread;
		if (!place || place.side !== "right" || place.outdated || (t && (t.side !== "right" || t.outdated)))
			return void vscode.window.showErrorMessage("A change can only be suggested on the pull request's file as it is now.");
		if ((t && t.file) || !thread.range) return void vscode.window.showErrorMessage("A comment on the whole file has no lines to suggest a change to.");
		const [start, end] = t ? [t.start, t.end] : [thread.range.start.line + 1, thread.range.end.line + 1];
		const lines = (this.linesOf(thread.uri) || []).slice(start - 1, end);
		const text = (reply.text || "").trim();
		const body = [text, ["```suggestion", ...lines, "```"].join("\n")].filter(Boolean).join("\n\n");
		const draft = { body, mode: vscode.CommentMode.Editing, author: { name: "Suggested change" }, contextValue: "draft", draft: true };
		Object.assign(about, { place, uri: thread.uri, editing: true });
		thread.comments = [...thread.comments.filter((c) => !c.draft), draft];
	}

	// Quote reply: a reply of yours to finish in the thread, starting with the
	// comment's text quoted, as the rendered page puts it in its reply box. VS
	// Code lets an extension type nothing into the box under a thread, so the
	// reply is a comment being written; Save sends it as Reply would
	quoteReply(comment) {
		const vscode = this.vscode;
		const thread = comment && this.threadOf(comment);
		if (!thread || !comment.prComment) return;
		const about = this.about(thread);
		const viewer = ((about.place && this.review(about.place)) || {}).viewer || {};
		const quote = String(comment.prComment.body || "")
			.split("\n")
			.map((line) => "> " + line)
			.join("\n");
		const draft = {
			body: quote + "\n\n",
			mode: vscode.CommentMode.Editing,
			author: { name: viewer.login || "You", iconPath: viewer.avatarUrl ? vscode.Uri.parse(viewer.avatarUrl) : undefined },
			label: "Draft",
			contextValue: "draft",
			draft: true,
		};
		this.drafting = thread;
		about.editing = true;
		thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
		thread.comments = [...thread.comments.filter((c) => !c.draft), draft];
	}

	// The lines a thread is on as the file has them now, for a suggested
	// change's preview: none for a comment on the whole file or an outdated
	// thread shown on the file now
	replacedLines(thread) {
		const { prThread: t, place } = this.about(thread);
		if (t && (t.file || (t.outdated && !(place && place.outdated)))) return [];
		const range = t ? [t.start, t.end] : thread.range && [thread.range.start.line + 1, thread.range.end.line + 1];
		return range ? (this.linesOf(thread.uri) || []).slice(range[0] - 1, range[1]) : [];
	}

	// What the text will look like once posted: Markdown, and a suggested
	// change as the lines it replaces and the lines it suggests. Edit puts the
	// text back as it was. VS Code lets an extension draw nothing inside a
	// comment box, so the box turns into the comment it will post.
	previewing(comment, thread, text) {
		const vscode = this.vscode;
		const body = new vscode.MarkdownString(withUploadedMarkdownImages(commentMarkdown(text, this.replacedLines(thread))) || "*Nothing to preview*");
		body.supportHtml = true;
		Object.assign(comment, {
			body,
			mode: vscode.CommentMode.Preview,
			label: "Preview",
			previewText: text,
			editLabel: comment.previewText !== undefined ? comment.editLabel : comment.label,
			editContext: comment.previewText !== undefined ? comment.editContext : comment.contextValue,
			contextValue: comment.draft ? "draft previewing" : "previewing",
		});
		Object.assign(this.about(thread), { editing: true });
		thread.comments = [...thread.comments];
	}

	// Preview from the box under a thread: its text becomes a comment being
	// written, shown as it will post, as VS Code empties the box once the
	// button has run
	async previewReply(reply) {
		const vscode = this.vscode;
		const thread = reply && reply.thread;
		if (!thread) return;
		this.drafting = thread;
		const about = this.about(thread);
		const place = about.place || (await this.placeOf(thread.uri));
		Object.assign(about, { place, uri: thread.uri });
		const text = (reply.text || "").trim();
		const draft = { body: text, mode: vscode.CommentMode.Editing, author: { name: about.prThread ? "Reply" : "New comment" }, contextValue: "draft", draft: true };
		thread.comments = [...thread.comments.filter((c) => !c.draft), draft];
		this.previewing(draft, thread, text);
	}

	// Preview from a comment being written or edited: Save and Cancel come
	// back with Edit
	preview(comment) {
		const thread = this.threadOf(comment);
		if (!thread) return;
		this.previewing(comment, thread, typeof comment.body === "string" ? comment.body : comment.body.value);
	}

	// Edit on a preview: the text back in its box, as it was
	backToEdit(comment) {
		const thread = this.threadOf(comment);
		if (!thread || comment.previewText === undefined) return;
		Object.assign(comment, { body: comment.previewText, mode: this.vscode.CommentMode.Editing, label: comment.editLabel, contextValue: comment.editContext });
		for (const key of ["previewText", "editLabel", "editContext"]) delete comment[key];
		this.about(thread).editing = true;
		thread.comments = [...thread.comments];
	}

	async sendNow(thread, body, inReview, { resolve, attach } = {}) {
		const about = this.about(thread);
		const place = about.place || (await this.placeOf(thread.uri));
		if (!place) {
			this.vscode.window.showErrorMessage("This file isn't in the pull request.");
			return false;
		}
		const run = this.deps.run(place.folder);
		const review = this.review(place) || {};
		if (!about.prThread && !thread.range) {
			// A comment on the whole file, from Comment on File's box
			const comment = { path: place.path, body, ...(attach ? { attach } : {}) };
			const ok = inReview
				? await this.act(place, "comment", "Comment added to your review", async () =>
						withThread(this.review(place), await this.deps.sends.addFileToReview(run, review, comment)),
					)
				: await this.act(place, "comment", "Comment posted", async () =>
						withThread(this.review(place), postedThread(await this.deps.postSingle(place, { file: true, body, head: review.head, ...(attach ? { attach } : {}) }))),
					);
			if (ok) {
				if (this.fileBoxes && this.fileBoxes.get(String(thread.uri)) === thread) this.fileBoxes.delete(String(thread.uri));
				thread.dispose();
			}
			return ok;
		}
		if (!about.prThread) {
			// On the head's lines, as GitHub numbers them
			const toHead = await this.toHeadLines(thread.uri, place, review.head);
			const move = toHead || ((line) => line);
			const start = move(thread.range.start.line + 1);
			const end = move(thread.range.end.line + 1);
			// The base side's lines are the base's, which nothing moves
			const comment = { path: place.path, start, end, side: place.side === "left" ? "LEFT" : "RIGHT", body, ...(attach ? { attach } : {}) };
			const ok = inReview
				? await this.act(place, "comment", "Comment added to your review", async () =>
						withThread(this.review(place), await this.deps.sends.addToReview(run, review, comment)),
					)
				: await this.act(place, "comment", "Comment posted", async () => {
						const posted = await this.deps.postSingle(place, review.head ? { ...comment, head: review.head } : comment);
						return withThread(this.review(place), postedThread(posted));
					});
			if (ok) thread.dispose();
			return ok;
		}
		let failed = "";
		const note = () => (resolve !== undefined && !failed ? (resolve ? "Replied and resolved" : "Replied and unresolved") : inReview ? "Reply added to your review" : "Reply posted");
		return this.act(place, "reply", note, async () => {
			const find = (id) => this.threadId(place, id);
			const { thread: id, comment, unresolved = "" } = await this.deps.sends.reply(run, review, { pr: place, thread: about.prThread.id, find, body, start: inReview, resolve, attach });
			failed = unresolved;
			if (unresolved) this.vscode.window.showErrorMessage(unresolved);
			return withReply(this.review(place), id, comment);
		});
	}

	editing(comment, on) {
		const thread = this.threadOf(comment);
		if (comment.draft && !on) {
			if (!thread) return;
			this.about(thread).editing = false;
			thread.comments = thread.comments.filter((c) => c !== comment);
			return;
		}
		comment.mode = on ? this.vscode.CommentMode.Editing : this.vscode.CommentMode.Preview;
		if (on) comment.body = comment.prComment.body;
		if (thread) {
			this.about(thread).editing = on;
			thread.comments = [...thread.comments];
		}
		// VS Code has put what the box held into the comment, and a load that
		// came meanwhile wasn't drawn here: drawn again as the review says
		const { uri, place } = (thread && !on && this.about(thread)) || {};
		const loaded = place && this.review(place);
		if (loaded) this.draw(uri, place, loaded);
	}

	threadOf(comment) {
		for (const doc of this.documents.values()) for (const thread of doc.threads.values()) if (thread.comments.includes(comment)) return thread;
		return this.drafting && this.drafting.comments.includes(comment) ? this.drafting : undefined;
	}

	async saveEdit(comment) {
		if (comment.draft) return this.sendDraft(comment);
		const thread = this.threadOf(comment);
		const place = thread && this.about(thread).place;
		if (!place) return;
		const body = typeof comment.body === "string" ? comment.body : comment.body.value;
		// Nothing to send: an emptied box stays open, an unchanged one closes
		if (!body.trim()) return;
		if (body === comment.prComment.body) return this.editing(comment, false);
		const run = this.deps.run(place.folder);
		const key = JSON.stringify(["edit", comment.prComment.id, body]);
		await this.sends(key, async () => {
			this.about(thread).editing = false;
			const ok = await this.whileSaving(thread, comment, () =>
				this.act(place, "edit", "Comment saved", async () => withEdit(this.review(place), await this.deps.sends.edit(run, comment.prComment.id, body))),
			);
			if (!ok) this.about(thread).editing = true;
			else if (comment.mode === this.vscode.CommentMode.Editing) {
				comment.mode = this.vscode.CommentMode.Preview;
				comment.body = new this.vscode.MarkdownString(body);
				thread.comments = [...thread.comments];
			}
			return ok;
		});
	}

	// While an edit is saved, by Save or by Cmd+Enter, its buttons are off
	// until GitHub answers
	async whileSaving(thread, comment, save) {
		const was = comment.contextValue;
		comment.contextValue = SENDING;
		thread.comments = [...thread.comments];
		try {
			return await save();
		} finally {
			if (comment.contextValue === SENDING)
				try {
					comment.contextValue = was;
					thread.comments = [...thread.comments];
				} catch {}
		}
	}

	// A suggested change saved: sent as a new comment on its lines or a reply,
	// into your review while you have one; refused, it stays to send again
	async sendDraft(draft) {
		const thread = this.threadOf(draft);
		if (!thread) return;
		const body = typeof draft.body === "string" ? draft.body : draft.body.value;
		this.about(thread).editing = false;
		thread.comments = thread.comments.filter((c) => c !== draft);
		const ok = await this.send({ thread, text: body }, !!this.reviewing);
		if (ok === false) {
			this.about(thread).editing = true;
			thread.comments = [...thread.comments, draft];
		}
	}

	async remove(comment) {
		const thread = this.threadOf(comment);
		const place = thread && this.about(thread).place;
		if (!place) return;
		const id = comment.prComment.id;
		await this.act(place, "deletion", "Comment deleted", async () => {
			await this.deps.sends.remove(this.deps.run(place.folder), id);
			// Being edited, its box goes with it
			if (comment.mode === this.vscode.CommentMode.Editing || comment.previewText !== undefined) this.about(thread).editing = false;
			return withoutComment(this.review(place), id);
		});
	}

	// From the thread's title bar, or the box under it, which gives a reply:
	// what the box has is sent first, as VS Code empties the box once the
	// button has run, and the thread is resolved once it's gone through
	async resolve(thread, resolved) {
		if (thread && thread.thread) {
			const reply = thread;
			thread = reply.thread;
			// One send for both, so nothing comes between them
			if ((reply.text || "").trim()) {
				const sent = await this.send(reply, !!this.reviewing, { resolve: resolved });
				if (sent !== undefined) return;
			}
		}
		const { place, prThread } = thread ? this.about(thread) : {};
		if (!place || !prThread) return;
		await this.act(place, "change", resolved ? "Conversation resolved" : "Conversation unresolved", async () => {
			await this.deps.sends.resolve(this.deps.run(place.folder), this.review(place), { pr: place, thread: prThread.id, find: (id) => this.threadId(place, id), resolved });
		});
	}

	// A reaction picked in VS Code's reaction bar: yours added, or taken away
	// when you'd given it
	async react(comment, reaction) {
		const thread = this.threadOf(comment);
		const place = thread && this.about(thread).place;
		const content = reaction.content || Object.keys(REACTIONS).find((k) => REACTIONS[k] === reaction.label);
		if (!place || !content || !comment.prComment) return;
		const add = !reaction.authorHasReacted;
		await this.act(place, "reaction", add ? "Reaction added" : "Reaction removed", () =>
			this.deps.sends.react(this.deps.run(place.folder), comment.prComment.id, content, add),
		);
	}

	// Hide on GitHub, with the reason picked, as the rendered page's Hide
	async minimize(comment) {
		const thread = this.threadOf(comment);
		const place = thread && this.about(thread).place;
		if (!place || !comment.prComment) return;
		const reason = await this.vscode.window.showQuickPick(HIDE_REASONS, { title: "Hide this comment", placeHolder: "Why is it hidden?" });
		if (!reason) return;
		await this.act(place, "hiding", "Comment hidden", () => this.deps.sends.minimize(this.deps.run(place.folder), comment.prComment.id, reason.reason));
	}

	// Unhide on GitHub, from the comment's menu or the link in its note,
	// which names the comment by its id
	async unminimize(comment) {
		if (typeof comment === "string") comment = this.commentById(comment);
		const thread = comment && this.threadOf(comment);
		const place = thread && this.about(thread).place;
		if (!place || !comment.prComment) return;
		this.unfolded.delete(comment.prComment.id);
		await this.act(place, "unhiding", "Comment shown again", () => this.deps.sends.unminimize(this.deps.run(place.folder), comment.prComment.id));
	}

	commentById(id) {
		for (const doc of this.documents.values())
			for (const thread of doc.threads.values()) {
				const found = thread.comments.find((c) => c.prComment && c.prComment.id === id);
				if (found) return found;
			}
	}

	// A comment hidden on GitHub: its text shown in place of its note, or
	// folded back
	unfold(comment, on) {
		const thread = this.threadOf(comment);
		if (!thread || !comment.prComment) return;
		if (on) this.unfolded.add(comment.prComment.id);
		else this.unfolded.delete(comment.prComment.id);
		const { uri, place } = this.about(thread);
		const loaded = place && this.review(place);
		if (loaded) this.draw(uri, place, loaded);
	}

	// A file pasted or dropped into one of these boxes, uploaded to GitHub
	// and put in as its link, where VS Code's own Markdown paste would fail
	pasteProviders() {
		const vscode = this.vscode;
		const Kind = vscode.DocumentDropOrPasteEditKind;
		if (!Kind || !vscode.languages.registerDocumentPasteEditProvider) return [];
		const kind = Kind.Empty.append(...ATTACH_KIND);
		const selector = { scheme: "comment" };
		const edit = async (Edit, doc, data, token) => {
			if (String(doc.uri.authority).toLowerCase() !== CONTROLLER.toLowerCase()) return;
			const markdown = await this.uploadPasted(data, token);
			if (markdown === undefined || token.isCancellationRequested) return;
			return new Edit(markdown, "Upload to GitHub", kind);
		};
		return [
			vscode.languages.registerDocumentPasteEditProvider(
				selector,
				{
					provideDocumentPasteEdits: async (doc, ranges, data, context, token) => {
						const made = await edit(vscode.DocumentPasteEdit, doc, data, token);
						return made && [made];
					},
				},
				{ providedPasteEditKinds: [kind], pasteMimeTypes: ATTACH_MIMES },
			),
			vscode.languages.registerDocumentDropEditProvider(
				selector,
				{ provideDocumentDropEdits: (doc, position, data, token) => edit(vscode.DocumentDropEdit, doc, data, token) },
				{ providedDropEditKinds: [kind], dropMimeTypes: ATTACH_MIMES },
			),
		];
	}

	// The files in a paste or drop, uploaded, as their links one per line:
	// undefined when it holds no file, and "" when one couldn't be uploaded,
	// so nothing is put in
	async uploadPasted(data, token) {
		const vscode = this.vscode;
		const files = [];
		for (const [mime, item] of data) {
			const file = item.asFile && item.asFile();
			if (file && !files.some((f) => f.file === file)) files.push({ file, mime });
		}
		if (!files.length) return;
		const place = await this.reviewPlace();
		if (!place) {
			vscode.window.showErrorMessage("This file isn't in the pull request.");
			return "";
		}
		const links = [];
		for (const { file, mime } of files) {
			const name = file.name || (file.uri && file.uri.path.split("/").pop()) || "file";
			const type = /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : typeOf(name);
			try {
				const bytes = Buffer.from(await file.data());
				if (token && token.isCancellationRequested) return;
				links.push(await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `Uploading ${name}…` }, () => this.deps.upload(place, { name, type, bytes })));
			} catch (err) {
				vscode.window.showErrorMessage(`Couldn't upload ${name}: ${err.message}`);
				return "";
			}
		}
		return links.join("\n");
	}

	// A file from disk, uploaded to GitHub, sent with what the box has: on a
	// new box a new comment, on a thread a reply, into your review while you
	// have one
	async attach(reply) {
		const vscode = this.vscode;
		const thread = reply && reply.thread;
		if (!thread) return;
		const about = this.about(thread);
		const place = about.place || (await this.placeOf(thread.uri));
		if (!place) return void vscode.window.showErrorMessage("This file isn't in the pull request.");
		const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: "Attach", title: "Attach a file to the comment" });
		const file = picked && picked[0];
		if (!file) return;
		const name = file.path.split("/").pop();
		const type = typeOf(name);
		let bytes;
		try {
			bytes = Buffer.from(await vscode.workspace.fs.readFile(file));
		} catch (err) {
			return void vscode.window.showErrorMessage(`Couldn't upload ${name}: ${err.message}`);
		}
		const upload = () => this.deps.upload(place, { name, type, bytes });
		return this.send(reply, !!this.reviewing, { attach: { name, type, bytes, repo: place, upload, token: this.deps.uploadToken } });
	}

	async copyLink(comment) {
		const url = comment.prComment.url;
		if (!url) return this.vscode.window.showErrorMessage("GitHub gave no link for this comment.");
		await this.vscode.env.clipboard.writeText(url);
		this.vscode.window.setStatusBarMessage("Comment link copied", 3000);
	}

	async copyMarkdown(comment) {
		await this.vscode.env.clipboard.writeText(String(comment.prComment.body || ""));
		this.vscode.window.setStatusBarMessage("Comment Markdown copied", 3000);
	}

	async referenceInNewIssue(comment) {
		const href = newIssueUrl(comment.prComment);
		if (!href) return this.vscode.window.showErrorMessage("GitHub gave no link for this comment.");
		await this.vscode.env.openExternal(this.vscode.Uri.parse(href));
	}

	async openOnGitHub(comment) {
		const url = comment.prComment.url;
		if (!/^https:\/\//.test(url || "")) return this.vscode.window.showErrorMessage("GitHub gave no link for this comment.");
		await this.vscode.env.openExternal(this.vscode.Uri.parse(url));
	}

	async applySuggestion(comment) {
		const thread = this.threadOf(comment);
		const { prThread: t, uri } = thread ? this.about(thread) : {};
		if (!t || t.file) return;
		const lines = this.linesOf(uri) || [];
		const part = suggestionParts(comment.prComment.body).find((p) => p.suggestion);
		if (!part) return;
		try {
			await this.deps.applySuggestion(uri, {
				start: t.start,
				end: t.end,
				removed: lines.slice(t.start - 1, t.end),
				added: part.suggestion,
			});
			this.vscode.window.setStatusBarMessage("Suggestion applied", 3000);
		} catch (err) {
			this.vscode.window.showErrorMessage(err.message);
		}
	}

	// The comment a key press means, as VS Code tells an extension nothing of
	// the comment in focus: among the threads in the editor in front, the one
	// at the cursor, else the only one open; else you pick. which keeps the
	// comments the action can take.
	async focusedComment(which, title) {
		const editor = this.vscode.window.activeTextEditor;
		const doc = editor && this.documents.get(editor.document.uri.toString());
		if (!doc) return undefined;
		const threads = [...doc.threads.values()];
		const line = editor.selection && editor.selection.active.line;
		const at = threads.filter((t) => t.range && t.range.start.line <= line && line <= t.range.end.line);
		const open = threads.filter((t) => t.collapsibleState === this.vscode.CommentThreadCollapsibleState.Expanded);
		for (const group of [at, open.length === 1 ? open : []]) {
			const found = group.flatMap((t) => t.comments).filter(which);
			if (found.length) return found[found.length - 1];
		}
		const all = threads.flatMap((t) => t.comments).filter(which);
		if (all.length <= 1) return all[0];
		const picked = await this.vscode.window.showQuickPick(
			all.map((c) => ({
				label: `${c.author.name}: ${String(c.prComment.body).replace(/\s+/g, " ").slice(0, 60)}`,
				description: `line ${c.prThread.end}`,
				comment: c,
			})),
			{ title },
		);
		return picked && picked.comment;
	}

	commands() {
		const vscode = this.vscode;
		const register = (id, fn) => vscode.commands.registerCommand(id, fn);
		const canEdit = (c) => /canEdit/.test(c.contextValue);
		const canDelete = (c) => /canDelete/.test(c.contextValue);
		return [
			register("reviewComments.text.startReview", (reply) => this.send(reply, true)),
			register("reviewComments.text.addReviewComment", (reply) => this.send(reply, true)),
			register("reviewComments.text.addSingleComment", (reply) => this.send(reply, false)),
			register("reviewComments.text.reply", (reply) => this.send(reply, !!this.reviewing)),
			register("reviewComments.text.suggest", (reply) => ((this.drafting = reply && reply.thread), this.suggest(reply))),
			register("reviewComments.text.previewReply", (reply) => this.previewReply(reply)),
			register("reviewComments.text.preview", (comment) => this.preview(comment)),
			register("reviewComments.text.backToEdit", (comment) => this.backToEdit(comment)),
			register("reviewComments.text.edit", (comment) => this.editing(comment, true)),
			register("reviewComments.text.cancelEdit", (comment) => this.editing(comment, false)),
			register("reviewComments.text.saveEdit", (comment) => this.saveEdit(comment)),
			register("reviewComments.text.delete", (comment) => this.remove(comment)),
			register("reviewComments.text.copyLink", (comment) => this.copyLink(comment)),
			register("reviewComments.text.openOnGitHub", (comment) => this.openOnGitHub(comment)),
			register("reviewComments.text.copyMarkdown", (comment) => this.copyMarkdown(comment)),
			register("reviewComments.text.referenceInNewIssue", (comment) => this.referenceInNewIssue(comment)),
			register("reviewComments.text.quoteReply", (comment) => this.quoteReply(comment)),
			register("reviewComments.text.attach", (reply) => this.attach(reply)),
			register("reviewComments.text.commentOnFile", (uri) => this.commentOnFile(uri)),
			register("reviewComments.text.minimize", (comment) => this.minimize(comment)),
			register("reviewComments.text.unminimize", (comment) => this.unminimize(comment)),
			register("reviewComments.text.showHidden", (comment) => this.unfold(comment, true)),
			register("reviewComments.text.hideHidden", (comment) => this.unfold(comment, false)),
			register("reviewComments.text.applySuggestion", (comment) => this.applySuggestion(comment)),
			register("reviewComments.text.resolve", (thread) => this.resolve(thread, true)),
			register("reviewComments.text.replyAndResolve", (reply) => this.resolve(reply, true)),
			register("reviewComments.text.reopen", (thread) => this.resolve(thread, false)),
			register("reviewComments.text.refresh", () => Promise.all([...this.documents.values()].map((d) => this.show(d.uri, true)))),
			register("reviewComments.text.collapseAll", () => {
				for (const doc of this.documents.values())
					for (const thread of doc.threads.values()) thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
			}),
			// Your review in progress, in the overview of this branch's pull
			// request, whose review box finishes it
			register("reviewComments.text.goToReview", () => vscode.commands.executeCommand("pullRequests.openOverview")),
			register("reviewComments.text.submitReview", (thread) => this.submitReview(thread)),
			register("reviewComments.text.discardReview", (thread) => this.discardReview(thread)),
			// The keys on a comment in focus: e edits, d deletes, c copies its link
			register("reviewComments.text.editFocused", async () => {
				const c = await this.focusedComment(canEdit, "Edit which comment?");
				if (c) this.editing(c, true);
			}),
			register("reviewComments.text.deleteFocused", async () => {
				const c = await this.focusedComment(canDelete, "Delete which comment?");
				if (c) await this.remove(c);
			}),
			register("reviewComments.text.copyLinkFocused", async () => {
				const c = await this.focusedComment(() => true, "Copy which comment's link?");
				if (c) await this.copyLink(c);
			}),
		];
	}
}

module.exports = { TextComments, textCommentsOn, textCommentsSetting, hunkLines, oldHunkLines, commentMarkdown, threadsOn, commentContext, reactionsOf, participants, typeOf, CONTROLLER, GITHUB_EXTENSION, REVIEWING_KEY, PR_FILE_KEY };
