// The one owner of what GitHub said of each pull request and its review, and
// of every change made to them: gh run in the repository, GitHub's answers
// kept on disk, each review as last loaded, and the sends. Whatever shows a
// review reads it from one of these, so GitHub is asked once for them all.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const review = require("./review");
const { sendsOf } = require("./sends");
const { exec, ghExec } = require("../gh");

const RECENT_MS = 10 * 1000;
// A write's temp file left by a window that quit before renaming it, taken
// out once the folder is set; one younger than STALE_TEMP_MS may be another
// window's write still running, so it's left
const STALE_TEMP_MS = 60000;
async function removeStaleTemps(dir, now = Date.now()) {
	const kinds = await fs.promises.readdir(dir).catch(() => []);
	await Promise.all(
		kinds.map(async (kind) => {
			const folder = path.join(dir, kind);
			const names = await fs.promises.readdir(folder).catch(() => []);
			await Promise.all(
				names
					.filter((name) => name.endsWith(".tmp"))
					.map(async (name) => {
						const file = path.join(folder, name);
						const stat = await fs.promises.stat(file).catch(() => undefined);
						if (stat && now - stat.mtimeMs > STALE_TEMP_MS) await fs.promises.rm(file, { force: true }).catch(() => {});
					}),
			);
		}),
	);
}

// jobs: what the sends run in (see background-jobs.js); uploadToken: a GitHub
// sign-in's token, asked for as a file is uploaded
function reviewsOf({ storageDir, jobs, uploadToken } = {}) {
	// gh, with a read asked again while the same one is still running sharing
	// its answer; a change (-X, or a GraphQL mutation) always runs
	const reading = new Map();
	function gh(args, cwd) {
		if (args.includes("-X") || args.some((a) => /^query=\s*mutation\b/.test(a))) return ghExec(args, cwd);
		const key = JSON.stringify([cwd, args]);
		if (!reading.has(key)) {
			const answer = ghExec(args, cwd);
			reading.set(key, answer);
			const done = () => reading.get(key) === answer && reading.delete(key);
			answer.then(done, done);
		}
		return reading.get(key);
	}

	// What GitHub last said, kept in the storage folder across
	// reloads: a pull request's details by folder and branch ("pr"), and its
	// review by repository and number ("review")
	const cacheFile = (kind, key) =>
		storageDir && path.join(storageDir, kind, crypto.createHash("sha1").update(key).digest("hex") + ".json");
	function readCache(kind, key) {
		try {
			return JSON.parse(fs.readFileSync(cacheFile(kind, key), "utf8"));
		} catch {
			return undefined;
		}
	}
	// The writes still running, by file: each waits for the one before it, so
	// the last asked for is the one kept, and each lands whole by a rename, so a
	// window reading the file meanwhile gets the old answer or the new, never
	// half of one
	const writing = new Map();
	let written = 0;
	function writeCache(kind, key, value) {
		const file = cacheFile(kind, key);
		if (!file) return;
		const temp = `${file}.${process.pid}.${++written}.tmp`;
		const write = (writing.get(file) || Promise.resolve())
			.then(() => fs.promises.mkdir(path.dirname(file), { recursive: true }))
			.then(() => fs.promises.writeFile(temp, JSON.stringify(value)))
			.then(() => fs.promises.rename(temp, file))
			.catch(() => fs.promises.rm(temp, { force: true }).catch(() => {}));
		writing.set(file, write);
		write.then(() => writing.get(file) === write && writing.delete(file));
	}
	// Done once every write asked for so far has landed
	const cacheWritten = () => Promise.all([...writing.values()]);

	// The pull request a branch, or a number, names: its number, base branch,
	// head commit, every file and repository. GitHub is asked once per branch (or
	// number) and folder, and again once its branch has moved on (see
	// forgetMoved); a failed answer is asked again next time. The first ask after
	// a reload answers at once with what GitHub said before, while GitHub is
	// asked again behind it.
	const asked = new Map();
	// Each key's answer once it came, for a page drawn before it asks
	const known = new Map();
	// Keys asked of GitHub since the window opened, which the saved answer no
	// longer stands in for
	const askedOnce = new Set();
	const infoKey = async (folder, number) =>
		`${folder}\n${number || (await exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], folder)).trim()}`;
	async function pullRequestInfo(folder, number) {
		const key = await infoKey(folder, number);
		if (!asked.has(key)) {
			const saved = !askedOnce.has(key) && readCache("pr", key);
			askedOnce.add(key);
			// One ask for the pull request, its files and its review, which is kept
			// as just loaded, so the pages and the list opening next needn't ask
			const run = (args) => gh(args, folder);
			let sharedReview;
			const fetched = (async () => {
				const repo = review.repoFromRemote(await exec("git", ["remote", "get-url", "origin"], folder));
				if (!repo) throw new Error("origin isn't on GitHub");
				const branch = key.slice(folder.length + 1);
				const { info, review: loaded } = await review.loadPullRequest(run, { ...repo, number, branch });
				const going = loadingReviews.get(reviewKey(info));
				if (!going || going === sharedReview) keepReview(info, loaded);
				return info;
			})();
			// After a reload, a review load starting before GitHub answers waits for
			// this ask, which brings the review too, rather than asking again
			const savedKey = saved && reviewKey(saved);
			if (saved && !loadingReviews.has(savedKey)) {
				const own = () => review.loadReview(run, saved).then((loaded) => keepReview(saved, loaded));
				sharedReview = fetched.then((info) => (reviewKey(info) === savedKey ? reviews.get(savedKey) : own()), own);
				loadingReviews.set(savedKey, sharedReview);
				const done = () => loadingReviews.get(savedKey) === sharedReview && loadingReviews.delete(savedKey);
				sharedReview.then(done, done);
			}
			const answer = saved ? Promise.resolve(saved) : fetched;
			asked.set(key, answer);
			if (saved) known.set(key, saved);
			fetched.then(
				(info) => {
					known.set(key, info);
					writeCache("pr", key, info);
					if (asked.get(key) === answer) asked.set(key, fetched);
				},
				() => !saved && asked.get(key) === answer && asked.delete(key),
			);
		}
		return asked.get(key);
	}
	// The answer already known for a folder's pull request, without asking
	// GitHub: from this window or the last
	async function knownInfo(folder, number) {
		const key = await infoKey(folder, number);
		return known.get(key) || (!askedOnce.has(key) && readCache("pr", key)) || undefined;
	}

	// The answers for a folder's pull request, dropped once its branch is at
	// another commit than when they were given, so its files are asked again
	function forgetMoved(folder, number, head) {
		for (const [key, answer] of asked)
			if (key.startsWith(folder + "\n"))
				answer.then(
					(info) => {
						if (info.number !== number || info.head === head || asked.get(key) !== answer) return;
						asked.delete(key);
						if (known.get(key) === info) known.delete(key);
					},
					() => {},
				);
	}

	// Each pull request's review as last loaded, by repository and number:
	// shared by the Review Comments list and every page, and kept on disk, so a
	// page draws its comments at once and GitHub is asked behind it
	const reviews = new Map();
	// Reviews read from disk and not yet loaded again in this window
	const fromDisk = new Set();
	const loadingReviews = new Map();
	// When each review was last loaded in this window, so a page opening just
	// after the list loaded it doesn't ask again
	const loadedAt = new Map();
	const loadedRecently = (pr, within = RECENT_MS) => Date.now() - (loadedAt.get(reviewKey(pr)) || 0) < within;
	// Called with (key, review) when a load changes what a review says
	const reviewWatchers = new Set();
	const reviewKey = (pr) => `${pr.owner}/${pr.repo}#${pr.number}`;
	function savedReview(pr) {
		const key = reviewKey(pr);
		if (!reviews.has(key)) {
			const saved = readCache("review", key);
			if (saved) reviews.set(key, saved), fromDisk.add(key);
		}
		return reviews.get(key);
	}
	// What a review says, leaving out the signed image addresses, which change
	// on every load
	const reviewSays = (loaded) =>
		JSON.stringify(loaded, (k, v) => (k === "bodyHtml" ? undefined : v));
	// A review just loaded, kept and told to whatever shows it when it changed
	function keepReview(pr, loaded) {
		const key = reviewKey(pr);
		const before = reviews.get(key);
		reviews.set(key, loaded);
		loadedAt.set(key, Date.now());
		fromDisk.delete(key);
		writeCache("review", key, loaded);
		if (!before || reviewSays(before) !== reviewSays(loaded)) for (const watch of reviewWatchers) watch(key, loaded);
		return loaded;
	}
	// The review loaded from GitHub, one load at a time per pull request; fresh,
	// after a change made on GitHub, waits out a load already going, which may
	// have started before it
	function loadReview(pr, run, fresh) {
		const key = reviewKey(pr);
		const going = loadingReviews.get(key);
		if (going && !fresh) return going;
		const start = () => review.loadReview(run, pr).then((loaded) => keepReview(pr, loaded));
		const loading = going ? going.catch(() => {}).then(start) : start();
		loadingReviews.set(key, loading);
		const done = () => loadingReviews.get(key) === loading && loadingReviews.delete(key);
		loading.then(done, done);
		return loading;
	}
	const tempsRemoved = storageDir ? removeStaleTemps(storageDir) : Promise.resolve();
	// A folder's pull request as this window or the disk last had it
	const savedInfo = async (folder) => {
		const key = await infoKey(folder);
		return known.get(key) || readCache("pr", key);
	};
	const sends = sendsOf(jobs, review);
	const runIn = (folder) => Object.assign((args) => gh(args, folder), { folder });

	return {
		gh,
		runIn,
		readCache,
		writeCache,
		cacheWritten,
		staleTempsRemoved: () => tempsRemoved,
		pullRequestInfo,
		knownInfo,
		savedInfo,
		forgetMoved,
		reviewKey,
		savedReview,
		loadReview,
		// The review as loaded or saved in this window so far, read from no disk
		reviewNow: (pr) => reviews.get(reviewKey(pr)),
		loadedRecently,
		// Read from disk and not yet loaded again
		onlySaved: (pr) => fromDisk.has(reviewKey(pr)),
		watchers: reviewWatchers,
		sends,
		uploadToken,
		// A file uploaded to GitHub, for its Markdown link in a comment on the
		// pull request's repository
		upload: async (pr, file) => sends.upload(runIn(pr.folder), pr, { ...file, token: await uploadToken() }),
		// A comment posted at once (see post-comment.js)
		postComment: (pr, comment) => sends.postSingle(runIn(pr.folder), pr, comment),
	};
}

module.exports = { reviewsOf };
