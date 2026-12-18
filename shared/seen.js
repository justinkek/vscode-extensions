// When you last looked at each pull request and each of its review threads,
// kept in one file that the Pull Requests and Markdown Diff extensions both
// read and write, in VS Code's storage beside their own folders, so a look in
// either clears the other's marks and both outlast a reload. A pull request
// is { first, opened, threads: { id: time } }: first is when either extension
// first saw it, so nothing older counts as new.
const fs = require("fs");
const path = require("path");

// The file, from an extension's own storage folder
const seenFile = (globalStorage) => path.join(path.dirname(globalStorage), "justinkek.review-seen", "seen.json");
// A pull request's entry, from "owner/repo" and its number
const seenKey = (repo, number) => `${repo}#${number}`.toLowerCase();
const later = (a, b) => (!a ? b : !b ? a : Date.parse(a) >= Date.parse(b) ? a : b);

class Seen {
	constructor(file) {
		this.file = file;
		// What the file says, kept here: read once, changed here as this
		// extension writes, and read again only when the other extension or
		// another window writes it
		this.data = undefined;
		this.pending = [];
		this.listeners = new Set();
		this.loaded = fs.promises.readFile(file, "utf8").then(
			(text) => this.data === undefined && this.take(text),
			() => this.data === undefined && (this.data = {}),
		);
	}
	// The file's text taken as what it says, with this extension's changes
	// not yet written put back on top; false when it's what was known
	take(text) {
		if (this.data !== undefined && text === this.known) return false;
		this.known = text;
		try {
			this.data = JSON.parse(text) || {};
		} catch {
			this.data = {};
		}
		for (const change of this.pending) change(this.data);
		return true;
	}
	// What the file says. Only a read before the first one has finished
	// waits on the disk, once.
	read() {
		if (this.data === undefined) {
			try {
				this.take(fs.readFileSync(this.file, "utf8"));
			} catch {
				this.data = {};
			}
		}
		return this.data;
	}
	// A change made here at once, then to what's on disk then, written whole
	// through a temporary file so the other extension never reads half of
	// it. Writes go one at a time, and a folder that can't be written leaves
	// the file as it was.
	update(change) {
		change(this.read());
		this.pending.push(change);
		if (!this.writing) this.writing = this.flush().finally(() => (this.writing = undefined));
	}
	async flush() {
		while (this.pending.length) {
			let data;
			try {
				data = JSON.parse(await fs.promises.readFile(this.file, "utf8")) || {};
			} catch {
				data = {};
			}
			const changes = this.pending.splice(0);
			for (const change of changes) change(data);
			const text = JSON.stringify(data);
			this.known = text;
			this.data = data;
			for (const change of this.pending) change(this.data);
			try {
				await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
				const temp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
				await fs.promises.writeFile(temp, text);
				await fs.promises.rename(temp, this.file);
			} catch {}
		}
	}
	// Done when every change made so far is on disk
	written() {
		return this.writing || Promise.resolve();
	}
	// The callback run whenever the file now says something this extension
	// didn't write: one watch on the file's folder, however many callbacks,
	// so its own writes, the temporary file and a burst of events for one
	// write change nothing. Returns what stops it.
	watch(callback) {
		this.listeners.add(callback);
		if (!this.watcher) {
			try {
				fs.mkdirSync(path.dirname(this.file), { recursive: true });
				this.watcher = fs.watch(path.dirname(this.file), () => this.check());
			} catch {}
		}
		return {
			dispose: () => {
				this.listeners.delete(callback);
				if (this.listeners.size || !this.watcher) return;
				this.watcher.close();
				this.watcher = undefined;
			},
		};
	}
	async check() {
		if (this.checking) return void (this.again = true);
		this.checking = true;
		try {
			do {
				this.again = false;
				await this.written();
				let text;
				try {
					text = await fs.promises.readFile(this.file, "utf8");
				} catch {
					continue;
				}
				if (this.take(text)) for (const callback of [...this.listeners]) callback();
			} while (this.again);
		} finally {
			this.checking = false;
		}
	}
	// Pull requests seen for the first time now: nothing on them before now
	// counts as new
	meet(keys, now = new Date().toISOString()) {
		const data = this.read();
		if (!keys.some((key) => !data[key])) return;
		this.update((d) => {
			for (const key of keys) d[key] = d[key] || { first: now, threads: {} };
		});
	}
	// You opened a pull request, or its Review Comments
	opened(key, now = new Date().toISOString()) {
		this.update((d) => {
			const entry = (d[key] = d[key] || { first: now, threads: {} });
			entry.opened = later(entry.opened, now);
		});
	}
	// You opened or expanded one of its threads
	viewed(key, thread, now = new Date().toISOString()) {
		this.update((d) => {
			const entry = (d[key] = d[key] || { first: now, threads: {} });
			entry.threads = entry.threads || {};
			entry.threads[thread] = later(entry.threads[thread], now);
		});
	}
}

// The time after which a comment on a pull request is new, or undefined for
// one never seen
const since = (data, key) => data[key] && later(data[key].first, data[key].opened);
// The same for one of its threads
const threadSince = (data, key, thread) => data[key] && later(data[key].first, (data[key].threads || {})[thread]);
// How many of the comments ({ author, at }) someone other than you wrote
// after `after`
const newCount = (comments, after, login) =>
	after ? comments.filter((c) => c.author && c.author !== login && Date.parse(c.at) > Date.parse(after)).length : 0;

module.exports = { Seen, seenFile, seenKey, since, threadSince, newCount };
