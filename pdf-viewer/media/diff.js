// The PDF change page's script: each version it is sent drawn by PDF.js in a
// column of its own, page n of one beside page n of the other, so the two
// scroll together. A page's picture is drawn once it scrolls near the view;
// every page's text is laid at once, so it can be selected and found.
const vscode = window.__vscode;
const pdfjs = await import(document.body.dataset.pdfjs);

// PDF.js's worker started from a blob of the page's own, as a worker can't
// start from the extension's files, which are another address than the page's
async function startWorker() {
	const text = await (await fetch(document.body.dataset.worker)).text();
	const url = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
	pdfjs.GlobalWorkerOptions.workerPort = new Worker(url, { type: "module" });
}

const MIN = 0.25;
const MAX = 5;
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

const pagesBox = document.getElementById("pages");
const grid = document.getElementById("grid");
const where = document.getElementById("where");
const zoomLabel = document.getElementById("zoom");
const openButton = document.getElementById("open");

// Each version shown: { side, label, doc, pages: [{ number, page, width, height, box, text, drawnAt, task }] }
let columns = [];
let zoom = (vscode.getState() || {}).zoom || "fit";
let loads = 0;

const allPages = () => columns.flatMap((c) => c.pages);

function scale() {
	if (zoom !== "fit") return zoom;
	const widest = Math.max(...allPages().map((p) => p.width), 1);
	const room = (pagesBox.clientWidth - 32 - 16 * (columns.length - 1)) / Math.max(columns.length, 1);
	return Math.min(MAX, Math.max(MIN, room / widest));
}

function layout() {
	const s = scale();
	zoomLabel.textContent = `${Math.round(s * 100)}%`;
	for (const c of columns) {
		for (const p of c.pages) {
			p.box.style.setProperty("--scale-factor", s);
			p.box.style.width = `${Math.floor(p.width * s)}px`;
			p.box.style.height = `${Math.floor(p.height * s)}px`;
			if (p.text) p.text.update({ viewport: p.page.getViewport({ scale: s }) });
		}
	}
	// A page one version hasn't is a dashed box the size of the other's
	for (const gap of grid.querySelectorAll(".none")) {
		const other = allPages().find((p) => p.number === Number(gap.dataset.page));
		if (!other) continue;
		gap.style.width = `${Math.floor(other.width * s)}px`;
		gap.style.height = `${Math.floor(other.height * s)}px`;
	}
	for (const p of allPages()) if (p.visible) draw(p);
}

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
			const p = allPages().find((q) => q.box === e.target);
			if (!p) continue;
			p.visible = e.isIntersecting;
			if (p.visible) draw(p);
		}
	},
	{ root: pagesBox, rootMargin: "600px 0px" },
);

function showWhere() {
	const longest = Math.max(0, ...columns.map((c) => c.pages.length));
	if (!longest) return;
	const top = pagesBox.scrollTop + pagesBox.clientHeight / 3;
	let at = 1;
	for (const p of allPages()) if (p.box.offsetTop <= top) at = Math.max(at, p.number);
	where.textContent = `Page ${at} of ${longest}`;
}

// The versions sent, each { side: "old" | "new", label, data } or, when it
// can't be shown, { side, label, note }
async function open(sides) {
	const load = ++loads;
	const made = [];
	for (const s of sides) {
		const column = { side: s.side, label: s.label, pages: [], note: s.note };
		if (s.data) {
			try {
				column.task = pdfjs.getDocument({ data: s.data, isEvalSupported: false });
				column.doc = await column.task.promise;
			} catch (err) {
				column.note = err.name === "PasswordException" ? "This PDF needs a password, which this viewer can't take." : `Couldn't open the PDF: ${err.message}`;
			}
			if (column.doc) {
				for (let n = 1; n <= column.doc.numPages; n++) {
					const page = await column.doc.getPage(n);
					const { width, height } = page.getViewport({ scale: 1 });
					const box = document.createElement("div");
					box.className = `page ${s.side}`;
					box.dataset.page = n;
					box.dataset.side = s.side;
					column.pages.push({ number: n, page, width, height, box });
				}
			}
		}
		made.push(column);
	}
	// A loading task, not the document it gives, is what has PDF.js free it
	if (load !== loads) return made.forEach((c) => c.task && c.task.destroy());
	for (const c of columns) if (c.task) c.task.destroy();
	for (const p of allPages()) seen.unobserve(p.box);
	columns = made;
	grid.style.setProperty("--sides", columns.length);
	const cells = [];
	for (const c of columns) {
		const head = document.createElement("div");
		head.className = `head ${c.side}`;
		head.textContent = c.label;
		if (c.pages.length) head.append(Object.assign(document.createElement("span"), { className: "count", textContent: `${c.pages.length} page${c.pages.length === 1 ? "" : "s"}` }));
		cells.push(head);
	}
	for (const c of columns) cells.push(c.note ? Object.assign(document.createElement("div"), { className: "note", textContent: c.note }) : document.createElement("div"));
	const longest = Math.max(0, ...columns.map((c) => c.pages.length));
	for (let n = 1; n <= longest; n++) {
		for (const c of columns) {
			const p = c.pages[n - 1];
			if (p) cells.push(p.box);
			else {
				const gap = document.createElement("div");
				gap.className = "none";
				gap.dataset.page = n;
				gap.textContent = c.doc ? `No page ${n}` : "";
				cells.push(gap);
			}
		}
	}
	grid.replaceChildren(...cells);
	layout();
	for (const p of allPages()) seen.observe(p.box);
	showWhere();
	for (const p of allPages()) {
		const div = document.createElement("div");
		div.className = "textLayer";
		p.box.append(div);
		p.text = new pdfjs.TextLayer({ textContentSource: p.page.streamTextContent(), container: div, viewport: p.page.getViewport({ scale: scale() }) });
		await p.text.render();
		if (load !== loads) return;
	}
	vscode.postMessage({
		type: "drawn",
		sides: columns.map((c) => ({ side: c.side, label: c.label, note: c.note, pages: c.pages.length, text: c.pages.map((p) => p.box.querySelector(".textLayer").textContent) })),
	});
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
openButton.addEventListener("click", () => vscode.postMessage({ type: "open" }));
pagesBox.addEventListener("scroll", showWhere, { passive: true });
new ResizeObserver(() => zoom === "fit" && columns.length && layout()).observe(pagesBox);

addEventListener("message", (e) => {
	const m = e.data;
	if (!m) return;
	if (m.type === "load") {
		openButton.hidden = !m.canOpen;
		open(m.sides || []);
	} else if (m.type === "zoom") m.zoom === "fit" ? setZoom("fit") : step(m.zoom === "in" ? 1 : -1);
});

await startWorker();
vscode.postMessage({ type: "ready" });
