// Export as PDF and Export as Text: the text with its Markdown taken out,
// element by element, and the commands run against a stand-in for VS Code,
// with Chrome stood in for by a function that writes the PDF it's asked for.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const { markdownToText, chromeArgs, pdfHtml } = require("../export");
const text = (md) => markdownToText(md).trimEnd();

// The text, element by element
check("a heading is its text", text("# Title\n\n## Sub *part* ##"), "Title\n\nSub part");
check("a heading underlined is its text", text("Title\n=====\n\nSub\n---"), "Title\n\nSub");
check("bold, italic and struck-out text lose their marks", text("**bold** __also__ *em* _under_ ~~gone~~ snake_case_name"), "bold also em under gone snake_case_name");
check("inline code loses its backticks and keeps what's in it", text("run `a *b* c` now"), "run a *b* c now");
check("an escaped character keeps only itself", text("\\*not em\\* and \\# not a heading"), "*not em* and # not a heading");
check("escaped backticks are kept as backticks and open no code span", text("\\`x\\` and \\`\\`"), "`x` and ``");
check("a backslash inside a code span is kept as written", text("`a\\b` and `` c\\`d ``"), "a\\b and c\\`d");
check("an escaped | in a table cell's code comes out as a plain |", text("| a |\n|---|\n| `x \\| y` and p \\| q |"), "a\n---------------\nx | y and p | q");
check(
	"footnotes are numbered by first use and listed at the end; an unused definition is left out, and a reference with no definition stays",
	text(["Second[^b] then first[^a], again[^b], missing[^none].", "", "[^a]: Note A", "[^unused]: Never used", "[^b]: Note B", "    carried on", "", "After `[^a]` in code."].join("\n")),
	["Second[1] then first[2], again[1], missing[^none].", "", "After [^a] in code.", "", "[1] Note B carried on", "[2] Note A"].join("\n"),
);
check("a <br> is a line break with no spaces left either side", [text("a <br> b"), text("a<br/>b"), text("a  <BR />  b")], ["a\nb", "a\nb", "a\nb"]);
check("named and numbered character references come out as their characters", text("&copy; &mdash; &Eacute; &#233; &#x263A; &amp;"), "\u00a9 \u2014 \u00c9 \u00e9 \u263a &");
check(
	"a NUL, a surrogate or a code past U+10FFFF comes out as U+FFFD, and never as text held elsewhere on the line",
	[text("&#1114112; &#99999999; &#xD800; &#0;"), text("`first` then &#0;0&#0; end"), text("[a](b) &#0;0&#0;"), text("x \u00000\u0000 y")],
	["\ufffd \ufffd \ufffd \ufffd", "first then \ufffd0\ufffd end", "a (b) \ufffd0\ufffd", "x \ufffd0\ufffd y"],
);
check("an unknown name or a wrongly cased one stays as written", text("&bogus; &cOPY;"), "&bogus; &cOPY;");
check("a character reference inside a code span stays as written", text("`&copy;`"), "&copy;");
check("a link is its text and address", text('see [the docs](https://example.com/docs "Docs")'), "see the docs (https://example.com/docs)");
check("a link to a heading on the page is its text", text("see [above](#title)"), "see above");
check("a link whose text is its address is the address once", text("[https://example.com](https://example.com) and <https://auto.example>"), "https://example.com and https://auto.example");
check("a reference link is its text and the address its definition gives, which is left out", text("see [docs][d] and [d]\n\n[d]: https://example.com/d"), "see docs (https://example.com/d) and d (https://example.com/d)");
check("an image is its alt text and address", text("![a logo](img/logo.png)"), "a logo (img/logo.png)");
check("bullet and numbered lists keep their markers and nesting", text("- one\n- two\n  1. inner **x**\n  2. next\n* star\n+ plus"), "- one\n- two\n  1. inner x\n  2. next\n* star\n+ plus");
check("a task list keeps its boxes", text("- [ ] todo\n- [x] done"), "- [ ] todo\n- [x] done");
check("a quote keeps its > marks, its own Markdown taken out", text("> quoted *text*\n> - a list"), "> quoted text\n> - a list");
check("a rule is a line of hyphens", text("a\n\n***\n\nb"), `a\n\n${"-".repeat(20)}\n\nb`);
check(
	"a table is aligned columns with a rule under its header, right-aligned columns kept right",
	text("| Name | Count |\n| :--- | ---: |\n| apple | 3 |\n| `a|b` **c** | 12 |"),
	["Name   Count", "-----  -----", "apple      3", "a|b c     12"].join("\n"),
);
check("a fenced code block is kept as it is, without its fences", text("```js\nconst x = **1**; // [a](b)\n  indented\n```"), "const x = **1**; // [a](b)\n  indented");
check(
	"a code block or table in a list item stays indented under its item, and the list goes on after it",
	text("- step one\n\n  ```sh\n  run this\n    and this\n  ```\n\n- step two\n\n  | Key | Value |\n  | --- | --- |\n  | a | 1 |\n\n- step three"),
	["- step one", "", "  run this", "    and this", "", "- step two", "", "  Key  Value", "  ---  -----", "  a    1", "", "- step three"].join("\n"),
);
check("a code block fenced with tildes is kept too", text("~~~\n# not a heading\n~~~"), "# not a heading");
check("an indented code block is kept as it is, without its indent", text("text\n\n    code *kept*\n    more"), "text\n\ncode *kept*\nmore");
check("front matter is left out", text("---\ntitle: x\n---\n# Title"), "Title");
check("HTML tags are left out, and a line of only tags with them", text("<details>\n<summary>More</summary>\n\nline<br>break &amp; &lt;b&gt;\n</details>"), "More\n\nline\nbreak & <b>");
check(
	"an HTML comment is left out, one over several lines too, and the text around it kept",
	text("before\n\n<!--\nhidden note\n-->\n\nkept <!-- one line --> here\n\nstart <!-- runs\non --> end\n\n```\n<!-- in code -->\n```"),
	"before\n\nkept  here\n\nstart\nend\n\n<!-- in code -->",
);
check("a line break's two trailing spaces are left out", text("one  \ntwo\\\nthree"), "one\ntwo\nthree");
check("Windows line endings read the same", text("# A\r\n\r\n- b\r\n"), "A\n\n- b");
check("three or more blank lines in a row come out as one", text("a\n\n\n\n\nb"), "a\n\nb");
check("the text ends with one newline", markdownToText("a\n\n"), "a\n");

// What Chrome is given
{
	const args = chromeArgs({ html: "/tmp/work/page.html", pdf: "/out/My File.pdf", profile: "/tmp/work/profile" });
	check(
		"Chrome runs with no window, a profile of its own and no header or footer, printing the page to the file chosen",
		args,
		["--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--use-mock-keychain", "--password-store=basic", "--user-data-dir=/tmp/work/profile", "--no-pdf-header-footer", "--print-to-pdf=/out/My File.pdf", "file:///tmp/work/page.html"],
	);
	check(
		"Chrome never touches the macOS keychain, so a home with none shows no Keychain Not Found dialog",
		[args.includes("--use-mock-keychain"), args.includes("--password-store=basic"), args.some((a) => a.startsWith("--user-data-dir="))],
		[true, true, true],
	);
	const html = pdfHtml({ body: "<h1>Hi</h1>", title: "a <b>.md", folder: "/docs/My Notes", css: ".x{}" });
	check("the page holds the rendered file in light colours", [html.includes('<body class="vscode-body vscode-light">\n<h1>Hi</h1>'), html.includes(".x{}"), html.includes("@page")], [true, true, true]);
	check("its relative images resolve against the file's folder", html.match(/<base href="([^"]+)">/)[1], "file:///docs/My%20Notes/");
	check("its title is the file's name, escaped", html.match(/<title>(.*)<\/title>/)[1], "a &lt;b&gt;.md");
}

// The commands, against a stand-in for VS Code
const work = fs.mkdtempSync(path.join(os.tmpdir(), "markdown-export-test-"));
const app = path.join(work, "app");
const mediaDir = path.join(app, "extensions", "markdown-language-features", "media");
fs.mkdirSync(mediaDir, { recursive: true });
fs.writeFileSync(path.join(mediaDir, "markdown.css"), "/* preview styles */");
fs.writeFileSync(path.join(mediaDir, "highlight.css"), "/* code colours */");
const docs = path.join(work, "docs");
fs.mkdirSync(docs);
// A home of the test's own, so no export ever reaches the real Downloads;
// it has no Downloads folder until the checks that need one make it
const home = path.join(work, "home");
fs.mkdirSync(home);
process.env.HOME = home;
const downloads = path.join(home, "Downloads");
const file = path.join(docs, "notes.md");
fs.writeFileSync(file, "# Notes\n\nSome **bold** text.\n");

// Chrome's calls, each with the page it was given; writing no PDF when told to fail
const chrome = { calls: [], fail: false };
const child_process = {
	execFile: (program, args, options, done) => {
		const page = new URL(args.at(-1)).pathname;
		chrome.calls.push({ program, args, options, html: fs.readFileSync(decodeURIComponent(page), "utf8"), profile: args.find((a) => a.startsWith("--user-data-dir=")).slice(16) });
		if (!chrome.fail) fs.writeFileSync(args.find((a) => a.startsWith("--print-to-pdf=")).slice(15), "%PDF-1.4 stand-in");
		setImmediate(() => done(chrome.fail ? new Error("exit 1") : null, "", chrome.fail ? "some warning\nprint failed" : ""));
	},
};

function start() {
	const fake = fakeVscode({ appRoot: app, folders: [work] });
	fake.commandResults["markdown.api.render"] = (md) => `<p>rendered ${md.length} characters</p>`;
	load(path.join(__dirname, ".."), fake.vscode, { child_process }).activate(fakeContext());
	return fake;
}

const pkg = require("../package.json");
const menus = pkg.contributes.menus;
const entries = (menu) => (menus[menu] || []).filter((m) => /^markdownDiff\.export(Pdf|Text)$/.test(m.command)).map((m) => m.command);
const changesEntries = Object.entries(menus).flatMap(([menu, list]) => list.filter((m) => m.command === "markdownDiff.exportChanges").map((m) => ({ menu, when: m.when, group: m.group })));
check(
	"Export Changes as PDF is on the rendered diff's right-click menu, after Export as PDF and Export as Text, and in the Command Palette only",
	changesEntries.map((e) => [e.menu, e.group]),
	[
		["webview/context", "7_export@2"],
		["commandPalette", undefined],
	],
);
check(
	"both show it only on a Markdown file's rendered diff with changes",
	changesEntries.every((e) => /markdownDiff\.page'/.test(e.when) && !/markdownDiff\.file'/.test(e.when) && /markdownDiff\.markdownPage/.test(e.when) && /markdownDiff\.hasChanges/.test(e.when)),
	true,
);
check("its title is Export Changes as PDF", (pkg.contributes.commands.find((c) => c.command === "markdownDiff.exportChanges") || {}).title, "Export Changes as PDF");
check(
	"Export as PDF and Export as Text are on the Explorer's, the tab's, the editor's and the rendered page's right-click menus",
	["explorer/context", "editor/title/context", "editor/context", "webview/context"].map(entries),
	Array(4).fill(["markdownDiff.exportPdf", "markdownDiff.exportText"]),
);
check(
	"the Explorer, the tab and the Command Palette offer them on Markdown and HTML files only",
	["explorer/context", "editor/title/context", "commandPalette"].map((menu) =>
		menus[menu].filter((m) => /^markdownDiff\.export(Pdf|Text)$/.test(m.command)).every((m) => /resourceExtname =~ \/\^\\\.\(md\|mdx\|markdown\|html\?\)\$\/i/.test(m.when) && (menu !== "explorer/context" || /!explorerResourceIsFolder/.test(m.when))),
	),
	[true, true, true],
);
check(
	"the editor's right-click menu offers them in an HTML file too, and the rendered page's on an HTML page",
	[
		menus["editor/context"].filter((m) => /^markdownDiff\.export(Pdf|Text)$/.test(m.command)).every((m) => /resourceLangId == html/.test(m.when)),
		menus["webview/context"].filter((m) => /^markdownDiff\.export(Pdf|Text)$/.test(m.command)).every((m) => /markdownDiff\.htmlPage/.test(m.when)),
	],
	[true, true],
);

// An HTML file's text: what the page shows
const { htmlToText, htmlPage } = require("../export");
check(
	"an HTML file's text is what the page shows: its head, scripts and styles left out, blocks on lines of their own, list items marked, table cells two spaces apart, images as their alt text and preformatted text as it is",
	htmlToText(
		'<!doctype html><html><head><title>T</title><style>p{}</style></head><body><h1>Title &amp; more</h1><p>Hello   <b>world</b>.<br>Next</p><ul><li>one</li><li>two<ol><li>a</li><li>b</li></ol></li></ul><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table><pre>  keep\n    this</pre><img alt="logo"><script>x()</script></body></html>',
	),
	["Title & more", "", "Hello world.", "Next", "", "- one", "- two", "  1. a", "  2. b", "", "A  B", "1  2", "", "  keep", "    this", "", "logo", ""].join("\n"),
);
check(
	"an HTML file prints with its relative files read from its own folder",
	[htmlPage("<html><head><title>x</title></head></html>", "/a b"), htmlPage("<p>no head</p>", "/d")],
	['<html><head><base href="file:///a%20b/"><title>x</title></head></html>', '<base href="file:///d/"><p>no head</p>'],
);

(async () => {
	const ext = require("../export");
	{
		const fake = start();
		const out = path.join(docs, "out.txt");
		fake.answers.push(fake.vscode.Uri.file(out), "Show in Finder");
		await fake.vscode.commands.executeCommand("markdownDiff.exportText", fake.vscode.Uri.file(file));
		await settle();
		const dialog = fake.messages.find((m) => m.level === "saveDialog").options;
		check("with no Downloads folder, Export as Text asks where to save, starting at the file's own folder and name as .txt", [dialog.defaultUri.fsPath, dialog.filters], [path.join(docs, "notes.txt"), { Text: ["txt"] }]);
		check("and writes the text there", fs.readFileSync(out, "utf8"), "Notes\n\nSome bold text.\n");
		check("then says so, with a Show in Finder button that shows it in Finder", [fake.messages.find((m) => m.level === "info").text, fake.executed.find((e) => e[0] === "revealFileInOS")[1].fsPath], ["Saved out.txt to docs", out]);
		check("and Chrome isn't run for it", chrome.calls.length, 0);
	}
	{
		const fake = start();
		fake.answers.push(undefined);
		await fake.vscode.commands.executeCommand("markdownDiff.exportText", fake.vscode.Uri.file(file));
		check("cancelling the save writes nothing and says nothing", [fs.existsSync(path.join(docs, "notes.txt")), fake.messages.filter((m) => m.level !== "saveDialog").length], [false, 0]);
	}
	{
		const fake = start();
		fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: { uri: fake.vscode.Uri.file(file) } };
		const out = path.join(docs, "front.txt");
		fake.answers.push(fake.vscode.Uri.file(out), undefined);
		await fake.vscode.commands.executeCommand("markdownDiff.exportText", { webview: "markdownDiff.file" });
		check("run from the rendered page's menu, it exports the file in front", fs.readFileSync(out, "utf8"), "Notes\n\nSome bold text.\n");
	}
	{
		const fake = start();
		const out = path.join(docs, "notes.pdf");
		fake.answers.push(fake.vscode.Uri.file(out), undefined);
		await ext.exportMarkdown(fake.vscode, fake.vscode.Uri.file(file), "pdf", { execFile: child_process.execFile, mediaDir, chrome: process.execPath });
		const dialog = fake.messages.find((m) => m.level === "saveDialog").options;
		check("Export as PDF asks where to save, starting at the file's own name as .pdf", [dialog.defaultUri.fsPath, dialog.filters], [out, { PDF: ["pdf"] }]);
		const call = chrome.calls.at(-1);
		check("Chrome prints the file rendered as the page renders it, in the preview's styles", [call.html.includes(`<p>rendered ${fs.readFileSync(file, "utf8").length} characters</p>`), call.html.includes("/* preview styles */"), call.html.includes("/* code colours */")], [true, true, true]);
		check("its relative images resolve against the file's folder", call.html.match(/<base href="([^"]+)">/)[1], `file://${docs}/`);
		check("to the file chosen, with a profile of its own in a folder removed after", [fs.readFileSync(out, "utf8"), call.profile.startsWith(os.tmpdir()), fs.existsSync(path.dirname(call.profile))], ["%PDF-1.4 stand-in", true, false]);
		check("with a time limit", call.options.timeout > 0, true);
		check("then it says so", fake.messages.find((m) => m.level === "info").text, "Saved notes.pdf to docs");
	}
	{
		const page = path.join(docs, "layout.html");
		fs.writeFileSync(page, '<html><head><style>.k{}</style></head><body><h1>Layout</h1><img src="pic.png" alt="a picture"><script>draw()</script></body></html>');
		const fake = start();
		const pdf = path.join(docs, "layout.pdf");
		fake.answers.push(fake.vscode.Uri.file(pdf), undefined);
		await ext.exportMarkdown(fake.vscode, fake.vscode.Uri.file(page), "pdf", { execFile: child_process.execFile, mediaDir, chrome: process.execPath });
		const dialog = fake.messages.find((m) => m.level === "saveDialog").options;
		const call = chrome.calls.at(-1);
		check(
			"an HTML file's Export as PDF asks to save as .pdf, and Chrome prints the file itself, its styles and scripts kept, not the Markdown preview's",
			[dialog.defaultUri.fsPath, call.html.includes("<style>.k{}</style>"), call.html.includes("<script>draw()</script>"), call.html.includes("/* preview styles */"), fs.readFileSync(pdf, "utf8")],
			[pdf, true, true, false, "%PDF-1.4 stand-in"],
		);
		check("its relative images resolve against the file's own folder", call.html.match(/<base href="([^"]+)">/)[1], `file://${docs}/`);
		const fake2 = start();
		const txt = path.join(docs, "layout.txt");
		fake2.answers.push(fake2.vscode.Uri.file(txt), undefined);
		await fake2.vscode.commands.executeCommand("markdownDiff.exportText", fake2.vscode.Uri.file(page));
		check("and its Export as Text saves the text the page shows, as .txt", [fake2.messages.find((m) => m.level === "saveDialog").options.defaultUri.fsPath, fs.readFileSync(txt, "utf8")], [txt, "Layout\n\na picture\n"]);
	}
	{
		const fake = start();
		chrome.fail = true;
		fake.answers.push(fake.vscode.Uri.file(path.join(docs, "failed.pdf")));
		await ext.exportMarkdown(fake.vscode, fake.vscode.Uri.file(file), "pdf", { execFile: child_process.execFile, mediaDir, chrome: process.execPath });
		chrome.fail = false;
		check("a PDF Chrome doesn't make is an error with Chrome's last line", fake.messages.find((m) => m.level === "error").text, "Export as PDF failed: print failed");
	}
	{
		const fake = start();
		const out = path.join(docs, "old.pdf");
		fs.writeFileSync(out, "%PDF-1.4 the old one");
		chrome.fail = true;
		fake.answers.push(fake.vscode.Uri.file(out));
		await ext.exportMarkdown(fake.vscode, fake.vscode.Uri.file(file), "pdf", { execFile: child_process.execFile, mediaDir, chrome: process.execPath });
		chrome.fail = false;
		check(
			"Chrome failing over a PDF already there is an error, not a success, and the old file is kept",
			[fake.messages.filter((m) => m.level !== "saveDialog").map((m) => [m.level, m.text]), fs.readFileSync(out, "utf8")],
			[[["error", "Export as PDF failed: print failed"]], "%PDF-1.4 the old one"],
		);
	}
	{
		const fake = start();
		const before = chrome.calls.length;
		await ext.exportMarkdown(fake.vscode, fake.vscode.Uri.file(file), "pdf", { execFile: child_process.execFile, mediaDir, chrome: path.join(work, "no-chrome") });
		check("without Chrome, Export as PDF says it needs it, before asking where to save", [fake.messages.map((m) => m.level), fake.messages[0].text, chrome.calls.length - before], [["error"], "Export as PDF needs Google Chrome, which isn't in /Applications.", 0]);
	}
	// With a Downloads folder: saved there with no dialog, a taken name numbered
	fs.mkdirSync(downloads);
	const saved = () => fs.readdirSync(downloads).sort();
	const whole = "Notes\n\nSome bold text.\n";
	{
		const fake = start();
		fake.answers.push("Open");
		await fake.vscode.commands.executeCommand("markdownDiff.exportText", fake.vscode.Uri.file(file));
		await settle();
		check("with a Downloads folder, Export as Text saves there without asking where", [saved(), fake.messages.some((m) => m.level === "saveDialog")], [["notes.txt"], false]);
		check("and writes the text", fs.readFileSync(path.join(downloads, "notes.txt"), "utf8"), whole);
		const info = fake.messages.find((m) => m.level === "info");
		check("then says where, with Open and Show in Finder", [info.text, info.items], ["Saved notes.txt to Downloads", ["Open", "Show in Finder"]]);
		check("and Open opens the file", fake.opened, [fake.vscode.Uri.file(path.join(downloads, "notes.txt")).toString()]);
	}
	{
		const fake = start();
		fake.answers.push("Show in Finder");
		await fake.vscode.commands.executeCommand("markdownDiff.exportText", fake.vscode.Uri.file(file));
		await settle();
		check("a name already in Downloads is kept, and the new one is numbered as a browser numbers it", [saved(), fs.readFileSync(path.join(downloads, "notes.txt"), "utf8")], [["notes (1).txt", "notes.txt"], whole]);
		check("its message names the numbered file, and Show in Finder shows it", [fake.messages.find((m) => m.level === "info").text, fake.executed.find((e) => e[0] === "revealFileInOS")[1].fsPath], ["Saved notes (1).txt to Downloads", path.join(downloads, "notes (1).txt")]);
		await fake.vscode.commands.executeCommand("markdownDiff.exportText", fake.vscode.Uri.file(file));
		check("and the next is (2)", saved(), ["notes (1).txt", "notes (2).txt", "notes.txt"]);
	}
	{
		const fake = start();
		await Promise.all([1, 2, 3].map(() => ext.exportMarkdown(fake.vscode, fake.vscode.Uri.file(file), "text", { execFile: child_process.execFile, mediaDir })));
		check("three exports at once each take a name of their own", saved(), ["notes (1).txt", "notes (2).txt", "notes (3).txt", "notes (4).txt", "notes (5).txt", "notes.txt"]);
		check("and each has the whole text", [3, 4, 5].map((n) => fs.readFileSync(path.join(downloads, `notes (${n}).txt`), "utf8")), [whole, whole, whole]);
	}
	{
		const fake = start();
		await ext.exportMarkdown(fake.vscode, fake.vscode.Uri.file(file), "pdf", { execFile: child_process.execFile, mediaDir, chrome: process.execPath });
		check("Export as PDF saves to Downloads too", [fs.readFileSync(path.join(downloads, "notes.pdf"), "utf8"), fake.messages.find((m) => m.level === "info").text], ["%PDF-1.4 stand-in", "Saved notes.pdf to Downloads"]);
		chrome.fail = true;
		await ext.exportMarkdown(fake.vscode, fake.vscode.Uri.file(file), "pdf", { execFile: child_process.execFile, mediaDir, chrome: process.execPath });
		chrome.fail = false;
		check("a PDF Chrome doesn't make leaves no empty file behind in Downloads", saved().filter((n) => n.endsWith(".pdf")), ["notes.pdf"]);
	}
	{
		const fake = start();
		fs.chmodSync(downloads, 0o555);
		const out = path.join(docs, "fallback.txt");
		fake.answers.push(fake.vscode.Uri.file(out), undefined);
		await fake.vscode.commands.executeCommand("markdownDiff.exportText", fake.vscode.Uri.file(file));
		fs.chmodSync(downloads, 0o755);
		check("a Downloads folder it can't write to falls back to asking where to save", [fake.messages.some((m) => m.level === "saveDialog"), fs.readFileSync(out, "utf8")], [true, whole]);
	}
	// Export Changes as PDF: the diff inline, unchanged runs collapsed, under a header
	{
		const { diffMarkdown } = require("../diff");
		const { renderRows } = require("../render");
		const render = async (md) => `<p>${md.trim()}</p>`;
		const rowsOf = (before, after) => renderRows(diffMarkdown(before, after), render);
		const before = ["# Notes", "", "First stays.", "", "Second stays.", "", "Edition 2022 is used.", "", "Third stays.", "", "Gone paragraph.", "", "Last stays."].join("\n");
		const after = ["# Notes", "", "First stays.", "", "Second stays.", "", "Edition 2019 rev 2 is used.", "", "Third stays.", "", "Last stays.", "", "New paragraph."].join("\n");
		const body = ext.changesBody(await rowsOf(before, after), { file: "notes.md", comparedWith: "the pull request's base (abc1234)", pullRequest: 329, date: "2026-11-18" });
		const kinds = [...body.matchAll(/<(div|p) class="(change [a-z-]+|unchanged)"/g)].map((m) => m[2]);
		check(
			"changes only: each run of unchanged blocks is one line, and each changed block has its bar",
			kinds,
			["unchanged", "change bar-changed", "unchanged", "change bar-removed", "unchanged", "change bar-added"],
		);
		check(
			"an unchanged run says how many lines it holds, blank lines between its blocks included",
			[...body.matchAll(/<p class="unchanged">([^<]*)<\/p>/g)].map((m) => m[1]),
			["5 unchanged lines", "1 unchanged line", "1 unchanged line"],
		);
		check("a word changed inside a paragraph is marked removed and added, inline", /<del>2022<\/del>/.test(body) && /<ins>2019 rev 2<\/ins>/.test(body), true);
		check("unchanged text is left out of the PDF", [/First stays/.test(body), /Third stays/.test(body)], [false, false]);
		check(
			"the header names the file, what it's compared with, the pull request and the date",
			(body.match(/<div class="changes-head">[\s\S]*?<\/p><\/div>/) || [""])[0].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
			"Changes to notes.md Compared with the pull request's base (abc1234) · pull request #329 · 2026-11-18",
		);
		check("no comments, threads, + buttons or gutter go into it", /thread|class="add|gutter|comment/i.test(body), false);
		check("a file with no changes says so", ext.changesBody(await rowsOf(before, before), { file: "notes.md" }).includes("No changes"), true);
		check(
			"what the diff is compared with, from its old side's address",
			[
				ext.comparedWith({ scheme: "git", query: JSON.stringify({ path: "/a.md", ref: "HEAD" }) }),
				ext.comparedWith({ scheme: "git", query: JSON.stringify({ path: "/a.md", ref: "~" }) }),
				ext.comparedWith({ scheme: "pullRequests-git", query: JSON.stringify({ dir: "/r", ref: "0123456789abcdef0123456789abcdef01234567", file: "a.md" }) }),
				ext.comparedWith({ scheme: "markdownDiff-git", query: JSON.stringify({ path: "a.md", commit: "0123456789abcdef0123456789abcdef01234567", base: true }) }),
				ext.comparedWith({ scheme: "file", query: "" }, "a.md (Working Tree)"),
			],
			["the last commit (HEAD)", "the staged file", "0123456", "the pull request's base (0123456)", "a.md (Working Tree)"],
		);

		const fake = start();
		const old = path.join(docs, "notes-old.md");
		fs.writeFileSync(old, before);
		fs.writeFileSync(file, after);
		chrome.calls.length = 0;
		await ext.exportChanges(
			fake.vscode,
			{ original: fake.vscode.Uri.file(old), modified: fake.vscode.Uri.file(file), comparedWith: "main", pullRequest: 7 },
			{ execFile: child_process.execFile, mediaDir, chrome: process.execPath, rowsOf, now: () => new Date("2026-11-18T09:00:00Z") },
		);
		check(
			"Export Changes as PDF saves '<name> (changes).pdf' to Downloads and says so",
			[fs.existsSync(path.join(downloads, "notes (changes).pdf")), fake.messages.find((m) => m.level === "info").text],
			[true, "Saved notes (changes).pdf to Downloads"],
		);
		const printed = chrome.calls[0].html;
		check("Chrome prints the changes page, with its bars' styles and its header", [/class="change bar-added"/.test(printed), /\.change\.bar-added/.test(printed), /Changes to notes\.md/.test(printed), /<title>Changes to notes\.md<\/title>/.test(printed)], [true, true, true, true]);
		await ext.exportChanges(
			fake.vscode,
			{ original: fake.vscode.Uri.file(old), modified: fake.vscode.Uri.file(file), comparedWith: "main" },
			{ execFile: child_process.execFile, mediaDir, chrome: process.execPath, rowsOf },
		);
		check("a second export is numbered as a browser numbers it", fs.existsSync(path.join(downloads, "notes (changes) (1).pdf")), true);
		await ext.exportChanges(fake.vscode, { original: fake.vscode.Uri.file(file), modified: fake.vscode.Uri.file(file) }, { execFile: child_process.execFile, mediaDir, chrome: process.execPath, rowsOf });
		check("a file's own page, with nothing to compare, is refused with a message", fake.messages.filter((m) => m.level === "error").map((m) => m.text).pop(), "Export Changes as PDF: open a Markdown file's rendered diff first.");
	}
	fs.rmSync(work, { recursive: true, force: true });
	check.done();
})();
