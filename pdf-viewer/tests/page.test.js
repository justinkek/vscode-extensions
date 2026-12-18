// The PDF page in a hidden window, served as VS Code serves it: its pages
// drawn one after another, PDF.js's worker started, the text laid over each
// page selectable, the zoom buttons, and the page in view named in the bar.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("../../markdown-diff/tests/page-window");
const { pageHtml } = require("../page");
const { makePdf } = require("./make-pdf");

const check = checker();
const ROOT = path.join(__dirname, "..");
const LINES = ["Alpha page one", "Bravo page two", "Charlie page three"];
const NONCE = "test-nonce";
const wait = (test, tries = 100) => `for (let i = 0; i < ${tries} && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;

// The page's stand-in for VS Code: what it posts is kept in window.posted
const STUB = `<script nonce="${NONCE}">window.posted = []; window.errors = []; addEventListener("error", (e) => errors.push(String(e.message))); addEventListener("unhandledrejection", (e) => errors.push(String(e.reason))); acquireVsCodeApi = () => ({ postMessage(m) { window.posted.push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-viewer-page."));
	// The page loads its script and PDF.js's two files from blobs made of the
	// files' text, as a file the window opens can't load modules from its folder
	const text = (...parts) => JSON.stringify(fs.readFileSync(path.join(ROOT, ...parts), "utf8"));
	fs.writeFileSync(
		path.join(dir, "blobs.js"),
		`const blob = (t) => URL.createObjectURL(new Blob([t], { type: "text/javascript" }));
document.body.dataset.pdfjs = blob(${text("node_modules", "pdfjs-dist", "legacy", "build", "pdf.min.mjs")});
document.body.dataset.worker = blob(${text("node_modules", "pdfjs-dist", "legacy", "build", "pdf.worker.min.mjs")});
import(blob(${text("media", "viewer.js")}));`,
	);
	const html = pageHtml({ cspSource: "file:", nonce: NONCE, viewer: "VIEWER", pdfjs: "", worker: "", title: "test.pdf" })
		.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
		.replace(/<script type="module"[^>]*src="VIEWER"><\/script>/, `<script src="blobs.js"></script>`)
		.replace("<head>", `<head>${STUB}`);
	const start = path.join(dir, "page.html");
	fs.writeFileSync(start, html);

	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the PDF page tests finished within 90 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 90000);
	try {
		app = await launch(start);
		const { open, page, resize, drag, type, key } = app;
		await open();
		await resize(900, 700);
		let ready = false;
		for (let i = 0; i < 100 && !ready; i++) {
			ready = await page(`return (window.posted || []).some((m) => m.type === "ready")`).catch(() => false);
			if (!ready) await new Promise((r) => setTimeout(r, 100));
		}
		check("the page says it's ready for the file", ready, true);
		check("PDF.js's worker starts from the extension's own file", await page(`return document.body.dataset.workerStarted`), "yes");
		const data = makePdf(LINES).toString("base64");
		await page(`window.postMessage({ type: "load", data: Uint8Array.from(atob(${JSON.stringify(data)}), (c) => c.charCodeAt(0)) }, "*")`);
		await page(wait(`window.posted.some((m) => m.type === "drawn")`));
		const drawn = await page(`return window.posted.find((m) => m.type === "drawn")`);
		check("every page is laid out", drawn && drawn.pages, 3);
		check("each page's text is laid over it", drawn && drawn.text.map((t) => t.trim()), LINES);
		check("the bar names the first page", await page(`return document.getElementById("where").textContent`), "Page 1 of 3");
		// The first page's picture: drawn, and not all white
		await page(wait(`document.querySelector('.page[data-page="1"] canvas')`));
		const inked = await page(`const c = document.querySelector('.page[data-page="1"] canvas'); const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < d.length; i += 4) if (d[i] < 128 && d[i + 3] > 0) return true; return false;`);
		check("the first page's picture is drawn with its text", inked, true);
		const fitWidth = await page(`return document.querySelector(".page").offsetWidth`);
		const viewWidth = await page(`return document.getElementById("pages").clientWidth - document.getElementById("column").offsetWidth`);
		check("Fit width makes the page as wide as the view beside the comments, less its margin", fitWidth, viewWidth - 32);

		// The first line's text dragged across selects it
		const span = await page(`const r = [...document.querySelectorAll('.page[data-page="1"] .textLayer span')].find((s) => s.textContent.includes("Alpha")).getBoundingClientRect(); return { left: r.left, right: r.right, y: r.top + r.height / 2 }`);
		await drag(Math.round(span.left) + 1, Math.round(span.y), Math.round(span.right) - 1, Math.round(span.y));
		check("dragging across a line selects its text", (await page(`return getSelection().toString()`)).trim(), "Alpha page one");

		// A comment on the selected text: the Comment button, a box in the
		// column, Cmd+Enter sends it
		await page(`await new Promise((r) => setTimeout(r, 50))`);
		check("selecting text offers a Comment button", await page(`return !document.getElementById("addComment").hidden`), true);
		await page(`document.getElementById("addComment").click()`);
		check("the Comment button opens a box in the column, focused", await page(`return document.activeElement === document.querySelector("#draft textarea")`), true);
		await type("Is this the right page?");
		await key("Enter", ["meta"]);
		const added = await page(`return window.posted.find((m) => m.type === "add")`);
		check("Cmd+Enter sends the comment with its page and the text selected", added && [added.page, added.quote, added.body], [1, "Alpha page one", "Is this the right page?"]);
		const inside = (b) => b && b.x > 0 && b.y > 0 && b.width > 0 && b.height > 0 && b.x + b.width < 1 && b.y + b.height < 0.2;
		check("its box is a part of the page's top, in fractions of the page", inside(added && added.box), true);
		check("the box being written closes once sent", await page(`return !document.getElementById("draft")`), true);

		// The extension sends the threads back: one on that text, one on a point
		// of the last page
		const thread = (id, page, quote, box, body) => ({ id, page, quote, box, resolved: false, comments: [{ id: id + "c", author: "someone", body, at: "2026-12-09T10:00:00Z" }] });
		const threads = [thread("T1", 1, added.quote, added.box, added.body), thread("T2", 3, "", { x: 0.5, y: 0.5, width: 0, height: 0 }, "A point")];
		await page(`window.posted.length = 0; window.postMessage({ type: "threads", threads: ${JSON.stringify(threads)} }, "*")`);
		await page(wait(`window.posted.some((m) => m.type === "drawn")`));
		const report = await page(`return window.posted.filter((m) => m.type === "drawn").pop().threads`);
		check("each thread is numbered in reading order, on its page, over the text it was left on", report, [
			{ id: "T1", number: 1, page: 1, text: "Alpha page one" },
			{ id: "T2", number: 2, page: 3, text: "" },
		]);
		const numberOnText = await page(`const n = document.querySelector('#stage > .number[data-id="T1"]').getBoundingClientRect(); const a = document.querySelector('#stage > .anchor[data-id="T1"]').getBoundingClientRect(); return Math.abs(n.left + n.width / 2 - a.left) < 2 && Math.abs(n.top + n.height / 2 - a.top) < 2`);
		check("the number sits on the corner of the text's outline", numberOnText, true);
		check("a line runs from each number to its thread", await page(`return [...document.querySelectorAll("#lines path")].map((p) => p.dataset.id)`), ["T1", "T2"]);
		const level = await page(`const t = document.querySelector('.thread[data-id="T1"]').getBoundingClientRect(); const a = document.querySelector('#stage > .anchor[data-id="T1"]').getBoundingClientRect(); return Math.abs(t.top + 10 - a.top) < 2`);
		check("the first thread sits level with its text", level, true);

		// The last page's number clicked: lined up, opened and picked out
		await page(`document.querySelector('#stage > .number[data-id="T2"]').click()`);
		check("the clicked number's page scrolls into view", await page(`return document.getElementById("where").textContent`), "Page 3 of 3");
		check("its thread is picked out and the others dimmed", await page(`return [document.body.classList.contains("picked"), document.querySelector('.thread[data-id="T2"]').classList.contains("chosen"), document.querySelector('.thread[data-id="T1"]').classList.contains("chosen")]`), [true, true, false]);
		check("its thread takes the keyboard", await page(`return document.activeElement.dataset.id`), "T2");
		await key("Escape");
		check("Escape puts the others back", await page(`return document.body.classList.contains("picked")`), false);
		await page(`document.querySelector('.thread[data-id="T2"] .resolve').click()`);
		const resolve = await page(`return window.posted.find((m) => m.type === "resolve")`);
		check("Resolve asks the extension to resolve the thread", { ...resolve, send: undefined }, { type: "resolve", id: "T2", resolved: true, send: undefined });
		check("its button stays off until the answer", await page(`return document.querySelector('.thread[data-id="T2"] .resolve').disabled`), true);
		await page(`window.postMessage({ type: "threads", threads: ${JSON.stringify(threads)}, send: ${JSON.stringify(resolve.send)} }, "*"); await new Promise((r) => setTimeout(r, 100)); return true`);
		check("the answer gives the button back", await page(`return document.querySelector('.thread[data-id="T2"] .resolve').disabled`), false);
		await page(`document.getElementById("pages").scrollTop = 0`);

		// Zoom in, then out past where it began, then fit the width again
		await page(`document.getElementById("in").click()`);
		const zoomedIn = await page(`return document.querySelector(".page").offsetWidth`);
		check("Zoom in makes the page wider", zoomedIn > fitWidth, true);
		check("the bar shows the zoom", /^\d+%$/.test(await page(`return document.getElementById("zoom").textContent`)), true);
		await page(`document.getElementById("out").click(); document.getElementById("out").click()`);
		const zoomedOut = await page(`return document.querySelector(".page").offsetWidth`);
		check("Zoom out makes it narrower", zoomedOut < fitWidth, true);
		await page(`window.postMessage({ type: "zoom", zoom: "in" }, "*")`);
		await page(`await new Promise((r) => setTimeout(r, 50))`);
		check("the Zoom In command zooms in too", (await page(`return document.querySelector(".page").offsetWidth`)) > zoomedOut, true);
		await page(`document.getElementById("fit").click()`);
		check("Fit width brings back the view's width", await page(`return document.querySelector(".page").offsetWidth`), fitWidth);

		// The last page scrolled into view is named in the bar, and its text kept
		await page(`const box = document.getElementById("pages"); box.scrollTop = box.scrollHeight; await new Promise((r) => setTimeout(r, 100));`);
		check("scrolling to the last page names it", await page(`return document.getElementById("where").textContent`), "Page 3 of 3");
		await page(wait(`document.querySelector('.page[data-page="3"] canvas')`));
		check("the last page's picture is drawn once in view", await page(`return !!document.querySelector('.page[data-page="3"] canvas')`), true);
		check("the text layers survive the zooming", await page(`return [...document.querySelectorAll(".textLayer")].map((l) => l.textContent.trim())`), LINES);

		// The file changed while open: the extension sends it again, as its
		// watcher does, and the new version is drawn in place of the old
		const CHANGED = ["Delta changed one", "Echo changed two"];
		await page(`window.posted.length = 0; window.problems = (window.__problems || []).length`);
		await page(`window.postMessage({ type: "load", data: Uint8Array.from(atob(${JSON.stringify(makePdf(CHANGED).toString("base64"))}), (c) => c.charCodeAt(0)) }, "*")`);
		await page(wait(`window.posted.some((m) => m.type === "drawn") || (window.__problems || []).length > window.problems`));
		const redrawn = await page(`return window.posted.find((m) => m.type === "drawn")`);
		check(
			"a PDF sent again after it changed is drawn anew, with no problem",
			[redrawn && redrawn.pages, redrawn && redrawn.text.map((t) => t.trim()), (await page(`return window.__problems || []`)).slice(await page(`return window.problems`))],
			[2, CHANGED, []],
		);
	} catch (err) {
		check(`the page ran (${err.message})`, false, true);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
