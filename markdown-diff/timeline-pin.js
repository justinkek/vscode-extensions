// Timeline shows the file of a text or custom editor, and nothing while a
// rendered diff is in front. So a diff from git, as Timeline opens one, pins
// Timeline on its file while the text diff is still in front, and Timeline
// is unpinned once a tab for another file comes to the front
const path = require("path");

function timelinePin(vscode) {
	// The path Timeline is pinned on, while this pinned it
	let pinned;
	const toggle = async () => {
		try {
			await vscode.commands.executeCommand("timeline.toggleFollowActiveEditor");
			return true;
		} catch {
			// Timeline's command exists only once its view has been shown
			return false;
		}
	};
	// The file of a tab, or a rendered diff's file name from its title
	const fileOf = (tab) => {
		const input = tab && tab.input;
		if (!input) return {};
		if (input.modified) return { path: input.modified.path };
		if (input.uri) return { path: input.uri.path };
		if (typeof input.viewType === "string" && input.viewType.endsWith("markdownDiff.page")) return { page: tab.label };
		return {};
	};
	const isPinned = (tab) => {
		const file = fileOf(tab);
		if (file.path) return file.path === pinned;
		return file.page === `${path.basename(pinned)} (rendered diff)`;
	};
	return {
		get pinned() {
			return pinned;
		},
		// Before a Timeline diff's text tab is swapped for its page
		async pin(original, modified) {
			if (![original, modified].some((u) => u.scheme === "git")) return;
			if (pinned === modified.path) return;
			if (pinned && (await toggle())) pinned = undefined;
			if (await toggle()) pinned = modified.path;
		},
		// The tab in front changed
		async follow(tab) {
			if (!pinned || isPinned(tab)) return;
			pinned = undefined;
			await toggle();
		},
	};
}

module.exports = { timelinePin };
