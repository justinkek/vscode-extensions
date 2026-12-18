// How long ago a time was, worded the same in every extension, as GitHub
// words it: "just now", "5 minutes ago", "yesterday", "last week",
// "3 weeks ago", and past 30 days the date, "on 3 Nov" or "on 3 Nov 2025".
// `time` is anything Date takes: an ISO string or milliseconds. ago() uses
// nothing outside itself, so a page's script can carry its source.
function ago(time, now = Date.now()) {
	if (time === undefined || time === null || time === "") return "";
	const then = new Date(time);
	const seconds = Math.max(0, (now - then.getTime()) / 1000);
	if (Number.isNaN(seconds)) return "";
	if (seconds >= 30 * 86400) {
		const sameYear = then.getFullYear() === new Date(now).getFullYear();
		return `on ${then.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) })}`;
	}
	const words = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
	for (const [size, unit] of [
		[7 * 86400, "week"],
		[86400, "day"],
		[3600, "hour"],
		[60, "minute"],
	])
		if (seconds >= size) return words.format(-Math.floor(seconds / size), unit);
	return "just now";
}

// A time as the local date and time, "3 Nov 2026, 14:06": the hover text
// wherever ago() is shown
function at(time) {
	if (time === undefined || time === null || time === "") return "";
	const date = new Date(time);
	if (Number.isNaN(date.getTime())) return "";
	const day = date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
	const clock = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
	return `${day}, ${clock}`;
}

module.exports = { ago, at };
