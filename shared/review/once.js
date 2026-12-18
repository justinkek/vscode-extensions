// A comment, reply, edit or review sent to GitHub at most once: the same one
// sent again while the first is still going, or within a moment of it going
// through, is dropped, so pressing Cmd+Enter twice posts it once
const AGAIN_MS = 5000;

function sendOnce({ againMs = AGAIN_MS, now = Date.now } = {}) {
	const running = new Set();
	const sent = new Map();
	// action gives false when GitHub refused it, and then it can be sent again
	return async (key, action) => {
		const at = sent.get(key);
		if (running.has(key) || (at !== undefined && now() - at < againMs)) return { dropped: true };
		running.add(key);
		try {
			const value = await action();
			if (value !== false) sent.set(key, now());
			return { value };
		} finally {
			running.delete(key);
		}
	};
}

module.exports = { sendOnce, AGAIN_MS };
