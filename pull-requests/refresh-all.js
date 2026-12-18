// One Refresh for every view of the extension. parts(from) names, at the click,
// what each open view asks GitHub for; each is asked once, and a click while
// a round is under way joins that round instead of starting another, so
// every view shows the same moment. `from` is the view whose button was clicked.
function sharedRefresh(parts) {
	let round;
	return (from) => {
		if (round) return round;
		round = Promise.all(parts(from).map((part) => Promise.resolve().then(part).catch(() => {}))).finally(() => {
			round = undefined;
		});
		return round;
	};
}

module.exports = { sharedRefresh };
