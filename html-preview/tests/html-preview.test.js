// Opens HTML tabs against a stand-in for VS Code and checks when Live Preview
// replaces them, and what the Show source button opens.
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const PAGE = "/repo/docs/page.html";
// Long enough for the stand-in Live Preview's tab to open
const previewOpened = () => new Promise((resolve) => setTimeout(resolve, 40)).then(() => settle());

// Longer than the preview is waited for
const SLOW_MS = load(path.join(__dirname, ".."), fakeVscode().vscode).timing ? 60 : 5300;

// A window with Live Preview installed (unless `missing`), one group holding
// `others` besides the HTML tab the test opens
function start({ settings = {}, missing = false, others = 0, context = fakeContext() } = {}) {
	const fake = fakeVscode({ settings });
	const { vscode } = fake;
	vscode.extensions.getExtension = (id) => (!missing && id === "ms-vscode.live-server" ? { id } : undefined);
	const group = { viewColumn: 1, tabs: Array.from({ length: others }, () => ({})) };
	vscode.window.tabGroups.all = [group];
	vscode.window.tabGroups.activeTabGroup = group;
	// A closed tab, or each of several, leaves its group
	vscode.window.tabGroups.close = async (tabs) => {
		for (const tab of [tabs].flat()) {
			fake.closedTabs.push(tab);
			tab.group.tabs = tab.group.tabs.filter((t) => t !== tab);
		}
	};
	// Live Preview's command returns before its tab opens beside, in a second
	// group, which comes to the front
	fake.commandResults["livePreview.start.preview.atFile"] = () => {
		setTimeout(() => {
			const preview = { input: new vscode.TabInputWebview("mainThreadWebview-browserPreview"), isActive: true };
			const beside = { viewColumn: 2, tabs: [preview] };
			preview.group = beside;
			vscode.window.tabGroups.all.push(beside);
			vscode.window.tabGroups.activeTabGroup = beside;
			fake.fireTabsChanged({ opened: [preview] });
		}, 20);
	};
	const extension = load(path.join(__dirname, ".."), vscode);
	if (extension.timing) extension.timing.openMs = 30;
	extension.activate(context);
	// Opens a tab in front: text by default, or any other input
	const open = async (input = new vscode.TabInputText(vscode.Uri.file(PAGE))) => {
		const tab = { input, isActive: true, group };
		group.tabs.push(tab);
		await fake.fireTabsChanged({ opened: [tab] });
		await previewOpened();
		return tab;
	};
	return { fake, vscode, open, group };
}
const previewed = (fake) => fake.executed.filter((c) => Array.isArray(c) && c[0] === "livePreview.start.preview.atFile").map((c) => c[1].path);

(async () => {
	check(
		"declares Microsoft's Live Preview as a dependency, so VS Code installs it with this one",
		JSON.parse(require("fs").readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).extensionDependencies,
		["ms-vscode.live-server"],
	);
	{
		const { fake, vscode, group } = await start();
		const tab = { input: new vscode.TabInputText(vscode.Uri.file(PAGE)), isActive: true, group };
		group.tabs.push(tab);
		await fake.fireTabsChanged({ changed: [tab] });
		await previewOpened();
		check("an HTML file opened with a single click, reusing the preview tab, opens in Live Preview", previewed(fake), [PAGE]);
	}
	{
		const { fake, vscode, group } = await start({ others: 1 });
		// The event's tab carries a copy of its group, not the live one
		const tab = { input: new vscode.TabInputText(vscode.Uri.file(PAGE)), isActive: true, group: { ...group } };
		tab.group.tabs = group.tabs;
		group.tabs.push(tab);
		vscode.window.tabGroups.close = async (t) => {
			fake.closedTabs.push(t);
			group.tabs = group.tabs.filter((x) => x !== t);
		};
		await fake.fireTabsChanged({ opened: [tab] });
		await previewOpened();
		check("with the event's group gone stale, the preview still moves back beside the other tabs", fake.executed.includes("workbench.action.moveEditorToPreviousGroup"), true);
	}
	{
		const { fake, open } = await start();
		const tab = await open();
		check("an HTML file opened as text opens in Live Preview", previewed(fake), [PAGE]);
		check("and its text tab is closed", fake.closedTabs, [tab]);
		check("alone in its group, the preview stays where Live Preview put it", fake.executed.includes("workbench.action.moveEditorToPreviousGroup"), false);
	}
	{
		const { fake, open } = await start({ others: 2 });
		await open();
		check("beside other tabs, the preview is moved back into their group", fake.executed.includes("workbench.action.moveEditorToPreviousGroup"), true);
	}
	{
		// The pull request overview, a webview, is the group's only other tab
		const { fake, vscode, open, group } = await start();
		group.tabs.push({ input: new vscode.TabInputWebview("mainThreadWebview-pullRequests.overview") });
		await open();
		check("beside a webview such as the pull request overview, the preview is moved back into its group", fake.executed.includes("workbench.action.moveEditorToPreviousGroup"), true);
	}
	{
		// A preview restored with the window, which Live Preview doesn't track
		const { fake, vscode, open, group } = await start();
		const old = { input: new vscode.TabInputWebview("mainThreadWebview-browserPreview"), group };
		group.tabs.push(old);
		const tab = await open();
		check("a preview tab already open is closed before the new one opens, leaving no blank copy", fake.closedTabs, [old, tab]);
	}
	{
		// Live Preview's server didn't start, so its tab never opens
		const { fake, open } = await start();
		fake.commandResults["livePreview.start.preview.atFile"] = () => {};
		await open();
		await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
		check("the text stays when the preview doesn't open", fake.closedTabs, []);
	}
	{
		const { fake, vscode, group } = await start();
		const tab = { input: new vscode.TabInputText(vscode.Uri.file(PAGE)), isActive: true, group };
		group.tabs.push(tab);
		const fired = fake.fireTabsChanged({ opened: [tab] });
		vscode.workspace.textDocuments.push({ uri: vscode.Uri.file(PAGE), isDirty: true });
		await fired;
		await previewOpened();
		check("and when it was typed in while the preview opened", fake.closedTabs, []);
	}
	{
		const { fake, vscode, open } = await start();
		await open(new vscode.TabInputText(vscode.Uri.file("/repo/notes.md")));
		await open(new vscode.TabInputTextDiff(vscode.Uri.file(PAGE), vscode.Uri.file(PAGE)));
		await open(new vscode.TabInputText(vscode.Uri.parse("untitled:Untitled-1.html")));
		check("not for other files, diffs or untitled files", previewed(fake), []);
	}
	{
		const { fake, vscode, open } = await start();
		vscode.workspace.textDocuments.push({ uri: vscode.Uri.file(PAGE), isDirty: true });
		await open();
		check("not for a file with unsaved changes", previewed(fake), []);
	}
	{
		const { fake, open } = await start({ missing: true });
		fake.answers.push("Install");
		await open();
		check("not without Live Preview", previewed(fake), []);
		check(
			"which is said, with a button to Live Preview's page in the Extensions view",
			[fake.messages.map((m) => [m.text, m.items]), fake.executed.filter((c) => Array.isArray(c) && c[0] === "extension.open")],
			[
				[["HTML files open as code because the Live Preview extension isn't installed. Install it to open them as a page.", ["Install"]]],
				[["extension.open", "ms-vscode.live-server"]],
			],
		);
	}
	{
		const context = fakeContext();
		const first = await start({ missing: true, context });
		await first.open();
		const { fake, open } = await start({ missing: true, context });
		await open();
		check("only once, however many windows open HTML later", fake.messages.length, 0);
	}
	{
		const { fake, open } = await start({ missing: true, settings: { "htmlPreview.openAsPreview": false } });
		await open();
		check("and not when turned off", fake.messages.length, 0);
	}
	{
		const { fake, open } = await start({ settings: { "htmlPreview.openAsPreview": false } });
		await open();
		check("not when turned off", previewed(fake), []);
	}
	{
		const { fake, open } = await start();
		const tab = await open();
		tab.isActive = false;
		await fake.fireTabsChanged({ opened: [tab] });
		check("not for a tab opened behind another", previewed(fake), [PAGE]);
	}

	// Show source
	{
		const { fake, open } = await start();
		await open();
		await fake.run("htmlPreview.showSource");
		check("Show source opens the previewed file as text, in the preview's group", fake.shown.map((s) => [s.uri.path, s.options]), [
			[PAGE, { viewColumn: 2, preview: false }],
		]);
		fake.executed.length = 0;
		await open();
		check("and the file stays as text when its tab opens again", previewed(fake), []);
	}
	{
		const { fake, vscode } = await start();
		await fake.fireActiveEditor({ document: { uri: vscode.Uri.file("/repo/other.html") } });
		await fake.run("htmlPreview.showSource");
		check("a preview opened with Live Preview's own button shows the last HTML file in front", fake.shown.map((s) => s.uri.path), [
			"/repo/other.html",
		]);
	}
	{
		const { fake } = await start();
		await fake.run("htmlPreview.showSource");
		check("with nothing previewed, Show source says so", fake.messages.map((m) => m.level), ["warning"]);
	}
	{
		const { fake, vscode, open } = await start();
		const selection = new vscode.Range(new vscode.Position(4, 0), new vscode.Position(4, 0));
		await fake.run("htmlPreview.openSource", vscode.Uri.file(PAGE), { selection });
		await open();
		check(
			"a file another extension opens as text, at a line, stays as text",
			[fake.shown.map((s) => [s.uri.path, s.options.preview, s.options.selection === selection]), previewed(fake)],
			[[[PAGE, false, true]], []],
		);
	}
	check.done();
})();
