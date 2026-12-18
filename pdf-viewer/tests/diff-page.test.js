// The PDF change page in a hidden window, as the pull request views open it:
// an old and a new version drawn side by side, page beside page with a gap
// where one version has no such page, each with its text laid over it, both
// scrolling together; an added PDF's one version alone.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("../../markdown-diff/tests/page-window");
const { diffPageHtml } = require("../diff-page");
const { makePdf } = require("./make-pdf");

const check = checker();
const ROOT = path.join(__dirname, "..");
const NONCE = "test-nonce";
const OLD = ["Alpha old one", "Bravo old two"];
const NEW = ["Alpha new one", "Bravo new two", "Charlie new three"];
const wait = (test, tries = 100) => `for (let i = 0; i < ${tries} && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const STUB = `<script nonce="${NONCE}">window.posted = []; acquireVsCodeApi = () => ({ postMessage(m) { window.posted.push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-viewer-diff."));
	const text = (...parts) => JSON.stringify(fs.readFileSync(path.join(ROOT, ...parts), "utf8"));
	fs.writeFileSync(
		path.join(dir, "blobs.js"),
		`const blob = (t) => URL.createObjectURL(new Blob([t], { type: "text/javascript" }));
document.body.dataset.pdfjs = blob(${text("node_modules", "pdfjs-dist", "legacy", "build", "pdf.min.mjs")});
document.body.dataset.worker = blob(${text("node_modules", "pdfjs-dist", "legacy", "build", "pdf.worker.min.mjs")});
import(blob(${text("media", "diff.js")}));`,
	);
	const html = diffPageHtml({ cspSource: "file:", nonce: NONCE, viewer: "VIEWER", pdfjs: "", worker: "", title: "steps.pdf (#8)" })
		.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
		.replace(/<script type="module"[^>]*src="VIEWER"><\/script>/, `<script src="blobs.js"></script>`)
		.replace("<head>", `<head>${STUB}`);
	const start = path.join(dir, "page.html");
	fs.writeFileSync(start, html);

	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the PDF change page tests finished within 90 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 90000);
	const bytes = (lines) => JSON.stringify(makePdf(lines).toString("base64"));
	const load = (sides) => `window.posted.length = 0; window.postMessage({ type: "load", canOpen: true, sides: [${sides.join(",")}] }, "*")`;
	const side = (name, label, lines) => `{ side: "${name}", label: "${label}", data: Uint8Array.from(atob(${bytes(lines)}), (c) => c.charCodeAt(0)) }`;
	try {
		app = await launch(start);
		const { open, page, resize } = app;
		await open();
		await resize(1000, 700);
		await page(wait(`(window.posted || []).some((m) => m.type === "ready")`));
		check("the page says it's ready for the versions", await page(`return window.posted.some((m) => m.type === "ready")`), true);
		await page(load([side("old", "Before", OLD), side("new", "After", NEW)]));
		await page(wait(`window.posted.some((m) => m.type === "drawn")`));
		const drawn = await page(`return window.posted.find((m) => m.type === "drawn")`);
		check(
			"each version is drawn in its own column with its text",
			drawn && drawn.sides.map((s) => [s.side, s.label, s.pages, s.text.map((t) => t.trim())]),
			[
				["old", "Before", 2, OLD],
				["new", "After", 3, NEW],
			],
		);
		const placed = await page(`return [...document.querySelectorAll("#grid > .page, #grid > .none")].map((e) => { const r = e.getBoundingClientRect(); return { side: e.dataset.side || "none", page: Number(e.dataset.page), left: Math.round(r.left), top: Math.round(r.top) }; })`);
		const at = (s, n) => placed.find((p) => p.side === s && p.page === n);
		check("page n of the old version sits beside page n of the new, the old on the left", [at("old", 1).top === at("new", 1).top, at("old", 2).top === at("new", 2).top, at("old", 1).left < at("new", 1).left], [true, true, true]);
		check("a page the old version hasn't is a gap beside the new one's", [!!at("none", 3), at("none", 3) && at("none", 3).top === at("new", 3).top], [true, true]);
		check("the bar counts the longer version's pages", await page(`return document.getElementById("where").textContent`), "Page 1 of 3");
		const width = await page(`return document.querySelector(".page").offsetWidth`);
		const room = await page(`return document.getElementById("pages").clientWidth`);
		check("Fit width fits both columns in the view", 2 * width + 16 <= room - 32 && 2 * width + 16 >= room - 40, true);
		await page(`const box = document.getElementById("pages"); box.scrollTop = box.scrollHeight; await new Promise((r) => setTimeout(r, 100));`);
		check("one scroll moves both versions, to the last page", await page(`return document.getElementById("where").textContent`), "Page 3 of 3");
		await page(wait(`document.querySelector('.page.new[data-page="3"] canvas')`));
		check("a page's picture is drawn once in view", await page(`return !!document.querySelector('.page.new[data-page="3"] canvas')`), true);
		check("Open File is offered", await page(`return !document.getElementById("open").hidden`), true);

		await page(load([side("new", "Added", ["Only page"])]));
		await page(wait(`window.posted.some((m) => m.type === "drawn")`));
		const added = await page(`return window.posted.find((m) => m.type === "drawn")`);
		check("an added PDF's one version is drawn alone", added && added.sides.map((s) => [s.side, s.label, s.pages]), [["new", "Added", 1]]);
		check("in a single column", await page(`return getComputedStyle(document.getElementById("grid")).gridTemplateColumns.split(" ").length`), 1);

		await page(`window.posted.length = 0; window.postMessage({ type: "load", canOpen: false, sides: [{ side: "old", label: "Deleted", note: "30.0 MB is too large to show here. Open the file to see it." }] }, "*")`);
		await page(wait(`window.posted.some((m) => m.type === "drawn")`));
		check("a version too large to send says so in its column", await page(`return document.querySelector("#grid .note").textContent`), "30.0 MB is too large to show here. Open the file to see it.");
	} catch (err) {
		check(`the page ran (${err.message})`, false, true);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
