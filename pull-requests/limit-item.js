// The status bar's share of GitHub's two hourly limits used, the average of
// GraphQL's and REST's: "GitHub 5% used", yellow once either is below LOW
// left and red once one is used up. Filled from the answers already asked for, and once from gh api
// rate_limit, which costs neither; hidden outside a GitHub repository.
const { leftOf, onLeft, noteRateLimit, LOW } = require("../shared/github-limit");
const { at } = require("../shared/ago");

// Another window's answers, read from the shared file this often
const READ_MS = 15 * 1000;

const usedShare = (left) => (left.limit > 0 ? (left.limit - left.remaining) / left.limit : 0);
const percent = (share) => `${Math.round(share * 100)}%`;
const number = (n) => n.toLocaleString("en-GB");

function limitText(now = Date.now()) {
	const graphql = leftOf("graphql", now);
	const rest = leftOf("core", now);
	const line = (name, left) => (left ? `${name}: ${number(left.limit - left.remaining)} of ${number(left.limit)} used (${percent(usedShare(left))}), ${number(left.remaining)} left, resets at ${at(left.reset)}` : `${name}: not known yet`);
	const lows = [graphql, rest].filter(Boolean);
	const average = lows.length ? lows.reduce((sum, left) => sum + usedShare(left), 0) / lows.length : undefined;
	return {
		text: `$(github) GitHub ${average === undefined ? "–" : `${percent(average)} used`}`,
		tooltip: ["GitHub's hourly limits", line("GraphQL", graphql), line("REST", rest), lows.some((l) => l.remaining < LOW) ? "Refreshes nobody asked for wait for the reset; what you click still goes." : ""].filter(Boolean).join("\n"),
		state: lows.some((l) => l.remaining <= 0) ? "used" : lows.some((l) => l.remaining < LOW) ? "low" : "ok",
	};
}

// The item, kept to what's left; `repo()` says whether the folder is a
// GitHub repository, `run` is the extension's gh runner
function limitItem(vscode, { repo, run, dir }) {
	const item = vscode.window.createStatusBarItem("pullRequests.githubLimit", vscode.StatusBarAlignment.Right, 99);
	item.name = "GitHub Limits";
	const update = () => {
		if (!repo()) return item.hide();
		const { text, tooltip, state } = limitText();
		item.text = text;
		item.tooltip = tooltip;
		item.backgroundColor = state === "used" ? new vscode.ThemeColor("statusBarItem.errorBackground") : state === "low" ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
		item.show();
	};
	const listening = onLeft(update);
	const timer = setInterval(update, READ_MS);
	if (timer.unref) timer.unref();
	if (repo()) run("gh", ["api", "rate_limit"], dir).then(({ err, out }) => !err && noteRateLimit(out)).catch(() => {}).finally(update);
	update();
	return { item, update, dispose: () => (listening.dispose(), clearInterval(timer), item.dispose()) };
}

module.exports = { limitItem, limitText };
