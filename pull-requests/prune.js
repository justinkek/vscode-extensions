// What's kept per pull request - in VS Code's saved state and in files beside
// it - dropped once the pull request is merged or hasn't been opened or in
// the open list for 30 days, so none of it grows forever. A pull request is
// "owner/repo#number", in any case.
const fs = require("fs");
const path = require("path");

const DAY = 24 * 60 * 60 * 1000;
const KEEP_MS = 30 * DAY;
// When each pull request was last opened or in the open list
const USED_KEY = "pullRequests.lastUsed";
// The saved state kept per pull request, each { "owner/repo#number": ... }
const PER_PULL_REQUEST_KEYS = ["pullRequests.lastViewedCommits", "pullRequests.viewedAtCommits", "pullRequests.shownHeads", "seenHeads", "reviewsTold", "reviewDrafts", "overviewDrafts"];

const normal = (key) => String(key).toLowerCase();

// Pull requests opened or listed now; a time already written today is left
// as it is, so a list loaded again writes nothing
function markUsed(state, keys, now = Date.now()) {
	const used = state.get(USED_KEY) || {};
	const at = new Date(now).toISOString();
	const fresh = keys.map(normal).filter((key) => !used[key] || now - Date.parse(used[key]) >= DAY);
	if (!fresh.length) return;
	state.update(USED_KEY, { ...used, ...Object.fromEntries(fresh.map((key) => [key, at])) });
}

// This Pull Request's saved copies, one file per pull request in a folder per
// repository: { key, file }
async function cacheFiles(storage) {
	const root = path.join(storage, "this-pull-request");
	const found = [];
	let repos = [];
	try {
		repos = await fs.promises.readdir(root);
	} catch {
		return found;
	}
	for (const repo of repos) {
		let names = [];
		try {
			names = await fs.promises.readdir(path.join(root, repo));
		} catch {
			continue;
		}
		for (const name of names) {
			const number = /^(\d+)\.json$/.exec(name);
			if (number) found.push({ key: normal(`${repo.replace("__", "/")}#${number[1]}`), file: path.join(root, repo, name) });
		}
	}
	return found;
}

// The overviews' saved copies, named "owner_repo_number.json", dropped by
// when they were last written, since an underscore in a name makes the pull
// request ambiguous; the ones kept are named in keepFiles
async function pruneOverviews(storage, keepFiles, now) {
	const dir = path.join(storage, "overviews");
	let names = [];
	try {
		names = await fs.promises.readdir(dir);
	} catch {
		return 0;
	}
	let dropped = 0;
	for (const name of names) {
		if (!name.endsWith(".json") || keepFiles.includes(name)) continue;
		const file = path.join(dir, name);
		try {
			const stat = await fs.promises.stat(file);
			if (now - stat.mtimeMs < KEEP_MS) continue;
			await fs.promises.unlink(file);
			dropped++;
		} catch {}
	}
	return dropped;
}

// Everything kept for a pull request merged (merged) or unused for 30 days
// dropped, except the pull requests in keep. One with no time yet - kept from
// before times were written - is given now, so it goes 30 days from now.
// Never throws, and blocks nothing: files are read and removed asynchronously.
async function prune(state, storage, { keep = [], merged = [], keepOverviews = [], now = Date.now() } = {}) {
	const kept = new Set(keep.map(normal));
	const done = new Set(merged.map(normal));
	const used = { ...(state.get(USED_KEY) || {}) };
	const files = await cacheFiles(storage);
	const keys = new Set([...Object.keys(used), ...files.map((f) => f.key)]);
	for (const name of PER_PULL_REQUEST_KEYS) for (const key of Object.keys(state.get(name) || {})) keys.add(normal(key));
	const at = new Date(now).toISOString();
	// Text typed and not sent on a merged pull request goes by its age alone
	const typed = new Set(Object.keys(state.get("overviewDrafts") || {}).map(normal));
	const stale = new Set();
	for (const key of keys) {
		if (kept.has(key)) {
			used[key] = used[key] || at;
			continue;
		}
		if ((done.has(key) && !typed.has(key)) || (used[key] && now - Date.parse(used[key]) >= KEEP_MS)) stale.add(key);
		else used[key] = used[key] || at;
	}
	for (const key of stale) delete used[key];
	const updates = [state.update(USED_KEY, used)];
	for (const name of PER_PULL_REQUEST_KEYS) {
		const before = state.get(name);
		if (!before || typeof before !== "object") continue;
		const after = Object.fromEntries(Object.entries(before).filter(([key]) => !stale.has(normal(key))));
		if (Object.keys(after).length !== Object.keys(before).length) updates.push(state.update(name, after));
	}
	let droppedFiles = 0;
	for (const { key, file } of files) {
		if (!stale.has(key)) continue;
		try {
			await fs.promises.unlink(file);
			droppedFiles++;
		} catch {}
	}
	droppedFiles += await pruneOverviews(storage, keepOverviews, now);
	await Promise.all(updates.map((u) => Promise.resolve(u).catch(() => {})));
	return { dropped: [...stale], droppedFiles };
}

module.exports = { prune, markUsed, USED_KEY, PER_PULL_REQUEST_KEYS, KEEP_MS };
