// Checks the marks on a pull request's file opened as text at an outdated
// comment's commit: the tab's badge, the status bar item, the title bar
// button's context key, the line above line 1, the one warning per opening,
// and Open latest from each
const path = require("path");
const { fakeVscode, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
const vscode = fake.vscode;
const Module = require("module");
const realLoad = Module._load;
Module._load = (request, ...rest) => (request === "vscode" ? vscode : realLoad(request, ...rest));
const { outdatedOf, outdatedMarks, outdatedPath } = require(path.join(__dirname, "..", "outdated-code.js"));

const commit = "abc1234def56789";
const outdatedUri = vscode.Uri.from({
	scheme: "markdownDiff-git",
	path: outdatedPath(".github/ci.yml", commit),
	query: JSON.stringify({ path: ".github/ci.yml", ref: commit, commit, base: false, isOutdated: true, rootPath: "/repo" }),
});
const baseUri = vscode.Uri.from({
	scheme: "markdownDiff-git",
	path: "/base/.github/ci.yml",
	query: JSON.stringify({ path: ".github/ci.yml", ref: commit, commit, base: true, isOutdated: false, rootPath: "/repo" }),
});
const plainUri = vscode.Uri.file("/repo/.github/ci.yml");

(async () => {
	check("an outdated file's address names its path, folder and commit", outdatedOf(outdatedUri), { root: "/repo", path: ".github/ci.yml", commit });
	check("the base side isn't outdated", outdatedOf(baseUri), undefined);
	check("a file on disk isn't outdated", outdatedOf(plainUri), undefined);
	check("its address is /@<short commit>/<path>, for the tab's name", outdatedUri.path, "/@abc1234/.github/ci.yml");

	const opened = [];
	const marks = outdatedMarks(vscode, { openLatest: async (found, uri) => opened.push([found.path, uri.toString()]) });
	const item = fake.statusBarItems.find((i) => i.id === "reviewComments.outdated");
	check("with nothing open the status bar item is hidden", item.visible, false);

	const decoration = fake.fileDecorationProviders.at(-1).provideFileDecoration(outdatedUri);
	check("the outdated tab gets a yellow O badge", [decoration.badge, decoration.tooltip, decoration.color.id], ["O", "Outdated - showing abc1234", "list.warningForeground"]);
	check("the file on disk gets none", fake.fileDecorationProviders.at(-1).provideFileDecoration(plainUri), undefined);

	const lenses = fake.codeLensProviders.at(-1).provider.provideCodeLenses({ uri: outdatedUri });
	check(
		"a line above line 1 says it's outdated and opens the latest",
		lenses.map((l) => [l.range.start.line, l.command.title, l.command.command, l.command.arguments]),
		[[0, "$(warning) Outdated - showing abc1234 · Open latest", "reviewComments.openLatest", [outdatedUri.toString()]]],
	);
	check("the file on disk gets no such line", fake.codeLensProviders.at(-1).provider.provideCodeLenses({ uri: plainUri }), []);

	const tab = { input: new vscode.TabInputText(outdatedUri) };
	vscode.window.tabGroups.all = [{ tabs: [tab] }];
	vscode.window.tabGroups.activeTabGroup = { activeTab: tab };
	fake.answers.push(undefined);
	marks.update();
	check("in front, the status bar item shows, yellow", [item.visible, item.text, item.backgroundColor.id], [true, "$(warning) Outdated - showing abc1234 · Open latest", "statusBarItem.warningBackground"]);
	check("and opens the latest", [item.command.command, item.command.arguments], ["reviewComments.openLatest", [outdatedUri.toString()]]);
	const contexts = fake.executed.filter((c) => Array.isArray(c) && c[0] === "setContext" && c[1] === "reviewComments.outdatedFiles");
	check("the title bar button's context key holds the tab's file", contexts.at(-1)[2], [outdatedUri.toString()]);
	const warnings = () => fake.messages.filter((m) => m.level === "warning").map((m) => [m.text, m.items]);
	check("opening it warns once, with Open Latest", warnings(), [["This file is outdated: showing abc1234", ["Open Latest"]]]);
	marks.update();
	check("coming back to it doesn't warn again", warnings().length, 1);

	await vscode.commands.executeCommand("reviewComments.openLatest", outdatedUri.toString());
	check("Open latest opens the file as it is now", opened, [[".github/ci.yml", outdatedUri.toString()]]);
	opened.length = 0;
	await vscode.commands.executeCommand("reviewComments.openLatest");
	check("the title bar button opens the tab in front's", opened.length, 1);

	vscode.window.tabGroups.all = [];
	vscode.window.tabGroups.activeTabGroup = { activeTab: undefined };
	marks.update();
	check("closed, the status bar item hides and the context key empties", [item.visible, fake.executed.filter((c) => Array.isArray(c) && c[1] === "reviewComments.outdatedFiles").at(-1)[2]], [false, []]);
	vscode.window.tabGroups.all = [{ tabs: [tab] }];
	vscode.window.tabGroups.activeTabGroup = { activeTab: tab };
	fake.answers.push("Open Latest");
	marks.update();
	await new Promise((r) => setTimeout(r, 0));
	check("opened again, it warns again, and Open Latest there opens the latest", [warnings().length, opened.length], [2, 2]);

	const diff = { input: new vscode.TabInputTextDiff(baseUri, outdatedUri) };
	vscode.window.tabGroups.all = [{ tabs: [diff] }];
	vscode.window.tabGroups.activeTabGroup = { activeTab: diff };
	marks.update();
	check("in a diff, both sides carry the title bar button", fake.executed.filter((c) => Array.isArray(c) && c[1] === "reviewComments.outdatedFiles").at(-1)[2].sort(), [outdatedUri.toString(), baseUri.toString()].sort());
	check("and the status bar item shows", item.visible, true);
	check.done();
})();
