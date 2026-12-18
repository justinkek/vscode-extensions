// Checks that a diff Timeline opens pins Timeline on its file while its
// rendered page is in front, and that another file in front unpins it
const { timelinePin } = require("../timeline-pin");

const { checker } = require("../../test-support/fake-vscode");
const check = checker();

const fake = (available = true) => {
	const toggles = [];
	return {
		toggles,
		commands: {
			executeCommand: async (id) => {
				if (!available) throw new Error(`command '${id}' not found`);
				toggles.push(id);
			},
		},
	};
};
const git = (p) => ({ scheme: "git", path: p });
const file = (p) => ({ scheme: "file", path: p });
const textTab = (p) => ({ label: p.split("/").pop(), input: { uri: file(p) } });
const diffTab = (p) => ({ label: p.split("/").pop(), input: { original: git(p), modified: git(p) } });
const pageTab = (p) => ({ label: `${p.split("/").pop()} (rendered diff)`, input: { viewType: "mainThreadWebview-markdownDiff.page" } });

(async () => {
	{
		const vscode = fake();
		const timeline = timelinePin(vscode);
		await timeline.pin(git("/repo/notes.md"), file("/repo/notes.md"));
		check("a diff from git pins Timeline on its file", [vscode.toggles.length, timeline.pinned], [1, "/repo/notes.md"]);
		for (const tab of [pageTab("/repo/notes.md"), diffTab("/repo/notes.md"), pageTab("/repo/notes.md"), textTab("/repo/notes.md")]) await timeline.follow(tab);
		await timeline.pin(git("/repo/notes.md"), git("/repo/notes.md"));
		check(
			"stepping through the file's Timeline, its pages, text diffs and the file itself keep it pinned, with no second pin",
			[vscode.toggles.length, timeline.pinned],
			[1, "/repo/notes.md"],
		);
		await timeline.follow(textTab("/repo/other.js"));
		check("another file in front unpins Timeline", [vscode.toggles.length, timeline.pinned], [2, undefined]);
		await timeline.follow(textTab("/repo/third.js"));
		check("once unpinned, nothing more is toggled", vscode.toggles.length, 2);
	}
	{
		const vscode = fake();
		const timeline = timelinePin(vscode);
		await timeline.pin(git("/repo/notes.md"), file("/repo/notes.md"));
		await timeline.follow(pageTab("/repo/guide.md"));
		check("another file's rendered diff unpins Timeline", [vscode.toggles.length, timeline.pinned], [2, undefined]);
	}
	{
		const vscode = fake();
		const timeline = timelinePin(vscode);
		await timeline.pin(git("/repo/notes.md"), file("/repo/notes.md"));
		await timeline.pin(git("/repo/guide.md"), file("/repo/guide.md"));
		check("a Timeline diff of another file moves the pin: unpinned, then pinned on that file", [vscode.toggles.length, timeline.pinned], [3, "/repo/guide.md"]);
	}
	{
		const vscode = fake();
		const timeline = timelinePin(vscode);
		await timeline.pin(file("/repo/notes.md"), file("/repo/notes.md"));
		check("a diff with no git side, such as a pull request's, pins nothing", [vscode.toggles.length, timeline.pinned], [0, undefined]);
	}
	{
		const vscode = fake(false);
		const timeline = timelinePin(vscode);
		await timeline.pin(git("/repo/notes.md"), file("/repo/notes.md"));
		check("with Timeline never shown, so no pin command, nothing is pinned and nothing throws", timeline.pinned, undefined);
	}
	check.done();
})();
