// How soon coming back to a window, a tab or a view asks again
const REFRESH_GAP_MS = 5 * 1000;
// How soon coming back to the window asks GitHub again: each time costs
// points of GitHub's hourly 5,000, and switching windows is often
const FOCUS_GAP_MS = 60 * 1000;

// A gate that opens at most once every `gap` milliseconds per key: true the
// first time and once the gap has passed, false in between
function refreshGate(gap = REFRESH_GAP_MS, now = () => Date.now()) {
	const asked = new Map();
	const gate = (key = "") => {
		const last = asked.get(key);
		if (last !== undefined && now() - last < gap) return false;
		asked.set(key, now());
		return true;
	};
	gate.mark = (key = "") => asked.set(key, now());
	return gate;
}

module.exports = { REFRESH_GAP_MS, FOCUS_GAP_MS, refreshGate };
