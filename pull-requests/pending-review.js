// The review you're writing on this branch's pull request, shown the same way
// whether its comments were left on a code file or a rendered page: how many
// comments wait in it, on the This Pull Request view's title line; a status
// bar item; and a warning in the corner while the review is pending. Every
// Finish your review opens the pull request's overview at its review box. The
// overall comment typed in the overview's review box is kept, one draft per
// pull request, for the next window. The pending review is Markdown Diff's,
// the same one its rendered pages and the editors' comment boxes add to:
//   reviewComments.reviewState(folder)   { number, pending, yours, comments } or undefined
//   reviewComments.finishReview({ folder, discard: true })
// Markdown Diff runs pullRequests.reviewChanged when the review changes.
// Its Finish Review buttons run pullRequests.finishReview({ folder, number }),
// which opens the overview at its review box and says whether it did.
const vscode = require("vscode");
const path = require("path");

// The pending count last shown, for the next window's first frame
const PENDING_KEY = "reviewPending";
// The overall comment typed so far, per pull request
const DRAFTS_KEY = "reviewDrafts";
// Set while this branch's pull request has comments in your pending review
const HAS_PENDING_KEY = "pullRequests.hasPendingReview";
const STATUS = "pullRequests.pendingReviewStatus";

// One folder inside the other, as a git root and the window's folder are
const sameFolder = (a, b) => {
	const [x, y] = [path.resolve(a), path.resolve(b)];
	return x === y || x.startsWith(y + path.sep) || y.startsWith(x + path.sep);
};

const pendingText = (pending) => (pending ? `${pending} pending comment${pending === 1 ? "" : "s"}` : undefined);

// The status bar's words for a pending review
const statusText = (pending) => `$(comment-discussion) ${pending} pending · Finish Review`;

// The warning a pending review gives
const FINISH = "Finish Your Review";
// How long VS Code keeps a warning with a button on screen before moving it
// into its notification list
const ON_SCREEN_MS = 12000;
// No count in it: VS Code can't change a warning already on screen, and the
// status bar and the title line show the count as it changes
const warningText = (number) => `You have a pending review on #${number}`;

class PendingReview {
	// owner: the pull request list, for this window's folder, its pull
	// request and the This Pull Request view
	constructor(context, owner) {
		this.context = context;
		this.owner = owner;
		this.pending = 0;
		// The pull requests whose warning is on screen, and those whose
		// warning was closed with its cross
		this.showing = new Set();
		this.crossed = new Set();
		// When each pull request's warning was last shown, and which showing
		// is the newest; VS Code moves a warning into its notification list
		// after 12 seconds without closing it, so it's shown again on the next
		// focus or file opened
		this.shownAt = new Map();
		this.newest = new Map();
		this.clock = () => Date.now();
		this.changed = new vscode.EventEmitter();
	}

	// The status bar item and the commands
	register() {
		this.status = vscode.window.createStatusBarItem(STATUS, vscode.StatusBarAlignment.Left, 100);
		this.status.name = "Pending Review";
		this.status.command = "pullRequests.finishReview";
		this.status.tooltip = "Finish your review: Comment, Approve or Request changes";
		this.context.subscriptions.push(
			this.status,
			this.changed,
			vscode.commands.registerCommand("pullRequests.finishReview", (about) => this.openBox(about)),
			vscode.commands.registerCommand("pullRequests.discardReview", () => this.discard()),
		);
		this.listen();
		this.draw();
	}

	// The warning shown again when the window comes back into focus or
	// another file is opened
	listen() {
		this.context.subscriptions.push(
			vscode.window.onDidChangeWindowState((state) => state.focused && this.remind()),
			vscode.window.onDidChangeActiveTextEditor((editor) => {
				const uri = editor && editor.document && editor.document.uri && editor.document.uri.toString();
				if (!uri || uri === this.lastOpened) return;
				this.lastOpened = uri;
				this.remind();
			}),
		);
	}

	// Shown again unless its cross closed it, or it was shown less than the
	// 12 seconds VS Code keeps a warning on screen ago
	remind() {
		const pr = this.owner.current;
		if (!pr || !this.pending) return;
		const key = this.keyOf(pr.number);
		if (this.crossed.has(key)) return;
		if (this.showing.has(key) && this.clock() - (this.shownAt.get(key) || 0) < ON_SCREEN_MS) return;
		this.toast(pr.number);
	}

	keyOf(number) {
		return `${this.owner.repo}#${number}`;
	}

	draftOf(number) {
		return (this.context.globalState.get(DRAFTS_KEY) || {})[this.keyOf(number)] || "";
	}

	setDraft(number, text) {
		const drafts = { ...(this.context.globalState.get(DRAFTS_KEY) || {}) };
		if (text) drafts[this.keyOf(number)] = text;
		else delete drafts[this.keyOf(number)];
		this.context.globalState.update(DRAFTS_KEY, drafts);
	}

	// The count as the last window left it, shown before Markdown Diff is asked
	showSaved() {
		const view = this.owner.currentView;
		const pr = this.owner.current;
		if (!view) return;
		const last = this.context.globalState.get(PENDING_KEY) || {};
		view.description = pr && !this.owner.signedOut && last.key === this.keyOf(pr.number) ? pendingText(last.pending) : undefined;
	}

	// The title line's count and the status bar
	draw(pending = this.pending) {
		const view = this.owner.currentView;
		if (view) view.description = pendingText(pending);
		if (this.status) {
			this.status.text = statusText(pending);
			this.status.backgroundColor = pending ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
			this.status.color = pending ? new vscode.ThemeColor("statusBarItem.warningForeground") : undefined;
			pending ? this.status.show() : this.status.hide();
		}
		vscode.commands.executeCommand("setContext", HAS_PENDING_KEY, pending > 0);
		this.changed.fire();
	}

	// The review as Markdown Diff knows it now
	async update() {
		const asked = (this.asked = (this.asked || 0) + 1);
		const pr = this.owner.current;
		let state;
		if (pr && !this.owner.signedOut && this.owner.dir) {
			try {
				state = await vscode.commands.executeCommand("reviewComments.reviewState", this.owner.dir);
			} catch {}
		}
		// An answer to an older ask, overtaken by a newer one, is dropped
		if (asked !== this.asked) return;
		const mine = pr && state && state.number === pr.number;
		const pending = (mine && state.pending) || 0;
		this.pending = pending;
		if (pr) this.context.globalState.update(PENDING_KEY, { key: this.keyOf(pr.number), pending });
		this.draw(pending);
		if (mine) this.warn(pr, pending);
	}

	// While a pull request has a pending review its warning is on screen, one
	// at a time, whether the review was found or started in this window,
	// unless its cross closed it; once the review is sent or discarded, the
	// next review warns again
	warn(pr, pending) {
		const key = this.keyOf(pr.number);
		if (!pending) return void this.crossed.delete(key);
		if (this.crossed.has(key) || this.showing.has(key)) return;
		this.toast(pr.number);
	}

	// VS Code closes the warning when Finish Your Review is clicked, so it's
	// shown again at once, and Finish Your Review opens the overview at its
	// review box. Its cross hides it for this pull request until the window
	// reloads or the review is sent; VS Code answers Escape and Clear All
	// Notifications the same way, so they do too
	async toast(number) {
		const key = this.keyOf(number);
		const showing = {};
		this.newest.set(key, showing);
		this.shownAt.set(key, this.clock());
		this.showing.add(key);
		let pick;
		try {
			pick = await vscode.window.showWarningMessage(warningText(number), FINISH);
		} catch {}
		const newest = this.newest.get(key) === showing;
		if (newest) this.showing.delete(key);
		// Showing the same text again makes VS Code close the earlier one, whose
		// answer comes back empty as a cross's does, so only the newest's counts
		if (pick !== FINISH) return void (newest && this.crossed.add(key));
		const pr = this.owner.current;
		if (!pr || pr.number !== number || !this.pending) return;
		vscode.commands.executeCommand("pullRequests.openOverview", { number, reviewBox: true });
		if (newest) this.toast(number);
	}

	// Finish Review from anywhere - the status bar, the warning, a thread's title, a rendered page, the Command Palette: the
	// overview opened at its review box, the cursor in its summary. about:
	// { folder, number } of the pull request asked for; true when the
	// overview opened, false when this window's pull request isn't that one,
	// so the asker finishes it another way
	async openBox(about) {
		const pr = this.owner.current;
		const asked = about && typeof about === "object" ? about : undefined;
		if (!pr || !this.owner.dir) {
			if (!asked) vscode.window.showInformationMessage("This branch has no pull request.");
			return false;
		}
		if (asked && asked.number !== undefined && Number(asked.number) !== pr.number) return false;
		if (asked && asked.folder && !sameFolder(asked.folder, this.owner.dir)) return false;
		await vscode.commands.executeCommand("pullRequests.openOverview", { number: pr.number, reviewBox: true });
		return true;
	}

	// Discard Review, by Markdown Diff, which owns the review and asks first
	async discard() {
		const pr = this.owner.current;
		if (!pr || !this.owner.dir) return void vscode.window.showInformationMessage("This branch has no pull request.");
		await vscode.commands.executeCommand("reviewComments.finishReview", { folder: this.owner.dir, discard: true });
		await this.update();
	}
}

module.exports = { PendingReview, pendingText, statusText, warningText };
