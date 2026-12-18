// An HTML file drawn whole, as a browser draws it, in a frame beside its
// review comments: each element marked with the line of the file it starts
// on, the page's rows (one per line an element starts on, for the comments'
// places), the script the frame runs to say where those elements are, and a
// local server that serves the file's folder to the frame
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Elements whose text is not HTML: what's inside isn't read for tags
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "noscript", "plaintext"]);
// Elements that draw nothing a comment could sit beside
const UNMARKED = new Set(["html", "head", "meta", "link", "base", "script", "style", "title", "template", "br", "wbr"]);
const HELPER_PATH = "__review-frame.js";

// The file with data-source-line="N" on each start tag, N the line it starts
// on, and the frame's script loaded before </body>. lines lists the lines an
// element starts on, in order
function annotate(text, { helper = true } = {}) {
	const out = [];
	const lines = new Set();
	let line = 1;
	let at = 0;
	const count = (from, to) => {
		for (let i = from; i < to; i++) if (text.charCodeAt(i) === 10) line++;
	};
	const skipTo = (needle, from, insensitive = false) => {
		const hay = insensitive ? text.toLowerCase() : text;
		const found = hay.indexOf(needle, from);
		return found < 0 ? text.length : found + needle.length;
	};
	let i = 0;
	while (i < text.length) {
		const lt = text.indexOf("<", i);
		if (lt < 0) break;
		count(i, lt);
		i = lt;
		let end;
		if (text.startsWith("<!--", i)) end = skipTo("-->", i + 4);
		else if (text[i + 1] === "!" || text[i + 1] === "?" || text[i + 1] === "/") end = skipTo(">", i + 1);
		else if (/[a-zA-Z]/.test(text[i + 1] || "")) {
			const name = /^<([a-zA-Z][^\s/>]*)/.exec(text.slice(i, i + 64))[1];
			const nameEnd = i + 1 + name.length;
			// The tag's end: its > outside quoted attribute values
			let j = nameEnd;
			let quote = "";
			for (; j < text.length; j++) {
				const c = text[j];
				if (quote) c === quote && (quote = "");
				else if (c === '"' || c === "'") quote = c;
				else if (c === ">") break;
			}
			const tag = name.toLowerCase();
			const startLine = line;
			if (!UNMARKED.has(tag) && !/\sdata-source-line\s*=/i.test(text.slice(nameEnd, j))) {
				out.push(text.slice(at, nameEnd), ` data-source-line="${startLine}"`);
				at = nameEnd;
				lines.add(startLine);
			}
			end = Math.min(j + 1, text.length);
			// The text inside a script or style is skipped to its end tag
			if (RAW_TEXT.has(tag) && text[j - 1] !== "/") {
				const close = text.toLowerCase().indexOf("</" + tag, end);
				end = close < 0 ? text.length : close;
			}
		} else end = i + 1;
		count(i, end);
		i = end;
	}
	out.push(text.slice(at));
	let html = out.join("");
	if (helper) {
		const script = `<script src="${HELPER_PATH}" data-review-frame></script>`;
		const bodyEnd = html.toLowerCase().lastIndexOf("</body>");
		html = bodyEnd < 0 ? html + script : html.slice(0, bodyEnd) + script + html.slice(bodyEnd);
	}
	return { html, lines: [...lines].sort((a, b) => a - b) };
}

// The page's rows: one for each line an element starts on, from that line
// to the line before the next, so a comment on any line sits by the element
// it falls in. A file with no element is one row
function htmlRows(text) {
	const total = Math.max(1, text.split(/\r?\n/).length);
	const starts = annotate(text, { helper: false }).lines;
	if (!starts.length || starts[0] > 1) starts.unshift(1);
	return starts.map((start, i) => {
		const range = { start, end: i + 1 < starts.length ? starts[i + 1] - 1 : total };
		return { kind: "same", before: range, after: range, inline: "", left: "", right: "" };
	});
}

// The script the frame runs: where each marked line's first drawn element
// is, sent to the page whenever it may have moved, the element under the
// pointer with its line and where it's drawn, the page's asks to scroll, and
// each shortcut pressed in it, which VS Code never sees from the frame
const FRAME_HELPER = `(() => {
	if (window.parent === window) return;
	const post = (m) => parent.postMessage(Object.assign({ reviewFrame: true }, m), "*");
	let queued = false;
	let hoveredEl = null;
	const box = (el) => {
		if (!el || !el.isConnected) return null;
		const r = el.getBoundingClientRect();
		return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
	};
	const layout = () => {
		queued = false;
		const lines = {};
		for (const el of document.querySelectorAll("[data-source-line]")) {
			const n = el.getAttribute("data-source-line");
			if (lines[n]) continue;
			const r = el.getBoundingClientRect();
			if (!r.width && !r.height) continue;
			lines[n] = [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
		}
		const s = scroller();
		const room = Math.max(0, Math.round(s.scrollHeight - s.clientHeight - s.scrollTop));
		post({ type: "layout", path: location.pathname, lines, hover: box(hoveredEl), width: innerWidth, height: innerHeight, room, y: Math.round(s.scrollTop) });
	};
	// What scrolls the page: the window, or an element of a page that scrolls
	// in its body or a box filling the window, the last one the reader scrolled
	let scrolled = null;
	const scrolls = (el) => el && el.nodeType === 1 && el.scrollHeight > el.clientHeight + 1 && el.clientHeight >= innerHeight / 2 && /auto|scroll/.test(getComputedStyle(el).overflowY);
	const scroller = () => {
		const top = document.scrollingElement || document.documentElement;
		if (scrolled && scrolled.isConnected && scrolled.scrollHeight > scrolled.clientHeight + 1) return scrolled;
		if (top.scrollHeight > top.clientHeight + 1) return top;
		return scrolls(document.body) ? document.body : top;
	};
	addEventListener("scroll", (e) => (scrolled = e.target === document ? null : scrolls(e.target) ? e.target : scrolled), true);
	const soon = () => {
		if (queued) return;
		queued = true;
		requestAnimationFrame(layout);
	};
	addEventListener("scroll", soon, true);
	addEventListener("resize", soon);
	addEventListener("load", soon);
	document.addEventListener("transitionend", soon, true);
	document.addEventListener("animationend", soon, true);
	new MutationObserver(soon).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
	if (window.ResizeObserver) new ResizeObserver(soon).observe(document.documentElement);
	// The element under the pointer, its line and where it's drawn, sent each
	// time the pointer reaches another one
	const hover = (el, again) => {
		if (el === hoveredEl && !again) return;
		hoveredEl = el;
		post({ type: "hover", line: el ? Number(el.getAttribute("data-source-line")) : 0, rect: box(el) });
	};
	// The element at a point, so a scroll that moves another element under a
	// still pointer moves the hover to it
	let pointerAt = null;
	const under = (x, y) => {
		const el = document.elementFromPoint(x, y);
		return (el && el.closest && el.closest("[data-source-line]")) || null;
	};
	document.addEventListener(
		"mousemove",
		(e) => {
			pointerAt = [e.clientX, e.clientY];
			hover((e.target && e.target.closest && e.target.closest("[data-source-line]")) || null);
		},
		true,
	);
	document.documentElement.addEventListener("mouseleave", () => {
		pointerAt = null;
		hover(null);
	});
	// A press anywhere on the page, so the review page can stop picking out a
	// thread
	document.addEventListener("pointerdown", () => post({ type: "press" }), true);
	addEventListener("contextmenu", (e) => {
		if (e.defaultPrevented) return;
		e.preventDefault();
		const el = e.target && e.target.closest && e.target.closest("[data-source-line]");
		post({ type: "contextmenu", line: el ? Number(el.getAttribute("data-source-line")) : 0, x: e.clientX, y: e.clientY });
	});
	addEventListener("scroll", () => pointerAt && requestAnimationFrame(() => pointerAt && hover(under(pointerAt[0], pointerAt[1]))), true);
	addEventListener("keydown", (e) => {
		const plain = e.key.length === 1 && "acvxyz".includes(e.key.toLowerCase()) && !e.altKey;
		if (e.defaultPrevented || !(e.metaKey || e.ctrlKey || /^F[0-9]+$/.test(e.key)) || ((e.metaKey || e.ctrlKey) && plain)) return;
		post({ type: "key", key: e.key, code: e.code, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, repeat: e.repeat });
	});
	addEventListener("message", (e) => {
		if (e.source !== parent || !e.data || !e.data.reviewPage) return;
		const d = e.data;
		if (d.type === "scrollBy") scroller().scrollBy(Number(d.x) || 0, Number(d.y) || 0);
		if (d.type === "pick") hover(under(Number(d.x) || 0, Number(d.y) || 0), true);
		if (d.type === "reveal") {
			let best;
			for (const el of document.querySelectorAll("[data-source-line]")) {
				const n = Number(el.getAttribute("data-source-line"));
				if (n > d.line) continue;
				const r = el.getBoundingClientRect();
				if ((r.width || r.height) && (!best || n > best.n)) best = { n, el };
			}
			if (best) best.el.scrollIntoView({ block: "center", behavior: "instant" });
		}
	});
	soon();
})();
`;

const TYPES = {
	".html": "text/html; charset=utf-8",
	".htm": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".otf": "font/otf",
	".txt": "text/plain; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".pdf": "application/pdf",
};

// One server on 127.0.0.1 for every page showing an HTML file, on a port the
// system picks, closed when the last page lets it go. Each page gets its own
// secret first part of the address, and is served its folder under it, with
// its file as the page holds it
class FrameServer {
	constructor() {
		this.entries = new Map();
		this.server = undefined;
		this.listening = undefined;
	}

	// A page's file served: root is the folder the frame may load from, file
	// the file's own path in it, text() the file as the page shows it.
	// Returns { url, origin, dispose }
	async serve({ root, file, text }) {
		const token = crypto.randomBytes(16).toString("hex");
		this.entries.set(token, { root: path.resolve(root), file: path.resolve(file), text });
		const port = await this.start();
		const relative = path.relative(path.resolve(root), path.resolve(file)).split(path.sep).map(encodeURIComponent).join("/");
		const origin = `http://127.0.0.1:${port}`;
		return {
			origin,
			url: `${origin}/${token}/${relative}`,
			dispose: () => {
				this.entries.delete(token);
				if (!this.entries.size) this.stop();
			},
		};
	}

	start() {
		if (this.listening) return this.listening;
		this.server = http.createServer((req, res) => this.answer(req, res));
		this.listening = new Promise((resolve, reject) => {
			this.server.once("error", reject);
			this.server.listen(0, "127.0.0.1", () => resolve(this.server.address().port));
		});
		return this.listening;
	}

	stop() {
		if (this.server) this.server.close();
		this.server = undefined;
		this.listening = undefined;
	}

	answer(req, res) {
		const fail = (code) => {
			res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8" });
			res.end(code === 404 ? "Not found" : "Refused");
		};
		const port = this.server && this.server.address() && this.server.address().port;
		// Only an address on this computer, never a name that only points here
		if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return fail(403);
		if (req.method !== "GET" && req.method !== "HEAD") return fail(403);
		let parts;
		try {
			parts = new URL(req.url, "http://127.0.0.1").pathname.split("/").slice(1).map(decodeURIComponent);
		} catch {
			return fail(404);
		}
		const entry = this.entries.get(parts[0]);
		if (!entry) return fail(404);
		const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
		if (parts[parts.length - 1] === HELPER_PATH) {
			res.writeHead(200, { ...headers, "Content-Type": TYPES[".js"] });
			return res.end(req.method === "HEAD" ? undefined : FRAME_HELPER);
		}
		const target = path.resolve(entry.root, ...parts.slice(1));
		if (target !== entry.root && !target.startsWith(entry.root + path.sep)) return fail(403);
		const type = TYPES[path.extname(target).toLowerCase()] || "application/octet-stream";
		const isHtml = /\.html?$/i.test(target);
		const send = (body) => {
			res.writeHead(200, { ...headers, "Content-Type": type });
			res.end(req.method === "HEAD" ? undefined : body);
		};
		if (target === entry.file) return send(annotate(entry.text()).html);
		fs.readFile(target, (err, data) => {
			if (err) return fail(404);
			send(isHtml ? annotate(data.toString("utf8")).html : data);
		});
	}
}

module.exports = { annotate, htmlRows, FRAME_HELPER, FrameServer, HELPER_PATH };
