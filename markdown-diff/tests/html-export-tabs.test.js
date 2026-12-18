// An HTML file's Export as PDF prints every tab panel: the page Chrome is
// given, loaded in a window, shows the page first as it opens, its tab row
// and open tab as they are, then each other tab's panel on a page of its own
// under its tab's label, none twice. Panels marked role="tabpanel" are found, and so are
// siblings of one class of which only one shows, each named by a link to it.
// A page with no tabs, a hidden dialog in it, shows the same as before.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");
const { exportMarkdown } = require("../export");

const check = checker();

const ARIA = `<!DOCTYPE html><html><head><style>.panel{display:none}.panel.active{display:block}</style></head><body>
<h1>Tabbed doc</h1>
<div role="tablist" id="row"><button role="tab" aria-controls="a" onclick="show('a')">Alpha</button><button role="tab" aria-controls="b" aria-selected="true" onclick="show('b')">Bravo</button><button role="tab" aria-controls="c" onclick="show('c')">Charlie</button></div>
<div id="a" role="tabpanel" class="panel"><p>ALPHA-CONTENT</p></div>
<div id="b" role="tabpanel" class="panel active"><p>BRAVO-CONTENT</p></div>
<div id="c" role="tabpanel" hidden><p>CHARLIE-CONTENT</p></div>
<script>function show(id){document.querySelectorAll('.panel').forEach(p=>p.classList.toggle('active',p.id===id))}</script>
</body></html>`;

const PLAIN_TABS = `<!DOCTYPE html><html><head><style>.pane{display:none}.pane.on{display:block}</style></head><body>
<nav id="links"><a href="#one">First</a><a href="#two">Second</a></nav>
<section class="pane on" id="one"><p>ONE-CONTENT</p></section>
<section class="pane" id="two"><p>TWO-CONTENT</p></section>
</body></html>`;

const NO_TABS = `<!DOCTYPE html><html><head><style>.dialog{display:none}</style></head><body>
<h1>Notes</h1><p>Visible text.</p>
<div class="dialog" id="d"><p>DIALOG-CONTENT</p></div>
<script>document.body.dataset.ran = "yes";</script>
</body></html>`;

(async () => {
	const work = fs.mkdtempSync(path.join(os.tmpdir(), "html-export-tabs."));
	const chrome = path.join(work, "chrome");
	fs.writeFileSync(chrome, "");
	const printed = {};
	const execFile = (program, args, options, done) => {
		const page = decodeURIComponent(new URL(args.at(-1)).pathname);
		printed.html = fs.readFileSync(page, "utf8");
		fs.writeFileSync(args.find((a) => a.startsWith("--print-to-pdf=")).slice(15), "%PDF-1.4 stand-in");
		setImmediate(() => done(null, "", ""));
	};
	const pageFor = async (name, text) => {
		const file = path.join(work, name);
		fs.writeFileSync(file, text);
		const fake = fakeVscode({ appRoot: work, folders: [work] });
		fake.answers.push(fake.vscode.Uri.file(path.join(work, name.replace(/\.html$/, ".pdf"))), undefined);
		await exportMarkdown(fake.vscode, fake.vscode.Uri.file(file), "pdf", { execFile, mediaDir: work, chrome });
		const out = path.join(work, `printed-${name}`);
		fs.writeFileSync(out, printed.html);
		return out;
	};
	const pages = { aria: await pageFor("aria.html", ARIA), plain: await pageFor("plain.html", PLAIN_TABS), none: await pageFor("none.html", NO_TABS) };
	fs.writeFileSync(path.join(work, "original-none.html"), NO_TABS);

	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the export tabs tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(pages.aria);
		const { open, page } = app;
		const settled = `await new Promise((r) => (document.readyState === "complete" ? r() : addEventListener("load", r))); await new Promise((r) => setTimeout(r, 100));`;
		const read = `${settled} return {
			text: document.body.innerText.replace(/\\n+/g, "\\n").trim(),
			breaks: [...document.querySelectorAll("h2")].map((h) => [h.textContent, getComputedStyle(h.parentElement).breakBefore]),
			row: (() => { const r = document.querySelector("[role=tablist], nav"); return r ? [getComputedStyle(r).display !== "none", r.querySelector("[aria-selected=true]")?.textContent || ""] : []; })(),
		};`;

		await open(pages.aria);
		const aria = await page(read);
		check(
			"the page shows first as it opens, the open tab's panel under the tab row, then each other role=tabpanel panel under its tab's label, none twice",
			aria.text,
			["Tabbed doc", "AlphaBravoCharlie", "BRAVO-CONTENT", "Alpha", "ALPHA-CONTENT", "Charlie", "CHARLIE-CONTENT"].join("\n"),
		);
		check("the tab row still shows, with the open tab still marked", aria.row, [true, "Bravo"]);
		check("each other panel starts a page of its own", aria.breaks, [["Alpha", "page"], ["Charlie", "page"]]);

		await open(pages.plain);
		const plain = await page(read);
		check("siblings of one class, one shown and each named by a link to it, print the same way", [plain.text, plain.row[0]], [["FirstSecond", "ONE-CONTENT", "Second", "TWO-CONTENT"].join("\n"), true]);

		await open(pages.none);
		const none = await page(`${read.replace("return {", "return { ran: document.body.dataset.ran,")}`);
		await open(path.join(work, "original-none.html"));
		const original = await page(read);
		check("a page with no tabs shows what it showed before, its hidden dialog still hidden and its own script run", [none.text, none.ran, none.breaks], [original.text, "yes", []]);
	} catch (err) {
		check.ok("the export tabs tests ran", false, err.message);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(work, { recursive: true, force: true });
	}
	check.done();
})();
