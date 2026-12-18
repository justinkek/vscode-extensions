// What a key pressed in the pull request list does, kept apart from the page
// so the tests can check it outside VS Code. Loaded by the page as a plain
// script (window.PullRequestListKeys) and by the tests with require().
(function (exportTo) {
	// `key` is a keydown event's key, `at` the selected block's place among
	// the blocks shown (-1 when none is), `count` how many are shown. Gives
	// { move: index }, { open: true } (Enter: its worktree, or for a merged
	// one its overview), { overview: true } (Space or Shift+Enter), { search:
	// text } (the box focused with that text typed into it), { search: "",
	// up: true } (Up from the first block), { expand: true } (Down from the
	// last block when `below` says a collapsed group follows it), { expand:
	// true, above: true } (Up from the first block of a group when `above`
	// says the group just above it is collapsed), { collapse: true } (Left:
	// the selected block's group), { reorder: -1 or 1 } (Alt+Up or Alt+Down:
	// the selected block moved up or down within its group), { extend: index }
	// (Shift+Up or Shift+Down: the picked range grown or shrunk to that block)
	// or undefined for a key it leaves alone.
	function listKey({ key, shiftKey, metaKey, ctrlKey, altKey }, at, count, { below = false, above = false } = {}) {
		if (altKey && !metaKey && !ctrlKey && !shiftKey && at >= 0 && (key === "ArrowUp" || key === "ArrowDown")) return { reorder: key === "ArrowUp" ? -1 : 1 };
		if (shiftKey && !metaKey && !ctrlKey && !altKey && at >= 0 && (key === "ArrowUp" || key === "ArrowDown")) return { extend: key === "ArrowUp" ? Math.max(at - 1, 0) : Math.min(at + 1, count - 1) };
		if (metaKey || ctrlKey || altKey) return;
		const last = count - 1;
		if (key === "ArrowDown" && count && at === last && below) return { expand: true };
		if (key === "ArrowUp" && at >= 0 && above) return { expand: true, above: true };
		if (key === "ArrowLeft" && at >= 0) return { collapse: true };
		if (key === "ArrowDown") return count ? { move: Math.min(at + 1, last) } : undefined;
		if (key === "ArrowUp") return at <= 0 ? { search: "", up: true } : { move: at - 1 };
		if (key === "Home") return count ? { move: 0 } : undefined;
		if (key === "End") return count ? { move: last } : undefined;
		if (key === "Enter" && at >= 0) return shiftKey ? { overview: true } : { open: true };
		if (key === " " && at >= 0) return { overview: true };
		if (key === "/") return { search: "" };
		if (key.length === 1 && key !== " ") return { search: key };
	}

	exportTo.PullRequestListKeys = { listKey };
	if (typeof module !== "undefined") module.exports = exportTo.PullRequestListKeys;
})(typeof window !== "undefined" ? window : {});
