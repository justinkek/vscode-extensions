// The PDF page's script: draws each page of the file it is sent with PDF.js,
// one after another, each with its text laid over it so the text can be
// selected, copied and found. A page's picture is drawn only once it scrolls
// near the view; every page's text is laid at once, so Cmd+F finds text on
// pages not yet drawn.
// VS Code's handle, guardedSend and at() come from the page's first script
const vscode = window.__vscode;
const pdfjs = await import(document.body.dataset.pdfjs);

// PDF.js's worker comes from the extension's files, which are another address
// than the page's, and a worker can only be started from the page's own. So
// its text is fetched and started from a blob of the page's own.
async function startWorker() {
	const text = await (await fetch(document.body.dataset.worker)).text();
	const url = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
	pdfjs.GlobalWorkerOptions.workerPort = new Worker(url, { type: "module" });
	document.body.dataset.workerStarted = "yes";
}

const MIN = 0.25;
const MAX = 5;
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

const pagesBox = document.getElementById("pages");
const sheets = document.getElementById("sheets");
const stage = document.getElementById("stage");
const column = document.getElementById("column");
const lines = document.getElementById("lines");
const addButton = document.getElementById("addComment");
const where = document.getElementById("where");
const zoomLabel = document.getElementById("zoom");

let doc;
// The loading task that gave `doc`: it, not the document, has PDF.js free it
let docTask;
// Each page: { number, page, width, height (at scale 1), box, canvas, text,
// drawnAt (the scale its picture was drawn at), task }
let pages = [];
// "fit" keeps the pages as wide as the view; a number is a fixed scale
let zoom = (vscode.getState() || {}).zoom || "fit";
let loads = 0;
let textReady = false;
// The PDF's threads, as the extension last sent them: { id, page, quote, box,
// resolved, comments }
let threads = [];
// Threads opened: a resolved one shows only its line until opened
const opened = new Set();
// Open threads folded to their line
const folded = new Set();
// The thread picked out by a click on its number, the others dimmed
let picked;
// The comment being written: { page, quote, box }, until it's sent or closed
let draft;
// Where the Comment button would put a new comment, while it shows
let offer;

function scale() {
	if (zoom !== "fit") return zoom;
	const widest = Math.max(...pages.map((p) => p.width), 1);
	return Math.min(MAX, Math.max(MIN, (pagesBox.clientWidth - column.offsetWidth - 32) / widest));
}

function showMessage(text) {
	sheets.replaceChildren(Object.assign(document.createElement("div"), { id: "message", textContent: text }));
	where.textContent = "";
}

// Each page's box sized for the scale, its text laid again, and its picture
// marked to be drawn again when in view
function layout() {
	const s = scale();
	zoomLabel.textContent = `${Math.round(s * 100)}%`;
	for (const p of pages) {
		p.box.style.setProperty("--scale-factor", s);
		p.box.style.width = `${Math.floor(p.width * s)}px`;
		p.box.style.height = `${Math.floor(p.height * s)}px`;
		if (p.text) p.text.update({ viewport: p.page.getViewport({ scale: s }) });
	}
	for (const p of pages) if (p.visible) draw(p);
	placeComments();
}

// A page's picture drawn at the current scale, sharp on this screen
async function draw(p) {
	const s = scale();
	if (p.drawnAt === s) return;
	p.drawnAt = s;
	if (p.task) p.task.cancel();
	const viewport = p.page.getViewport({ scale: s * devicePixelRatio });
	const canvas = document.createElement("canvas");
	canvas.width = Math.floor(viewport.width);
	canvas.height = Math.floor(viewport.height);
	canvas.setAttribute("role", "presentation");
	p.task = p.page.render({ canvas, viewport });
	try {
		await p.task.promise;
		if (p.canvas) p.canvas.replaceWith(canvas);
		else p.box.prepend(canvas);
		p.canvas = canvas;
	} catch (err) {
		if (err && err.name !== "RenderingCancelledException") console.error(err);
	}
}

const seen = new IntersectionObserver(
	(entries) => {
		for (const e of entries) {
			const p = pages.find((q) => q.box === e.target);
			if (!p) continue;
			p.visible = e.isIntersecting;
			if (p.visible) draw(p);
		}
	},
	{ root: pagesBox, rootMargin: "600px 0px" },
);

// The page most in view, as "Page 3 of 12"
function showWhere() {
	if (!pages.length) return;
	const top = pagesBox.scrollTop + pagesBox.clientHeight / 3;
	let at = pages[0];
	for (const p of pages) if (p.box.offsetTop <= top) at = p;
	where.textContent = `Page ${at.number} of ${pages.length}`;
}

async function open(data) {
	const load = ++loads;
	const keep = pagesBox.scrollHeight ? pagesBox.scrollTop / pagesBox.scrollHeight : 0;
	let next;
	const task = pdfjs.getDocument({ data, isEvalSupported: false });
	try {
		next = await task.promise;
	} catch (err) {
		vscode.postMessage({ type: "problem", message: String(err && err.message) });
		if (load === loads) showMessage(err.name === "PasswordException" ? "This PDF needs a password, which this viewer can't take." : `Couldn't open the PDF: ${err.message}`);
		return;
	}
	if (load !== loads) return task.destroy();
	if (docTask) docTask.destroy();
	doc = next;
	docTask = task;
	for (const p of pages) seen.unobserve(p.box);
	const made = [];
	for (let n = 1; n <= doc.numPages; n++) {
		const page = await doc.getPage(n);
		if (load !== loads) return;
		const { width, height } = page.getViewport({ scale: 1 });
		const box = document.createElement("div");
		box.className = "page";
		box.dataset.page = n;
		made.push({ number: n, page, width, height, box });
	}
	// The new pages have no text laid yet, so nothing reads it until they do
	textReady = false;
	pages = made;
	sheets.replaceChildren(...pages.map((p) => p.box));
	layout();
	pagesBox.scrollTop = keep * pagesBox.scrollHeight;
	for (const p of pages) seen.observe(p.box);
	showWhere();
	for (const p of pages) {
		const div = document.createElement("div");
		div.className = "textLayer";
		p.box.append(div);
		p.text = new pdfjs.TextLayer({ textContentSource: p.page.streamTextContent(), container: div, viewport: p.page.getViewport({ scale: scale() }) });
		await p.text.render();
		if (load !== loads) return;
	}
	textReady = true;
	placeComments();
}

// The page and its threads as drawn, told to the extension once every page's
// text is laid, and again each time the threads change
function tellDrawn() {
	if (!textReady) return;
	const placed = ordered().map((t, i) => ({ id: t.id, number: i + 1, page: t.page, text: textUnder(t) }));
	vscode.postMessage({ type: "drawn", pages: pages.length, text: pages.map((p) => p.box.querySelector(".textLayer").textContent), threads: placed });
}

function setZoom(to) {
	zoom = to;
	vscode.setState({ ...(vscode.getState() || {}), zoom });
	const keep = pagesBox.scrollHeight ? pagesBox.scrollTop / pagesBox.scrollHeight : 0;
	layout();
	pagesBox.scrollTop = keep * pagesBox.scrollHeight;
}

function step(direction) {
	const s = scale();
	const next = direction > 0 ? STEPS.find((z) => z > s + 0.001) : [...STEPS].reverse().find((z) => z < s - 0.001);
	setZoom(next || (direction > 0 ? MAX : MIN));
}

document.getElementById("in").addEventListener("click", () => step(1));
document.getElementById("out").addEventListener("click", () => step(-1));
document.getElementById("fit").addEventListener("click", () => setZoom("fit"));
pagesBox.addEventListener("scroll", showWhere, { passive: true });
new ResizeObserver(() => zoom === "fit" && pages.length && layout()).observe(pagesBox);
// The text being selected stretches its layer's end over the page, so a drag
// past the last word doesn't select the whole page's text
document.addEventListener("pointerdown", (e) => {
	const layer = e.target.closest && e.target.closest(".textLayer");
	if (layer) layer.classList.add("selecting");
});
document.addEventListener("pointerup", () => document.querySelectorAll(".textLayer.selecting").forEach((l) => l.classList.remove("selecting")));

// ---- Comments ----

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const when = (time) => window.at(time);
// A thread's button, held off while a send about it waits for its answer
const threadButton = (id, which, label) => () => holdButton(column.querySelector(`.thread[data-id="${CSS.escape(id)}"] ${which}`), label);

// The threads in reading order: by page, then down the page, then across
function ordered() {
	return [...threads].sort((a, b) => a.page - b.page || a.box.y - b.box.y || a.box.x - b.box.x);
}

// A thread's box on its page, in the stage's pixels, or undefined when its
// page isn't in this PDF
function boxOf(t) {
	const p = pages[t.page - 1];
	if (!p) return undefined;
	const width = p.box.offsetWidth;
	const height = p.box.offsetHeight;
	return { left: p.box.offsetLeft + t.box.x * width, top: p.box.offsetTop + t.box.y * height, width: t.box.width * width, height: t.box.height * height };
}

// The text laid over a thread's box: each piece of text whose middle is in it
function textUnder(t) {
	const p = pages[t.page - 1];
	if (!p || !t.box.width) return "";
	const page = p.box.getBoundingClientRect();
	const x1 = page.left + t.box.x * page.width;
	const y1 = page.top + t.box.y * page.height;
	const x2 = x1 + t.box.width * page.width;
	const y2 = y1 + t.box.height * page.height;
	return [...p.box.querySelectorAll(".textLayer span")]
		.filter((s) => {
			const r = s.getBoundingClientRect();
			const x = r.left + r.width / 2;
			const y = r.top + r.height / 2;
			return r.width && x >= x1 && x <= x2 && y >= y1 && y <= y2;
		})
		.map((s) => s.textContent)
		.join(" ");
}

function threadHtml(t, number) {
	const comments = t.comments
		.map((c) => `<div class="comment"><span class="who">${escapeHtml(c.author)}</span><span class="when">${escapeHtml(when(c.at))}</span><div class="body">${escapeHtml(c.body)}</div></div>`)
		.join("");
	const quote = t.quote ? `“${escapeHtml(t.quote)}”` : `A point on page ${t.page}`;
	return `<div class="top"><button class="number" title="Line up the page and this thread">${number}</button><span class="quote">${quote}</span></div>
${comments}
<textarea class="reply" placeholder="Reply"></textarea>
<div class="actions"><button class="act delete" title="Delete this thread">Delete</button><button class="act resolve">${t.resolved ? "Unresolve" : "Resolve"}</button><button class="act primary send-reply">Reply</button></div>`;
}

// The numbers on the pages, the threads in the column at the height of what
// they are on, and a line from each number to its thread. A thread that would
// overlap the one above it sits just below it instead.
function placeComments() {
	stage.querySelectorAll(":scope > .anchor, :scope > .number").forEach((e) => e.remove());
	column.querySelectorAll(".thread, #draft").forEach((e) => e.remove());
	lines.replaceChildren();
	if (!pages.length) return;
	const head = column.querySelector(".head");
	let below = head.offsetHeight;
	const columnLeft = column.offsetLeft;
	const place = (top, element) => {
		const at = Math.max(top, below + 8);
		element.style.top = `${at}px`;
		below = at + element.offsetHeight;
		return at;
	};
	const path = (x, y, to, id) => {
		const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
		line.setAttribute("d", `M ${x} ${y} C ${(x + to.x) / 2} ${y}, ${(x + to.x) / 2} ${to.y}, ${to.x} ${to.y}`);
		if (id) line.dataset.id = id;
		lines.append(line);
	};
	const items = ordered().map((t, i) => ({ t, number: i + 1, at: boxOf(t) }));
	if (draft) items.push({ draft: true, at: boxOf(draft) });
	items.sort((a, b) => (a.at ? a.at.top : 1e9) - (b.at ? b.at.top : 1e9));
	for (const item of items) {
		if (item.draft) {
			const box = document.createElement("div");
			box.id = "draft";
			box.innerHTML = `<div class="quote">${draft.quote ? `“${escapeHtml(draft.quote)}”` : `A point on page ${draft.page}`}</div><textarea placeholder="Leave a comment"></textarea><div class="actions"><button class="cancel">Cancel</button><button class="primary add">Comment</button></div>`;
			box.querySelector("textarea").value = draft.text || "";
			column.append(box);
			place(item.at ? item.at.top - 10 : below, box);
			continue;
		}
		const { t, number, at } = item;
		if (at) {
			const anchor = document.createElement("div");
			anchor.className = `anchor${t.box.width ? "" : " point"}`;
			anchor.dataset.id = t.id;
			Object.assign(anchor.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` });
			const badge = document.createElement("button");
			badge.className = "number";
			badge.dataset.id = t.id;
			badge.textContent = number;
			badge.title = "Line up the page and this thread";
			Object.assign(badge.style, { left: `${at.left}px`, top: `${at.top}px` });
			stage.append(anchor, badge);
		}
		const box = document.createElement("div");
		box.className = `thread${t.resolved ? " resolved" : ""}${opened.has(t.id) ? " open" : ""}${!t.resolved && folded.has(t.id) ? " folded" : ""}`;
		box.dataset.id = t.id;
		box.tabIndex = -1;
		box.innerHTML = threadHtml(t, number);
		column.append(box);
		const top = place(at ? at.top - 10 : below, box);
		if (at) path(at.left, at.top, { x: columnLeft + 12, y: top + 18 }, t.id);
	}
	column.style.minHeight = `${below + 24}px`;
	holdSends();
	showPicked();
	tellDrawn();
}

// The thread picked out and everything of it; the rest dimmed
function showPicked() {
	document.body.classList.toggle("picked", !!picked && threads.some((t) => t.id === picked));
	document.querySelectorAll("[data-id]").forEach((e) => e.classList.toggle("chosen", e.dataset.id === picked));
}

// A thread's number clicked: the thread opened and picked out, and the page
// scrolled so its box sits in the middle of the view, the thread beside it
function lineUp(id) {
	const t = threads.find((x) => x.id === id);
	if (!t) return;
	picked = id;
	opened.add(id);
	folded.delete(id);
	placeComments();
	const at = boxOf(t);
	if (at) pagesBox.scrollTop = Math.max(0, at.top + at.height / 2 - pagesBox.clientHeight / 2);
	showWhere();
	const box = column.querySelector(`.thread[data-id="${id}"]`);
	if (box) box.focus({ preventScroll: true });
}

function unpick() {
	if (!picked) return;
	picked = undefined;
	showPicked();
}

// What a press on a page would comment on: the text selected on one page, as
// the text and the box around it, or else the point pressed
function selectionOffer() {
	const selection = getSelection();
	if (!selection.rangeCount || selection.isCollapsed) return undefined;
	const range = selection.getRangeAt(0);
	const node = range.commonAncestorContainer;
	const pageBox = (node.nodeType === 1 ? node : node.parentElement).closest(".page");
	if (!pageBox) return undefined;
	const page = pageBox.getBoundingClientRect();
	const rects = [...range.getClientRects()].filter((r) => r.width && r.height);
	if (!rects.length) return undefined;
	const left = Math.max(page.left, Math.min(...rects.map((r) => r.left)));
	const top = Math.max(page.top, Math.min(...rects.map((r) => r.top)));
	const right = Math.min(page.right, Math.max(...rects.map((r) => r.right)));
	const bottom = Math.min(page.bottom, Math.max(...rects.map((r) => r.bottom)));
	const quote = selection.toString().replace(/\s+/g, " ").trim();
	if (!quote) return undefined;
	return {
		page: Number(pageBox.dataset.page),
		quote,
		box: { x: (left - page.left) / page.width, y: (top - page.top) / page.height, width: (right - left) / page.width, height: (bottom - top) / page.height },
		buttonAt: { x: right, y: bottom },
	};
}

function showOffer(o) {
	offer = o;
	if (!o) return (addButton.hidden = true);
	const stageBox = stage.getBoundingClientRect();
	addButton.hidden = false;
	addButton.style.left = `${o.buttonAt.x - stageBox.left + 4}px`;
	addButton.style.top = `${o.buttonAt.y - stageBox.top + 4}px`;
}

let pressed;
sheets.addEventListener("pointerdown", (e) => (pressed = { x: e.clientX, y: e.clientY }));
sheets.addEventListener("pointerup", (e) => {
	const from = pressed;
	pressed = undefined;
	// After the selection settles from this press
	setTimeout(() => {
		const selected = selectionOffer();
		if (selected) return showOffer(selected);
		const pageBox = e.target.closest && e.target.closest(".page");
		const still = from && Math.abs(from.x - e.clientX) < 4 && Math.abs(from.y - e.clientY) < 4;
		if (!pageBox || !still) return showOffer(undefined);
		const page = pageBox.getBoundingClientRect();
		showOffer({
			page: Number(pageBox.dataset.page),
			quote: "",
			box: { x: (e.clientX - page.left) / page.width, y: (e.clientY - page.top) / page.height, width: 0, height: 0 },
			buttonAt: { x: e.clientX, y: e.clientY },
		});
	});
});
// The button takes no press from the selection it would comment on
addButton.addEventListener("pointerdown", (e) => e.preventDefault());
addButton.addEventListener("mousedown", (e) => e.preventDefault());
addButton.addEventListener("click", () => {
	if (!offer) return;
	draft = { page: offer.page, quote: offer.quote, box: offer.box, text: "" };
	showOffer(undefined);
	getSelection().removeAllRanges();
	placeComments();
	const area = column.querySelector("#draft textarea");
	area.focus();
	const at = boxOf(draft);
	if (at && (at.top < pagesBox.scrollTop || at.top > pagesBox.scrollTop + pagesBox.clientHeight)) pagesBox.scrollTop = at.top - pagesBox.clientHeight / 2;
});

function sendDraft() {
	const area = column.querySelector("#draft textarea");
	const body = area ? area.value.trim() : "";
	if (!draft || !body) return;
	guardedSend({ type: "add", page: draft.page, quote: draft.quote, box: draft.box, body }, () => holdButton(document.getElementById("addComment")));
	draft = undefined;
	placeComments();
}

function sendReply(box) {
	const area = box.querySelector("textarea.reply");
	const body = area.value.trim();
	if (!body) return;
	guardedSend({ type: "reply", id: box.dataset.id, body }, threadButton(box.dataset.id, ".send-reply", "Sending…"));
	area.value = "";
}

document.addEventListener("click", (e) => {
	const target = e.target;
	const number = target.closest(".number");
	if (number) return lineUp(number.dataset.id || number.closest(".thread").dataset.id);
	const box = target.closest(".thread");
	if (target.closest("#draft .cancel")) return (draft = undefined), placeComments();
	if (target.closest("#draft .add")) return sendDraft();
	if (!box) return;
	const t = threads.find((x) => x.id === box.dataset.id);
	if (!t) return;
	if (target.closest(".resolve")) return guardedSend({ type: "resolve", id: t.id, resolved: !t.resolved }, threadButton(t.id, ".resolve")), opened.delete(t.id);
	if (target.closest(".delete")) return guardedSend({ type: "delete", id: t.id }, threadButton(t.id, ".delete"));
	if (target.closest(".send-reply")) return sendReply(box);
	// Its line opens a resolved thread and folds an open one
	if (target.closest(".top")) {
		const set = t.resolved ? opened : folded;
		set.has(t.id) ? set.delete(t.id) : set.add(t.id);
		placeComments();
	}
});

document.addEventListener("input", (e) => {
	if (draft && e.target.closest("#draft")) draft.text = e.target.value;
});

document.addEventListener("keydown", (e) => {
	if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
		if (e.target.closest("#draft")) return e.preventDefault(), sendDraft();
		const box = e.target.closest(".thread");
		if (box && e.target.matches("textarea.reply")) return e.preventDefault(), sendReply(box);
	}
	if (e.key === "Escape") {
		if (draft && e.target.closest("#draft")) return (draft = undefined), placeComments();
		unpick();
		showOffer(undefined);
	}
});

// A press anywhere but a number, a thread or a comment being written puts
// the dimmed threads back
document.addEventListener("pointerdown", (e) => {
	if (!e.target.closest(".number, .thread, #draft, #addComment")) unpick();
	if (!e.target.closest("#addComment, .page")) showOffer(undefined);
});

window.addEventListener("message", (e) => {
	const message = e.data;
	if (message.type === "threads") {
		threads = message.threads;
		if (message.send) sendAnswered(message.send);
		placeComments();
	} else if (message.type === "load") open(message.data);
	else if (message.type === "error") showMessage(message.message);
	else if (message.type === "zoom") message.zoom === "fit" ? setZoom("fit") : step(message.zoom === "in" ? 1 : -1);
});

try {
	await startWorker();
} catch (err) {
	console.error("PDF.js's worker didn't start, so pages are read on the page itself", err);
}
vscode.postMessage({ type: "ready" });
