// The commits whose checks on GitHub have all finished, kept in a file so a
// reload doesn't ask GitHub about them again. Each entry is keyed by the
// repository and the commit, with the time it was saved. At most MAX entries
// are kept, the most recently saved; one older than MAX_AGE_MS is dropped and
// asked again, since a check run again on GitHub changes its answer. The file
// is deleted once nothing is left in it, and one that can't be read counts
// as empty.
const fs = require("fs");
const path = require("path");

const MAX = 5000;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FILE = "commit-checks.json";

const keyOf = (repo, sha) => `${repo.owner}/${repo.repo} ${sha}`;

// The entries still young enough, the newest MAX of them
function prune(entries, now = Date.now()) {
	const young = Object.entries(entries || {}).filter(([, e]) => e && e.status && typeof e.at === "number" && now - e.at < MAX_AGE_MS);
	young.sort((a, b) => b[1].at - a[1].at);
	return Object.fromEntries(young.slice(0, MAX));
}

function read(file, now = Date.now()) {
	try {
		const data = JSON.parse(fs.readFileSync(file, "utf8"));
		return prune(data && data.entries, now);
	} catch {
		return {};
	}
}

function write(file, entries, now = Date.now()) {
	const kept = prune(entries, now);
	try {
		if (!Object.keys(kept).length) {
			fs.rmSync(file, { force: true });
			return kept;
		}
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const temp = `${file}.${process.pid}.tmp`;
		fs.writeFileSync(temp, JSON.stringify({ entries: kept }));
		fs.renameSync(temp, file);
	} catch {}
	return kept;
}

class CheckStore {
	constructor(file) {
		this.file = file;
		this.entries = file ? read(file) : {};
	}
	// The finished answer saved for a commit, while it's young enough
	get(repo, sha, now = Date.now()) {
		const e = repo && this.entries[keyOf(repo, sha)];
		return e && now - e.at < MAX_AGE_MS ? e.status : undefined;
	}
	// The finished answers among `found`, saved in one write
	save(repo, found, now = Date.now()) {
		if (!repo) return;
		let added = false;
		for (const [sha, status] of Object.entries(found)) {
			if (!status || !status.final) continue;
			this.entries[keyOf(repo, sha)] = { status, at: now };
			added = true;
		}
		if (added && this.file) this.entries = write(this.file, this.entries, now);
		else if (added) this.entries = prune(this.entries, now);
	}
	// Old entries dropped from the file, as the extension starts
	tidy(now = Date.now()) {
		if (this.file) this.entries = write(this.file, this.entries, now);
	}
}

module.exports = { CheckStore, prune, read, write, MAX, MAX_AGE_MS, FILE };
