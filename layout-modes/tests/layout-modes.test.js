// Runs Layout Modes' commands and events against a stand-in for VS Code and
// checks which workbench commands they run and what they remember.
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();

// Activates the extension with this remembered state and lets the replayed
// mode finish; the commands it ran are cleared unless `keep` is set.
// `extensions` are the other extensions installed, as vscode.extensions.all.
async function start({ globalState = {}, workspaceState = {}, settings = {}, keep = false, extensions = [], folders = [], hasPullRequest } = {}) {
	const fake = fakeVscode({ settings, folders });
	if (hasPullRequest) fake.commandResults["pullRequests.branchHasPullRequest"] = hasPullRequest;
	fake.vscode.extensions.all = extensions;
	const context = fakeContext({ globalState, workspaceState });
	load(path.join(__dirname, ".."), fake.vscode).activate(context);
	await settle();
	if (!keep) fake.executed.length = 0;
	return { fake, context, mode: context.globalState.values, folder: context.workspaceState.values };
}

(async () => {
	{
		const { fake, context } = await start();
		check("registers the mode commands", fake.registered(), [
			"layoutModes.editor",
			"layoutModes.scm",
			"layoutModes.view",
			"layoutModes.rememberView",
		]);
		check("every command and event is a subscription", context.subscriptions.length, 6);
		check("there is no terminal mode command", fake.registered().includes("layoutModes.terminal"), false);
	}
	{
		const { fake, folder } = await start({ workspaceState: { panelMaximized: true } });
		await fake.run("layoutModes.editor", { panelMaximized: false });
		check(
			"the keybinding's word on the panel wins over the record",
			fake.executed.includes("workbench.action.toggleMaximizedPanel"),
			false,
		);
		check("and the record is put right", folder.panelMaximized, false);
	}

	// Editor mode
	{
		const { fake, mode, folder } = await start({ workspaceState: { panelMaximized: true } });
		await fake.run("layoutModes.editor");
		check(
			"editor mode from a maximised panel: panel back to normal, closed, then the Explorer and the editor",
			fake.executed,
			[
				"workbench.action.toggleMaximizedPanel",
				"workbench.action.closePanel",
				"workbench.view.explorer",
				"workbench.action.focusActiveEditorGroup",
			],
		);
		check("editor mode is remembered", mode.mode, "editor");
		check("and the panel is no longer maximised", folder.panelMaximized, false);
	}
	{
		const { fake } = await start();
		await fake.run("layoutModes.editor", { panelMaximized: false });
		check("editor mode from a normal panel just closes it", fake.executed, [
			"workbench.action.closePanel",
			"workbench.view.explorer",
			"workbench.action.focusActiveEditorGroup",
		]);
	}

	// Source control mode
	{
		const { fake, mode } = await start();
		await fake.run("layoutModes.scm");
		check("source control mode closes the panel and shows Source Control", fake.executed, [
			"workbench.action.closePanel",
			"workbench.view.scm",
		]);
		check("source control mode is remembered", mode.mode, "scm");
	}

	// Any other side bar view
	{
		const { fake, mode } = await start();
		await fake.run("layoutModes.view", { view: "workbench.view.extensions" });
		check("view mode closes the panel and runs the view's command", fake.executed, [
			"workbench.action.closePanel",
			"workbench.view.extensions",
		]);
		check("view mode remembers the mode and the view", [mode.mode, mode.view], ["view", "workbench.view.extensions"]);
		fake.executed.length = 0;
		await fake.run("layoutModes.view");
		check("view mode without a view uses the remembered one", fake.executed, [
			"workbench.action.closePanel",
			"workbench.view.extensions",
		]);
		fake.executed.length = 0;
		await fake.run("layoutModes.view", { view: "workbench.view.scm", panel: "workbench.action.focusCommentsPanel" });
		check("with a panel, it opens below the view", fake.executed, [
			"workbench.action.closePanel",
			"workbench.view.scm",
			"workbench.action.focusCommentsPanel",
		]);
		const comments = {
			view: "workbench.view.scm",
			panel: "workbench.action.focusCommentsPanel",
			hideResolvedComments: true,
		};
		fake.executed.length = 0;
		await fake.run("layoutModes.view", comments);
		await fake.run("layoutModes.view", comments);
		check(
			"resolved comments are hidden the first time in a folder only, as VS Code then remembers it",
			fake.executed.filter((c) => c.includes("toggleResolvedComments")).length,
			1,
		);
	}
	{
		const { fake, mode } = await start();
		await fake.run("layoutModes.view");
		check("view mode with no view named or remembered does nothing", [fake.executed, mode.mode], [[], undefined]);
	}

	// The last mode replayed as a window opens
	for (const [state, expected] of [
		[{ mode: "editor" }, ["workbench.explorer.fileView.open", { preserveFocus: true }]],
		[{ mode: "scm" }, "workbench.view.scm"],
		[{ mode: "view", view: "workbench.view.search" }, "workbench.view.search"],
	]) {
		const { fake } = await start({ globalState: state, keep: true });
		check(
			`opening a window replays ${state.mode} mode`,
			fake.executed.some((c) => JSON.stringify(c) === JSON.stringify(expected)),
			true,
		);
	}
	// A dropdown such as the command palette, opened just after a reload,
	// closes when focus moves, so the replay moves none
	{
		const { fake } = await start({ globalState: { mode: "editor" }, keep: true });
		check("replaying editor mode shows the Explorer and moves no focus", fake.executed, [
			"workbench.action.closePanel",
			["workbench.explorer.fileView.open", { preserveFocus: true }],
		]);
	}
	{
		const extensions = [
			{ packageJSON: {} },
			{ packageJSON: { contributes: { views: { sampleBox: [{ id: "sampleBox.list" }, { id: "sampleBox.other" }] } } } },
		];
		const { fake } = await start({
			globalState: { mode: "view", view: "workbench.view.extension.sampleBox" },
			extensions,
			keep: true,
		});
		check("replaying an extension's side bar view opens its first view without moving focus", fake.executed, [
			"workbench.action.closePanel",
			["sampleBox.list.open", { preserveFocus: true }],
		]);
	}
	{
		const { fake } = await start({ globalState: { mode: "editor" } });
		await fake.run("layoutModes.editor");
		check(
			"editor mode from its keybinding still focuses the editor",
			fake.executed.slice(-2),
			["workbench.view.explorer", "workbench.action.focusActiveEditorGroup"],
		);
	}
	{
		const { fake } = await start({ keep: true });
		check("with no mode remembered, opening a window runs nothing", fake.executed, []);
	}
	{
		const { fake } = await start({ globalState: { mode: "terminal" }, keep: true });
		check("a terminal mode saved before it was removed replays nothing", fake.executed, []);
	}

	// workbench.editor.useModal left at "all" by a window closed mid-open
	{
		const { fake } = await start({ settings: { "workbench.editor.useModal": "all" } });
		check("a leftover overlay setting is put back", fake.settingUpdates, [
			{ key: "workbench.editor.useModal", value: undefined, target: 1 },
		]);
	}
	{
		const { fake } = await start({ settings: { "workbench.editor.useModal": "some" } });
		check("your own overlay setting is left alone", fake.settingUpdates, []);
	}

	// Typing or clicking in a file
	{
		const { fake, mode, folder } = await start({ globalState: { mode: "scm" } });
		await fake.fireSelection({ kind: undefined });
		await fake.fireSelection({ kind: fake.vscode.TextEditorSelectionChangeKind.Command });
		check("a selection moved by a command or unknown means no mode change", mode.mode, "scm");
		await fake.fireSelection({ kind: fake.vscode.TextEditorSelectionChangeKind.Mouse });
		check("clicking in a file means editor mode", [mode.mode, folder.panelMaximized], ["editor", false]);
		check("without running any command", fake.executed, []);
	}
	{
		const { fake, context } = await start({ globalState: { mode: "editor" }, workspaceState: { panelMaximized: false } });
		const writes = [];
		for (const state of [context.globalState, context.workspaceState]) {
			const update = state.update.bind(state);
			state.update = (key, value) => (writes.push(key), update(key, value));
		}
		await fake.fireSelection({ kind: fake.vscode.TextEditorSelectionChangeKind.Keyboard });
		check("typing while already in editor mode saves nothing", writes, []);
	}

	// Opening tabs
	{
		const { fake, mode } = await start({ globalState: { mode: "view" } });
		fake.executed.length = 0;
		await fake.fireTabsChanged({ opened: [{ input: new fake.vscode.TabInputText(fake.vscode.Uri.file("/a.md")) }] });
		await fake.fireTabsChanged({ opened: [{ input: new fake.vscode.TabInputWebview("page") }] });
		await settle();
		check("a tab leaves the panel, such as the comments, open", fake.executed, []);
		check("and keeps the mode", mode.mode, "view");
	}

	// The view the next window opens on, named without showing it
	{
		const { fake, mode } = await start({ globalState: { mode: "view", view: "workbench.view.extension.pullRequests" } });
		await fake.run("layoutModes.rememberView", "workbench.view.extension.thisPullRequest", "/shop.worktrees/fix");
		check("rememberView remembers the view for the next window and shows nothing here", [mode.mode, mode.view, fake.executed], ["view", "workbench.view.extension.thisPullRequest", []]);
		const next = await start({ globalState: { ...mode }, keep: true, folders: ["/shop.worktrees/fix"], hasPullRequest: () => false });
		check("and the next window opens on it at once, asking nothing", next.fake.executed, ["workbench.action.closePanel", "workbench.view.extension.thisPullRequest"]);
		const later = await start({ globalState: { ...next.mode }, keep: true, folders: ["/shop.worktrees/fix"], hasPullRequest: () => false });
		check("once: a reload after it asks", later.fake.executed.some((c) => c[0] === "pullRequests.branchHasPullRequest"), true);
	}

	// This Pull Request, remembered from another folder, as a window opens
	{
		const THIS = "workbench.view.extension.thisPullRequest";
		const EXPLORER = "workbench.view.explorer";
		const remembered = { mode: "view", view: THIS };
		const extensions = [
			{ packageJSON: { contributes: { views: { explorer: [], thisPullRequest: [{ id: "pullRequests.block" }] } } } },
		];
		const open = (hasPullRequest) => start({ globalState: remembered, keep: true, folders: ["/shop"], extensions, hasPullRequest });
		// The views shown, in order
		const shown = (fake) => fake.executed.map((c) => (Array.isArray(c) ? c[0] : c)).map((c) => ({ "pullRequests.block.open": THIS, "workbench.explorer.fileView.open": EXPLORER })[c] || c).filter((c) => c === THIS || c === EXPLORER);

		const without = await open(() => false);
		check("on a branch with no pull request, the Explorer shows and This Pull Request never does", shown(without.fake), [EXPLORER]);
		check("and This Pull Request is still remembered, for a folder with one", [without.mode.mode, without.mode.view], ["view", THIS]);
		await without.fake.run("layoutModes.view", { view: THIS });
		check("opening it by hand shows it", shown(without.fake).at(-1), THIS);

		check("on a branch known to have one, it shows at once", shown((await open(() => true)).fake), [THIS]);
		check("when Pull Requests can't say, signed out or offline, it shows as before", shown((await open(() => undefined)).fake).at(-1), THIS);
		const missing = () => {
			throw new Error("command 'pullRequests.branchHasPullRequest' not found");
		};
		check("with no Pull Requests extension it shows as before", shown((await open(missing)).fake), [THIS]);

		// GitHub's answer comes later
		const slow = async () => {
			let answer;
			const github = new Promise((resolve) => (answer = resolve));
			const window = await open(({ wait }) => (wait ? github : undefined));
			return { ...window, answer: async (has) => (answer(has), await settle()) };
		};
		const found = await slow();
		check("while GitHub is asked, the Explorer shows", shown(found.fake), [EXPLORER]);
		await found.answer(true);
		check("and a pull request it finds switches to This Pull Request", shown(found.fake), [EXPLORER, THIS]);
		const stale = await open(({ wait }) => !!wait);
		check("as does one the saved list didn't have yet", shown(stale.fake), [EXPLORER, THIS]);
		const offline = await open(({ wait }) => (wait ? undefined : false));
		check("offline, a saved list without one leaves the Explorer", shown(offline.fake), [EXPLORER]);
		const none = await slow();
		await none.answer(false);
		check("one it doesn't find leaves the Explorer", shown(none.fake), [EXPLORER]);
		for (const [what, act] of [
			["picking another view", (fake) => fake.run("layoutModes.view", { view: "workbench.view.search" })],
			["typing in a file", (fake) => fake.fireSelection({ kind: fake.vscode.TextEditorSelectionChangeKind.Keyboard })],
			["opening a file", (fake) => fake.fireTabsChanged({ opened: [{ input: new fake.vscode.TabInputText(fake.vscode.Uri.file("/a.md")) }] })],
		]) {
			const window = await slow();
			await act(window.fake);
			await window.answer(true);
			check(`${what} meanwhile leaves the side bar alone`, shown(window.fake), [EXPLORER]);
		}
	}

	check.done();
})();
