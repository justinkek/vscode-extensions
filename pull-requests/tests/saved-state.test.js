// The shared last-seen file is read once and kept in memory, written in the
// background and read again only when someone else writes it; and what's
// kept per pull request goes once it's merged or unused for 30 days.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { until, checker } = require("../../test-support/fake-vscode");
const check = checker();

const DAY = 24 * 60 * 60 * 1000;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "saved-state."));

// Every blocking read and write of the file, and every folder watch, counted
const counts = { readSync: 0, writeSync: 0, watches: 0 };
const real = { readFileSync: fs.readFileSync, writeFileSync: fs.writeFileSync, renameSync: fs.renameSync, watch: fs.watch };
const watches = [];
fs.readFileSync = (file, ...rest) => (String(file).endsWith("seen.json") && counts.readSync++, real.readFileSync(file, ...rest));
fs.writeFileSync = (file, ...rest) => (String(file).includes("seen.json") && counts.writeSync++, real.writeFileSync(file, ...rest));
fs.renameSync = (from, to) => (String(to).endsWith("seen.json") && counts.writeSync++, real.renameSync(from, to));
fs.watch = (folder, listener) => {
	counts.watches++;
	const watch = { folder, listener, closed: false, close: () => (watch.closed = true) };
	watches.push(watch);
	return watch;
};
const fire = () => watches.filter((w) => !w.closed).forEach((w) => w.listener("rename", "seen.json"));
// Each read of the file takes 50ms, as on a busy machine, so a check that
// guesses how long a read takes fails every run instead of now and then
real.readFile = fs.promises.readFile;
fs.promises.readFile = async (file, ...rest) => {
	if (String(file).endsWith("seen.json")) await new Promise((resolve) => setTimeout(resolve, 50));
	return real.readFile(file, ...rest);
};

const { Seen } = require("../../shared/seen");
const { prune, markUsed, USED_KEY } = require("../prune");

const memento = (initial = {}) => {
	const data = { ...initial };
	return { get: (key, fallback) => (key in data ? data[key] : fallback), update: async (key, value) => void (data[key] = value), keys: () => Object.keys(data), data };
};

(async () => {
	{
		const file = path.join(root, "review-seen", "seen.json");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		real.writeFileSync(file, JSON.stringify({ "o/r#1": { first: "2026-01-01T00:00:00.000Z", threads: {} } }));
		const seen = new Seen(file);
		await seen.loaded;
		const before = counts.readSync;
		for (let i = 0; i < 50; i++) seen.read();
		check("reading what was seen fifty times reads the file from disk none of them", [counts.readSync - before, Object.keys(seen.read())], [0, ["o/r#1"]]);
		seen.opened("o/r#1", "2026-02-01T00:00:00.000Z");
		check("a change shows at once, before it's written", seen.read()["o/r#1"].opened, "2026-02-01T00:00:00.000Z");
		check("and nothing waits on the disk to write it", counts.writeSync, 0);
		await seen.written();
		check("it reaches the file in the background", JSON.parse(real.readFileSync(file, "utf8"))["o/r#1"].opened, "2026-02-01T00:00:00.000Z");
		const heard = [];
		const one = seen.watch(() => heard.push("one"));
		const two = seen.watch(() => heard.push("two"));
		check("two callbacks share one watch on the folder", counts.watches, 1);
		seen.viewed("o/r#1", "T1", "2026-02-02T00:00:00.000Z");
		await seen.written();
		fire();
		check("an event starts a read of the file", seen.checking, true);
		await until(() => !seen.checking);
		check("its own write wakes no one", heard, []);
		const other = JSON.parse(real.readFileSync(file, "utf8"));
		other["o/r#2"] = { first: "2026-02-03T00:00:00.000Z", threads: {} };
		real.writeFileSync(file, JSON.stringify(other));
		fire();
		fire();
		await until(() => !seen.checking);
		check("another window's write is read once and wakes each callback once", [heard, !!seen.read()["o/r#2"]], [["one", "two"], true]);
		const elsewhere = JSON.parse(real.readFileSync(file, "utf8"));
		elsewhere["o/r#3"] = { first: "2026-02-04T00:00:00.000Z", threads: {} };
		real.writeFileSync(file, JSON.stringify(elsewhere));
		seen.opened("o/r#1", "2026-03-01T00:00:00.000Z");
		await seen.written();
		const after = JSON.parse(real.readFileSync(file, "utf8"));
		check("a write keeps what another window wrote before the watch heard of it", [!!after["o/r#3"], after["o/r#1"].opened], [true, "2026-03-01T00:00:00.000Z"]);
		one.dispose();
		two.dispose();
		check("the watch closes once no one listens", watches[0].closed, true);
	}
	{
		const now = Date.parse("2026-11-14T12:00:00.000Z");
		const ago = (days) => new Date(now - days * DAY).toISOString();
		const storage = path.join(root, "storage");
		const cacheDir = path.join(storage, "this-pull-request", "owner__shop");
		fs.mkdirSync(cacheDir, { recursive: true });
		for (const n of [1, 2, 3, 4, 5]) real.writeFileSync(path.join(cacheDir, `${n}.json`), "{}");
		const overviews = path.join(storage, "overviews");
		fs.mkdirSync(overviews, { recursive: true });
		for (const n of [1, 2]) real.writeFileSync(path.join(overviews, `owner_shop_${n}.json`), "{}");
		fs.utimesSync(path.join(overviews, "owner_shop_1.json"), new Date(now - 40 * DAY), new Date(now - 40 * DAY));
		const perPullRequest = (value) => Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`owner/shop#${n}`, value]));
		const state = memento({
			[USED_KEY]: { "owner/shop#1": ago(40), "owner/shop#2": ago(2), "owner/shop#3": ago(40), "owner/shop#4": ago(1) },
			"pullRequests.viewedAtCommits": perPullRequest({ "a.js": { oid: "aaa", at: ago(40) } }),
			"pullRequests.lastViewedCommits": perPullRequest("aaa"),
			"pullRequests.shownHeads": perPullRequest({ head: "aaa" }),
			seenHeads: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`owner/shop#${n}`, "aaa"])),
			reviewDrafts: { "owner/shop#1": "half a review" },
			"pullRequests.sinceLastViewed": true,
		});
		const { dropped } = await prune(state, storage, { keep: ["owner/shop#3"], merged: ["owner/shop#4"], now });
		const left = (key) => Object.keys(state.get(key)).sort();
		check(
			"a pull request unused for 30 days and one merged lose what's kept for them; one used lately, the one shown and one with no time yet keep it",
			[dropped.sort(), left("pullRequests.viewedAtCommits"), left("pullRequests.lastViewedCommits"), left("pullRequests.shownHeads"), left("seenHeads"), left("reviewDrafts")],
			[["owner/shop#1", "owner/shop#4"], ["owner/shop#2", "owner/shop#3", "owner/shop#5"], ["owner/shop#2", "owner/shop#3", "owner/shop#5"], ["owner/shop#2", "owner/shop#3", "owner/shop#5"], ["owner/shop#2", "owner/shop#3", "owner/shop#5"], []],
		);
		check("their saved copies go too", fs.readdirSync(cacheDir).sort(), ["2.json", "3.json", "5.json"]);
		check("an overview's saved copy goes once it's 30 days unwritten", fs.readdirSync(overviews), ["owner_shop_2.json"]);
		check("one kept from before times were written gets one now, so it goes 30 days on", state.get(USED_KEY)["owner/shop#5"], new Date(now).toISOString());
		check("a setting that isn't per pull request is left alone", state.get("pullRequests.sinceLastViewed"), true);
		const writes = [];
		const counted = { get: state.get, update: (key, value) => (writes.push(key), state.update(key, value)) };
		markUsed(counted, ["owner/shop#2", "Owner/Shop#9"], now);
		markUsed(counted, ["owner/shop#2", "owner/shop#9"], now + 60 * 1000);
		check("opening or listing a pull request writes its time, at most once a day", [writes.length, state.get(USED_KEY)["owner/shop#9"]], [1, new Date(now).toISOString()]);
	}
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
