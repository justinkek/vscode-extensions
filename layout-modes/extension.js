const vscode = require("vscode");
const { useOverlayStore } = require("../shared/overlay");

// Last mode, shared by every folder: "editor", "scm" or "view" (any other side
// bar view, see VIEW_KEY). VS Code keeps a layout per folder, so the
// mode is replayed whenever a window opens one.
const MODE_KEY = "mode";
// The side bar view command of "view" mode, e.g. workbench.view.extensions.
const VIEW_KEY = "view";
// Per folder: whether the panel is maximised. VS Code only offers a toggle and
// tells extensions nothing, so the mode commands keep this record.
const MAXIMIZED_KEY = "panelMaximized";
// Per folder: whether the comments panel's "Show Resolved" has been unticked.
// VS Code keeps that filter per folder, ticked at first, and offers only a
// toggle, so it's unticked once in each folder (each worktree is one).
const RESOLVED_HIDDEN_KEY = "resolvedCommentsHidden";
// The view a side bar view command shows first. Its "<view>.open" command
// takes preserveFocus, which the side bar view command doesn't, so a window
// opening shows the side bar without closing a dropdown, such as the command
// palette, opened before the replay ran. Source Control's and Search's first
// views have no such command, so those two still take focus.
const FIRST_VIEW = { "workbench.view.explorer": "workbench.explorer.fileView" };
const EXTENSION_VIEW = "workbench.view.extension.";
const EXPLORER = "workbench.view.explorer";
// This Pull Request isn't replayed in a folder whose branch has no pull
// request. Pull Requests answers from what it last knew, waited for
// KNOWN_WAIT_MS, then from GitHub, waited for GITHUB_WAIT_MS.
const THIS_PULL_REQUEST = "workbench.view.extension.thisPullRequest";
const KNOWN_WAIT_MS = 2000;
const GITHUB_WAIT_MS = 5000;
// The folder the next window opens for its pull request, which shows This
// Pull Request without asking
const PULL_REQUEST_FOLDER_KEY = "pullRequestFolder";
const LATE = Symbol("late");

// What a promise answers, or LATE once ms have passed
function within(ms, promise) {
	let timer;
	const late = new Promise((resolve) => (timer = setTimeout(resolve, ms, LATE)));
	return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function firstView(command) {
	if (FIRST_VIEW[command]) return FIRST_VIEW[command];
	if (!command.startsWith(EXTENSION_VIEW)) return undefined;
	const container = command.slice(EXTENSION_VIEW.length);
	for (const extension of vscode.extensions.all) {
		const views = ((extension.packageJSON.contributes || {}).views || {})[container];
		if (views && views.length) return views[0].id;
	}
	return undefined;
}

function activate(context) {
	const mode = context.globalState;
	const folder = context.workspaceState;
	const run = (...commands) =>
		commands.reduce((p, c) => p.then(() => vscode.commands.executeCommand(c)), Promise.resolve());
	// A side bar view shown without moving focus, or by its own command when
	// its first view isn't known.
	const showQuietly = (command) => {
		const view = firstView(command);
		return view ? vscode.commands.executeCommand(`${view}.open`, { preserveFocus: true }) : run(command);
	};
	// The keybinding passes whether the panel is maximised, which it can read.
	const maximized = (args) =>
		args && typeof args.panelMaximized === "boolean" ? args.panelMaximized : folder.get(MAXIMIZED_KEY, false);

	// Hides the terminal: panel back to normal size, then closed.
	const closeTerminal = async (args) => {
		if (maximized(args)) await run("workbench.action.toggleMaximizedPanel");
		await run("workbench.action.closePanel");
		await folder.update(MAXIMIZED_KEY, false);
	};

	// Editor with the Explorer, terminal hidden. `replay` is a window opening,
	// which moves no focus: it starts in the editor, and moving it would close
	// a dropdown opened before this ran.
	const editor = async (args, replay) => {
		await closeTerminal(args);
		if (replay) await showQuietly("workbench.view.explorer");
		else await run("workbench.view.explorer", "workbench.action.focusActiveEditorGroup");
		await mode.update(MODE_KEY, "editor");
	};

	// Source Control, terminal hidden; a maximised panel also leaves the side
	// bar no room.
	const scm = async (args, replay) => {
		await closeTerminal(args);
		await (replay ? showQuietly("workbench.view.scm") : run("workbench.view.scm"));
		await mode.update(MODE_KEY, "scm");
	};

	// Any other side bar view, e.g. Extensions or Search, terminal hidden.
	// args.view names the view's command.
	const view = async (args, replay) => {
		const command = (args && args.view) || mode.get(VIEW_KEY);
		if (!command) return;
		await closeTerminal(args);
		await (replay ? showQuietly(command) : run(command));
		// A panel to open below it too, such as the pull request's comments
		if (args && args.panel) await run(args.panel);
		if (args && args.hideResolvedComments && !folder.get(RESOLVED_HIDDEN_KEY)) {
			await run("workbench.actions.workbench.panel.comments.toggleResolvedComments");
			await folder.update(RESOLVED_HIDDEN_KEY, true);
		}
		await mode.update(VIEW_KEY, command);
		await mode.update(MODE_KEY, "view");
	};

	// Whether you've picked a mode, or typed or clicked in a file, since the
	// window opened: the side bar is then left as it is. A tab opening only
	// stops the late switch, as one can open by itself at startup.
	let touched = false;
	let tabOpened = false;
	const picked = (show) => (args) => {
		touched = true;
		return show(args);
	};

	// This Pull Request as a window opens, or the Explorer on a branch with no
	// pull request. One GitHub finds shortly after switches to it. The mode
	// remembered stays, for the next folder.
	const replayPullRequest = async () => {
		await closeTerminal();
		const ask = (wait) => Promise.resolve(vscode.commands.executeCommand("pullRequests.branchHasPullRequest", { wait }));
		let has;
		let late = false;
		try {
			has = await within(KNOWN_WAIT_MS, ask(false));
			if (touched) return;
			if (has !== true) {
				await showQuietly(EXPLORER);
				late = true;
				const found = await within(GITHUB_WAIT_MS, ask(true));
				// A saved answer of none stands when GitHub can't be asked
				has = found === undefined ? has : found;
			}
		} catch {
			// No Pull Requests extension to ask
			has = undefined;
		}
		if (touched || (late && tabOpened) || has === false || has === LATE) return;
		await showQuietly(THIS_PULL_REQUEST);
	};

	context.subscriptions.push(
		vscode.commands.registerCommand("layoutModes.editor", picked(editor)),
		vscode.commands.registerCommand("layoutModes.scm", picked(scm)),
		vscode.commands.registerCommand("layoutModes.view", picked(view)),
		// A side bar view the next window opens on, without showing it here: Open
		// Project names This Pull Request before reloading into a worktree, so
		// the replay below shows it rather than racing it with the last view.
		// `dir` is the worktree, when it opens for its pull request.
		vscode.commands.registerCommand("layoutModes.rememberView", async (command, dir) => {
			if (!command) return;
			await mode.update(PULL_REQUEST_FOLDER_KEY, dir);
			await mode.update(VIEW_KEY, command);
			await mode.update(MODE_KEY, "view");
		}),
		// Typing or clicking in a file means editor mode.
		vscode.window.onDidChangeTextEditorSelection((e) => {
			if (e.kind === undefined || e.kind === vscode.TextEditorSelectionChangeKind.Command) return;
			touched = true;
			if (mode.get(MODE_KEY) !== "editor") mode.update(MODE_KEY, "editor");
			if (folder.get(MAXIMIZED_KEY) !== false) folder.update(MAXIMIZED_KEY, false);
		}),
		vscode.window.tabGroups.onDidChangeTabs((e) => {
			if (e.opened.length) tabOpened = true;
		}),
	);

	// workbench.editor.useModal is only ever "all" while a page opens in the
	// overlay; one left by a window closed or reloaded in that moment is put
	// back to the value it had, or every file would open in the overlay.
	useOverlayStore(context).catch(() => {});

	// Replay the last mode, so every folder opens in the same layout.
	const last = mode.get(MODE_KEY);
	const here = (vscode.workspace.workspaceFolders || [])[0];
	const arriving = mode.get(PULL_REQUEST_FOLDER_KEY);
	if (arriving) mode.update(PULL_REQUEST_FOLDER_KEY, undefined);
	const forPullRequest = !!arriving && !!here && here.uri.fsPath === arriving;
	if (last === "editor") editor(undefined, true);
	else if (last === "scm") scm(undefined, true);
	else if (last === "view" && mode.get(VIEW_KEY) === THIS_PULL_REQUEST && !forPullRequest) replayPullRequest();
	else if (last === "view") view(undefined, true);
}

module.exports = { activate };
