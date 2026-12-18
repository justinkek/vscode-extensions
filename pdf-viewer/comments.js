// The comments on PDFs, kept on this computer in one file, comments.json in
// the extension's storage folder, by each PDF's path. A thread sits on a
// page: on the text selected when it was started, kept as that text (quote)
// and the box it covered, or on a point, as a box of no size. The box is in
// fractions of the page's width and height, so it holds at any zoom.
//
// { "/path/to/file.pdf": [{ id, page, quote, box: { x, y, width, height },
//   resolved, comments: [{ id, author, body, at }] }] }
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

class CommentStore {
	constructor(folder, author) {
		this.file = path.join(folder, "comments.json");
		this.author = author;
	}
	all() {
		try {
			return JSON.parse(fs.readFileSync(this.file, "utf8"));
		} catch {
			return {};
		}
	}
	threads(pdf) {
		return this.all()[pdf] || [];
	}
	// Each change reads the file again and writes it whole, so two windows
	// adding to different PDFs keep each other's comments
	change(pdf, edit) {
		const all = this.all();
		const threads = all[pdf] || [];
		edit(threads);
		if (threads.length) all[pdf] = threads;
		else delete all[pdf];
		fs.mkdirSync(path.dirname(this.file), { recursive: true });
		const temporary = `${this.file}.${process.pid}.tmp`;
		fs.writeFileSync(temporary, JSON.stringify(all, null, "\t"));
		fs.renameSync(temporary, this.file);
		return all[pdf] || [];
	}
	comment(body) {
		return { id: crypto.randomUUID(), author: this.author, body, at: new Date().toISOString() };
	}
	// A message from the PDF's page, the threads as they are after it
	handle(pdf, message) {
		const body = String(message.body || "").trim();
		const on = (threads, id) => threads.find((t) => t.id === id);
		if (message.type === "add" && body) {
			const { page, quote, box } = message;
			return this.change(pdf, (threads) => threads.push({ id: crypto.randomUUID(), page, quote: quote || "", box, resolved: false, comments: [this.comment(body)] }));
		}
		if (message.type === "reply" && body) return this.change(pdf, (threads) => on(threads, message.id) && on(threads, message.id).comments.push(this.comment(body)));
		if (message.type === "resolve") return this.change(pdf, (threads) => on(threads, message.id) && (on(threads, message.id).resolved = !!message.resolved));
		if (message.type === "delete") return this.change(pdf, (threads) => threads.splice(0, threads.length, ...threads.filter((t) => t.id !== message.id)));
		return this.threads(pdf);
	}
}

module.exports = { CommentStore };
