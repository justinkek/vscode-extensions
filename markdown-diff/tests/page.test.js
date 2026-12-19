// Checks the rendered page itself in the Electron that ships inside VS Code:
// the page the extension draws is loaded in a window nobody sees, typed and
// clicked into with real key and mouse events, and measured. One hidden copy
// of VS Code serves every run (see page-window.js): the first run starts it,
// and later runs open their window in it, so only the first takes the front
// of the screen. Skipped when VS Code isn't installed. Run by
// test-markdown-diff.sh.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");
const { threadHtml, pageHtml } = require("../page");
const { APP, BINARY, launch } = require("./page-window");

if (!fs.existsSync(BINARY)) {
	console.log("  SKIP  VS Code isn't installed at " + APP);
	process.exit(0);
}

const check = checker();

// The page's Markdown, rendered as VS Code's preview renders it: each block,
// list item and table row marked with its line in the block
// Escaped, except the <ins> and <del> marks the diff puts in, which the
// preview keeps as they are
const esc = (s) =>
	s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/&lt;(\/?(?:ins|del))&gt;/g, "<$1>");
function render(text) {
	const lines = text.split("\n");
	const at = (i) => ` class="code-line" data-line="${i}"`;
	if (/^#{1,6} /.test(lines[0])) {
		const level = lines[0].match(/^#+/)[0].length;
		return `<h${level}${at(0)}>${esc(lines[0].slice(level + 1))}</h${level}>`;
	}
	if (lines[0].startsWith("|")) {
		const cells = (l) => l.split("|").slice(1, -1).map((c) => c.trim());
		const head = `<thead><tr${at(0)}>${cells(lines[0]).map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>`;
		const body = lines
			.slice(2)
			.map((l, i) => `<tr${at(i + 2)}>${cells(l).map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
			.join("");
		return `<table${at(0)}>${head}<tbody>${body}</tbody></table>`;
	}
	if (/^\s*(\d+\.|-) /.test(lines[0])) {
		// Items by indent: an item two or three spaces in sits in the one before
		const list = (from, indent) => {
			const ordered = /^\s*\d+\./.test(lines[from]);
			let html = `<${ordered ? "ol" : "ul"}${from === 0 ? at(0) : ""}>`;
			let i = from;
			while (i < lines.length && lines[i].match(/^\s*/)[0].length === indent) {
				html += `<li${at(i)}>${esc(lines[i].replace(/^\s*(\d+\.|-) /, ""))}`;
				i++;
				if (i < lines.length && lines[i].match(/^\s*/)[0].length > indent) {
					const inner = list(i, lines[i].match(/^\s*/)[0].length);
					html += inner.html;
					i = inner.next;
				}
				html += "</li>";
			}
			return { html: html + `</${ordered ? "ol" : "ul"}>`, next: i };
		};
		return list(0, 0).html;
	}
	return `<p${at(0)}>${esc(text)}</p>`;
}

const DOC = [
	"# Title",
	"",
	"Intro paragraph.",
	"",
	"| Where | What |",
	"|---|---|",
	"| a | one |",
	"| b | two |",
	"| c | three |",
	"",
	"1. first item",
	"2. second item",
	"   - nested one",
	"   - nested two",
	"3. third item",
	"",
	"Last paragraph,",
	"over two lines.",
].join("\n");

// The colours a dark theme gives the page, as VS Code sets them on a webview
const THEME = `:root {
	--vscode-font-family: -apple-system, sans-serif; --vscode-font-size: 13px;
	--vscode-editor-font-family: Menlo, monospace; --vscode-editor-font-size: 13px;
	--vscode-foreground: #ccc; --vscode-editor-background: #1f1f1f; --vscode-editor-foreground: #ccc;
	--vscode-input-background: #313131; --vscode-input-foreground: #ccc; --vscode-input-border: #3c3c3c;
	--vscode-button-background: #0078d4; --vscode-button-foreground: #fff;
	--vscode-button-secondaryBackground: #313131; --vscode-button-secondaryForeground: #ccc;
	--vscode-editorGutter-commentRangeForeground: #37373d; --vscode-editorLineNumber-foreground: #6e7681;
	--vscode-focusBorder: #0078d4; --vscode-errorForeground: #f85149;
	--vscode-diffEditor-insertedTextBackground: rgba(156, 204, 44, 0.2); --vscode-diffEditor-removedTextBackground: rgba(255, 0, 0, 0.2);
	--vscode-diffEditor-diagonalFill: rgba(204, 204, 204, 0.2);
	--vscode-editorWarning-foreground: #cca700; --vscode-textLink-foreground: #4daafc;
}
body { background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); }`;

// The head of a page loaded outside VS Code: the theme, and VS Code's
// messages recorded in window.__posted
const HEAD = `<head><style>${THEME}</style><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__posted = window.__posted || []).push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;

// The page as the extension draws it for a Markdown file's diff, inline
// unless said, with what it posts recorded in window.__posted
async function pageFile(dir, { before = DOC, after = DOC, layout = "inline", name = "page.html", diffOf = "a.md" } = {}) {
	const fake = fakeVscode({ appRoot: path.join(APP, "Contents/Resources/app"), folders: ["/repo"] });
	const { vscode } = fake;
	const child_process = { execFile: (f, a, o, done) => setImmediate(() => done(new Error("no gh here"), "", "")) };
	load(path.join(__dirname, ".."), vscode, { child_process }).activate(fakeContext({ globalState: { layout } }));
	vscode.workspace.registerTextDocumentContentProvider("old", { provideTextDocumentContent: () => before });
	vscode.workspace.registerTextDocumentContentProvider("new", { provideTextDocumentContent: () => after });
	fake.commandResults["markdown.api.render"] = render;
	vscode.window.tabGroups.activeTabGroup.activeTab = {
		label: diffOf,
		input: new vscode.TabInputTextDiff(vscode.Uri.parse(`old:/repo/${diffOf}`), vscode.Uri.parse(`new:/repo/${diffOf}`)),
	};
	await fake.run("markdownDiff.show");
	await settle();
	const media = path.join(APP, "Contents/Resources/app/extensions/markdown-language-features/media");
	const html = fake.panels[0].webview.html
		.replace(/href="[^"]*markdown\.css"/, `href="file://${media}/markdown.css"`)
		.replace(/href="[^"]*highlight\.css"/, `href="file://${media}/highlight.css"`)
		.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
		.replace(/<base [^>]*>/, "")
		.replace(
			"<head>",
			HEAD,
		);
	const file = path.join(dir, name);
	fs.writeFileSync(file, html);
	return file;
}

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-page."));
	let started = Date.now();
	let app;
	let timeout;
	const limit = () => {
		started = Date.now();
		timeout = setTimeout(() => {
			console.log("  KO  the page tests finished within 60 seconds");
			(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
		}, 60000);
	};
	try {
		app = await launch(await pageFile(dir), { locked: limit });
		const { open, resize, page, pointer, press, type, key } = app;
		const wait = (ms = 60) => page(`await new Promise((r) => setTimeout(r, ${ms}));`);
		// A fresh page with the pull request's comments turned on and the
		// people @ suggests
		const fresh = async (threads = []) => {
			await open();
			await page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");
				window.postMessage({ type: "people", people: [{ login: "octo-reviewer", name: "Mona Lovelace" }, { login: "amy", name: "Amy Pond" }] }, "*");`);
			await wait();
		};
		// The pointer over a point of an element, in the window's coordinates
		const hover = async (selector, { x = 0.5, dx = 0, y = 0.5, dy = 0 } = {}) => {
			const box = await page(`const el = ${selector}; el.scrollIntoView({ block: "center" }); const b = el.getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height };`);
			const at = { x: Math.round(box.left + box.width * x + dx), y: Math.round(box.top + box.height * y + dy) };
			// Moved onto the point from just beside it, as a real pointer arrives
			await pointer(at.x - 1, at.y);
			await pointer(at.x, at.y);
			await wait();
			return at;
		};
		// Where the + is and which line it's on, next to that line's number
		const plusBeside = (number) =>
			page(`const add = document.querySelector("#inline .add:not([hidden])[data-line='${number}']") || [...document.querySelectorAll("#inline .add")].find((a) => getComputedStyle(a).display !== "none");
				if (!add || getComputedStyle(add).display === "none") return "hidden";
				const label = [...add.closest(".part").querySelectorAll(":scope > .ln, :scope > .lines")].find((l) => l.textContent === "${number}" && !l.hidden);
				if (!label) return "no number " + add.dataset.line;
				const a = add.getBoundingClientRect(), l = label.getBoundingClientRect();
				return { line: add.dataset.line, level: Math.abs((a.top + a.bottom) / 2 - (l.top + l.bottom) / 2) < 4, right: a.left >= l.right - 2 };`);
		const row = (line) => `[...document.querySelectorAll("#inline .code-line")].find((el) => Number(el.closest(".part").dataset.line) + Number(el.dataset.line) === ${line})`;
		const area = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
		const value = (selector) => page(`return ${area(selector)}.value;`);
		const lastPosted = () => page("return (window.__posted || []).filter((m) => m.type !== 'layout').pop();");

		// Only the lines GitHub takes a comment on, here line 8 of the new side,
		// show the +
		await open();
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, commentable: { left: [], right: [[8, 8]] }, threads: [], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await wait();
		await hover(row(8));
		const onDiff = await plusBeside(8);
		await hover(row(12), { y: 0, dy: 8 });
		check(
			"the + shows on a line GitHub takes a comment on, and not on one outside the diff's lines, nor on a block with none of them",
			[onDiff && onDiff.line, await plusBeside(12), await page(`return document.querySelector("#inline .part[data-line='1']").classList.contains("no-add");`)],
			["8", "hidden", true],
		);

		// The + by the line under the pointer
		await fresh();
		await hover(row(8));
		check("the + sits level with a table row's number, to its right", await plusBeside(8), { line: "8", level: true, right: true });
		// On its first line: the item holds the nested list below that
		await hover(row(12), { y: 0, dy: 8 });
		check("and with a list item's", await plusBeside(12), { line: "12", level: true, right: true });
		await hover(row(13));
		check("and with a nested list item's", await plusBeside(13), { line: "13", level: true, right: true });
		await hover(`${row(15)}.closest(".part")`, { x: 0, dx: 44, y: 0.95 });
		check("the margin beside a list item counts as that item", await plusBeside(15), { line: "15", level: true, right: true });
		await page(`document.querySelector("#inline .part:hover > .add").click();`);
		await hover(`document.querySelector(".new-comment textarea")`);
		check("the + hides while the pointer is on a comment box", await plusBeside(15), "hidden");
		check(
			"a paragraph over two lines of Markdown gets a number for each, on successive rows, in place of a range, ending at the numbers' right edge",
			await page(`const all = [...document.querySelectorAll("#inline .lines, #inline .ln")].filter((l) => l.getClientRects().length);
				const of = (text) => all.find((l) => l.textContent === text);
				if (!of("17") || !of("18")) return all.map((l) => l.textContent).join(" ");
				const [a, b, one] = ["17", "18", "1"].map((t) => of(t).getBoundingClientRect());
				return { range: all.some((l) => l.textContent === "17-18"), nextRow: b.top - a.top > 10 && b.top - a.top < 40, sameRight: Math.abs(b.right - one.right) < 1 && Math.abs(a.right - one.right) < 1 };`),
			{ range: false, nextRow: true, sameRight: true },
		);
		check(
			"the grey bar is one unbroken strip down the page",
			await page(`const inline = document.getElementById("inline"); const bar = getComputedStyle(inline, "::before");
				return bar.content !== "none" && Math.abs(parseFloat(bar.height) - inline.offsetHeight) < 1 && ![...inline.querySelectorAll(".part")].some((p) => getComputedStyle(p, "::before").content !== "none");`),
			true,
		);

		{
			const list = await page(`return document.querySelector('#inline .part li.code-line[data-line="0"]').closest(".part").dataset.row;`);
			await fresh([{ row: Number(list), side: "right", line: 11, html: '<div class="thread" data-id="FIRST">On the first item</div>' }]);
			check(
				"a comment on a list's first item sits in that item, not under the whole list",
				await page(`const t = document.querySelector('#inline .thread[data-id="FIRST"]'); return t.closest("li") && t.closest("li").firstChild.textContent;`),
				"first item",
			);
			await fresh([{ row: 1, side: "left", line: 3, html: '<div class="thread" data-id="OLD">On the old side</div>' }]);
			check(
				"inline, a comment on the old side of a block on both sides shows under that block",
				await page(`const t = document.querySelector('#inline .thread[data-id="OLD"]'); return t && t.closest(".part").dataset.row;`),
				"1",
			);
		}
		{
			await fresh([{ row: "file", side: "right", html: '<div class="thread" data-id="WHOLE">On the whole file</div>' }]);
			check(
				"a comment on the whole file shows once, above both layouts",
				await page(`const t = document.querySelectorAll('.thread[data-id="WHOLE"]'); return [t.length, !!(t[0] && t[0].closest("#file-comments")), getComputedStyle(document.querySelector("#file-comments")).display !== "none"];`),
				[1, true, true],
			);
			await page(`document.querySelector("#file-comments .file-comment").click();`);
			await page(`document.querySelector("#file-comments .new-comment textarea").focus();`);
			await type("About all of it");
			await wait();
			await page(`document.querySelector("#file-comments .new-comment .post:not([data-review])").click();`);
			const sent = await lastPosted();
			check(
				"Comment on file opens a box above the blocks, which posts on the file",
				[sent.type, sent.file, sent.body, sent.review],
				["comment", true, "About all of it", false],
			);
		}
		// A new comment box on a table row
		await fresh();
		await hover(row(8));
		await page(`document.querySelector("#inline .part:hover > .add").click();`);
		check(
			"a table row's comment box opens just under that row",
			await page(`const box = document.querySelector(".new-comment"); const tr = box.closest("tr.line-threads"); return !!tr && tr.previousElementSibling === ${row(8)};`),
			true,
		);
		const NEW = ".new-comment textarea";
		{
			// The box is a code file's: the same title icons, and the same
			// buttons in the same order, each ready before anything is typed.
			// VS Code draws its menu's buttons highest group first. A code
			// file's Preview button is the page's Preview tab.
			const pkg = require("../../test-support/fake-vscode").manifest(require("path").join(__dirname, ".."));
			const titles = Object.fromEntries(pkg.contributes.commands.map((c) => [c.command, c.title]));
			const group = (m) => Number(m.group.split("@")[1]);
			const native = pkg.contributes.menus["comments/commentThread/context"]
				.filter((m) => m.command !== "reviewComments.text.previewReply")
				.filter((m) => !/(^|&& )reviewComments\.reviewing/.test(m.when) && !/!commentThreadIsEmpty/.test(m.when))
				.sort((x, y) => group(y) - group(x))
				.map((m) => titles[m.command]);
			check(
				"a new comment's box has a code file's title icons and buttons, in its order, ready before anything is typed",
				await page(`const box = document.querySelector(".new-comment");
					return [[...box.querySelectorAll(".head button")].map((b) => b.title), [...box.querySelectorAll(".buttons button")].map((b) => [b.textContent, b.disabled])];`),
				[["Refresh", "Collapse All Comments", "Delete"], native.map((label) => [label, false])],
			);
		}
		check(
			"Suggest change types in a suggestion of the row's line as it is, the cursor at its end, and the buttons wake",
			await page(`const box = document.querySelector(".new-comment"); box.querySelector(".suggest").click();
				const a = box.querySelector("textarea"); const line = sourceLines.right[7]; const fence = "\\x60\\x60\\x60";
				return [a.value === fence + "suggestion\\n" + line + "\\n" + fence + "\\n", a.selectionStart === (fence + "suggestion\\n" + line).length, !box.querySelector(".post").disabled, line.startsWith("|")];`),
			[true, true, true, true],
		);
		check(
			"after some text, the suggestion starts on a line of its own",
			await page(`const a = document.querySelector(${JSON.stringify(NEW)}); a.value = "Shorter:"; a.setSelectionRange(8, 8);
				document.querySelector(".new-comment .suggest").click();
				return a.value.split("\\n").slice(0, 2);`),
			["Shorter:", "```suggestion"],
		);
		{
			// Write and Preview: Preview asks for the text rendered with the box's
			// lines, shows it in the box's place, and Write or Suggest Change
			// brings the box back
			await page(`window.__posted = []; document.querySelector(".new-comment .preview-tab").click();`);
			const asked = await page(`return window.__posted.filter((m) => m.type === "preview").pop();`);
			await page(`window.postMessage({ type: "preview", id: ${JSON.stringify(asked && asked.id)}, html: "<p>Rendered</p>" }, "*");`);
			await wait();
			const previewShown = await page(`const box = document.querySelector(".new-comment"); const pane = box.querySelector(".preview");
				return [[...box.querySelectorAll(".write-tabs .tab")].map((t) => t.textContent + (t.classList.contains("on") ? "*" : "")), !pane.hidden && pane.textContent, box.querySelector("textarea").offsetParent === null];`);
			await page(`document.querySelector(".new-comment .suggest").click();`);
			const back = await page(`const box = document.querySelector(".new-comment"); return [box.querySelector(".preview").hidden, box.querySelector(".write-tabs .write").classList.contains("on"), document.activeElement === box.querySelector("textarea")];`);
			check(
				"Preview sends the box's text and lines, shows what comes back in the box's place, and Suggest Change goes back to Write",
				[asked && [asked.body.startsWith("Shorter:\n```suggestion"), asked.start, asked.end], previewShown, back],
				[[true, 8, 8], [["Write", "Preview*"], "Rendered", true], [true, true, true]],
			);
			// The preview is no text box: no border or background, the box's
			// height, and Cmd+click on it is Write with the cursor where it was
			const plain = await page(`const box = document.querySelector(".new-comment"); const a = box.querySelector("textarea");
				const below = () => box.querySelector(".buttons").getBoundingClientRect().top;
				const top = a.getBoundingClientRect().top; const under = below(); a.focus(); a.setSelectionRange(3, 5);
				box.querySelector(".preview-tab").click();
				const pane = box.querySelector(".preview"); const style = getComputedStyle(pane);
				const text = pane.getBoundingClientRect().top + parseFloat(style.paddingTop);
				const looks = [style.borderTopStyle, style.backgroundColor, Math.abs(text - top - 6) < 1 && below() === under];
				pane.dispatchEvent(new MouseEvent("click", { bubbles: true }));
				const plainClick = box.querySelector(".preview-tab").classList.contains("on");
				pane.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
				return [looks, plainClick, box.querySelector(".write").classList.contains("on"), pane.hidden, document.activeElement === a, [a.selectionStart, a.selectionEnd]];`);
			check(
				"Preview has no border or background and the box's height, a click leaves it, and Cmd+click is Write with the cursor where it was",
				plain,
				[["none", "rgba(0, 0, 0, 0)", true], true, true, true, true, [3, 5]],
			);
		}
		await page(`const a = ${area(NEW)}; a.value = ""; a.dispatchEvent(new Event("input", { bubbles: true }));`);
		await page(`${area(NEW)}.focus();`);
		const shortHeight = await page(`return ${area(NEW)}.offsetHeight;`);
		await type("1. one");
		await key("Enter");
		check("Enter after a numbered item starts the next number", await value(NEW), "1. one\n2. ");
		await key("Z", ["meta"]);
		check("Cmd+Z takes the new number back", await value(NEW), "1. one");
		await key("Z", ["meta", "shift"]);
		check("Shift+Cmd+Z puts it back again", await value(NEW), "1. one\n2. ");
		await type("two");
		await key("Enter");
		await key("Enter");
		check("Enter on an empty item ends the list", await value(NEW), "1. one\n2. two\n");
		await type("- [x] done");
		await key("Enter");
		check("Enter after a task item starts an unticked one", await value(NEW), "1. one\n2. two\n- [x] done\n- [ ] ");
		await key("Enter");
		await type("- a");
		await key("Enter");
		check("Enter after a - item starts another", await value(NEW), "1. one\n2. two\n- [x] done\n- a\n- ");
		const kept = await value(NEW);
		const set = (text, at) => page(`const a = ${area(NEW)}; a.focus(); a.value = ${JSON.stringify(text)}; a.setSelectionRange(${at}, ${at});`);
		await set("1. a\n2. b\n3. c", 4);
		await key("Enter");
		await type("x");
		check("Enter part-way through a numbered list renumbers the items after it", await value(NEW), "1. a\n2. x\n3. b\n4. c");
		await key("Z", ["meta"]);
		await key("Z", ["meta"]);
		check("and the Cmd+Z after the typing takes the new item and the renumbering back together", await value(NEW), "1. a\n2. b\n3. c");
		await set("1. a\n   - x\n2. \n3. b\n4. c", 15);
		await key("Enter");
		await type("y");
		check("Enter on an empty item part-way through ends the list and renumbers after it", await value(NEW), "1. a\n   - x\ny\n2. b\n3. c");
		await set("1. a\n2. b\n3. c", 9);
		await key("Tab");
		check("Tab on a numbered item nests it under the one above, starting at 1, and the list it left counts on", await value(NEW), "1. a\n   1. b\n2. c");
		check("the cursor stays at the end of its text", await page(`return ${area(NEW)}.selectionStart;`), 12);
		await key("Enter");
		await type("x");
		check("Enter there goes on at the nested level", await value(NEW), "1. a\n   1. b\n   2. x\n2. c");
		await key("Enter");
		await key("Enter");
		check("Enter on an empty nested item moves it out a level", await value(NEW), "1. a\n   1. b\n   2. x\n2. \n3. c");
		await key("Z", ["meta"]);
		check("and Cmd+Z puts it back", await value(NEW), "1. a\n   1. b\n   2. x\n   3. \n2. c");
		await set("1. a\n   1. b\n   2. x\n2. c", 20);
		await key("Tab", ["shift"]);
		check("Shift+Tab moves it out, numbered on from the item above", await value(NEW), "1. a\n   1. b\n2. x\n3. c");
		await page(`const a = ${area(NEW)}; a.value = "- a\\n- b\\n- c"; a.setSelectionRange(4, 11);`);
		await key("Tab");
		check("Tab with a selection nests every item it touches, keeping their marks", await value(NEW), "- a\n  - b\n  - c");
		await set("plain text", 5);
		await key("Tab");
		check("Tab off a list leaves the text alone", await value(NEW), "plain text");
		await set(kept, kept.length);
		await type("b " + "word ".repeat(60));
		for (let i = 0; i < 8; i++) await key("Enter"), await type("line " + i);
		check(
			"the box grows with what's typed",
			(await page(`return ${area(NEW)}.offsetHeight;`)) > shortHeight + 100,
			true,
		);
		check(
			"the box's coloured copy sits on it exactly and wraps the same",
			await page(`const a = ${area(NEW)}, m = a.parentElement.querySelector(".mirror"); const ab = a.getBoundingClientRect(), mb = m.getBoundingClientRect();
				return ["left", "top", "width", "height"].every((k) => Math.abs(ab[k] - mb[k]) < 1) && Math.abs(a.scrollHeight - m.scrollHeight) < 2;`),
			true,
		);
		await key("Enter", ["meta"]);
		const sent = await lastPosted();
		check("Cmd+Enter in a new comment presses Add Comment", [sent.type, !!sent.review, sent.line], ["comment", false, 8]);
		check(
			"and the button shows it's sending",
			await page(`const b = document.querySelector(".new-comment .post:not([data-review])"); return [b.disabled, /…/.test(b.textContent), ${area(NEW)}.readOnly];`),
			[true, true, true],
		);
		await page(`window.postMessage({ type: "done", request: ${JSON.stringify(sent.request)}, error: "GitHub said no" }, "*");`);
		await wait();
		check(
			"a refusal shows GitHub's message, keeps the text and lets it be sent again",
			await page(`const box = document.querySelector(".new-comment"); const b = box.querySelector(".post:not([data-review])");
				return [(box.querySelector(".send-error") || {}).textContent, b.disabled, ${area(NEW)}.value.startsWith("1. one")];`),
			["GitHub said no", false, true],
		);
		{
			// GitHub takes no comment on its own from you while your review is
			// pending, so a new comment's box offers only Add Review Comment then
			const buttons = () => page(`return [...document.querySelectorAll(".new-comment .post")].filter((b) => getComputedStyle(b).display !== "none").map((b) => (b.dataset.review ? "review" : "single"));`);
			const before = await buttons();
			await page(`document.body.classList.add("reviewing");`);
			const reviewing = await buttons();
			await page(`document.body.classList.remove("reviewing");`);
			check("a new comment's box offers Start Review and Add Comment, and only the review's button while your review is pending", [before, reviewing], [["review", "single"], ["review"]]);
		}

		// @ suggestions
		await page(`${area(NEW)}.focus(); ${area(NEW)}.select();`);
		await type("hi @lovel");
		check(
			"@ suggests people by name",
			await page(`const m = document.getElementById("mentions"); return m.hidden ? [] : [...m.querySelectorAll("[data-login]")].map((r) => r.dataset.login);`),
			["octo-reviewer"],
		);
		await key("Enter");
		check("Enter puts in their login", await value(NEW), "hi @octo-reviewer ");
		await type("and @octo");
		check(
			"and by login",
			await page(`return [...document.querySelectorAll("#mentions [data-login]")].map((r) => r.dataset.login);`),
			["octo-reviewer"],
		);

		// A pasted image
		await page(`const a = ${area(NEW)}; a.focus(); a.select(); const dt = new DataTransfer();
			dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }));
			a.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));`);
		await wait(150);
		const upload = await page("return (window.__posted || []).filter((m) => m.type === 'upload').pop();");
		check("a pasted image holds its place while it uploads", await value(NEW), "![Uploading shot.png…]()");
		await page(`window.postMessage({ type: "uploaded", id: ${JSON.stringify(upload && upload.id)}, request: ${JSON.stringify(upload && upload.request)}, markdown: "![shot.png](https://github.com/user-attachments/assets/abc)" }, "*");`);
		await wait();
		check("and its link takes that place", await value(NEW), "![shot.png](https://github.com/user-attachments/assets/abc)");
		// Attach File picks a file from the disk, which uploads as a pasted one
		// does; the picker is stood in for, as the test can't answer it
		{
			await page(`const a = ${area(NEW)}; a.value = ""; a.dispatchEvent(new Event("input", { bubbles: true }));
				window.__picked = 0;
				const click = HTMLInputElement.prototype.click;
				HTMLInputElement.prototype.click = function () {
					if (this.type !== "file") return click.call(this);
					window.__picked++;
					const dt = new DataTransfer();
					dt.items.add(new File(["notes"], "notes.txt", { type: "text/plain" }));
					this.files = dt.files;
					this.dispatchEvent(new Event("change"));
				};
				document.querySelector(".new-comment .attach").click();
				HTMLInputElement.prototype.click = click;`);
			await wait(150);
			const attached = await page("return (window.__posted || []).filter((m) => m.type === 'upload').pop();");
			check(
				"Attach File opens a file picker, and the picked file uploads into the box as a pasted one does",
				[await page("return window.__picked;"), attached && [attached.name, attached.mime], await value(NEW)],
				[1, ["notes.txt", "text/plain"], "![Uploading notes.txt…]()"],
			);
		}

		// A reply box's Start Review sends the reply as the first comment of a
		// new review, and shows only while no review is pending
		{
			const at = await page(`const p = ${row(3)}.closest(".part"); return { row: Number(p.dataset.row), side: p.dataset.commentSide };`);
			const html = threadHtml({ id: "T5", resolved: false, comments: [{ id: "C5", author: "amy", body: "First", at: new Date().toISOString(), reactions: [] }] }, ["<p>First</p>"], Date.now(), { login: "kim" });
			await fresh([{ ...at, html }]);
			const START = JSON.stringify("#inline .thread .reply-box .start-review");
			await page(`${area("#inline .thread .reply-box textarea")}.focus();`);
			await wait();
			await type("Starting here");
			const shown = await page(`return getComputedStyle(document.querySelector(${START})).display !== "none";`);
			await page(`document.querySelector(${START}).click();`);
			const sent = await lastPosted();
			await page(`document.body.classList.add("reviewing");`);
			const hidden = await page(`return getComputedStyle(document.querySelector(${START})).display === "none";`);
			await page(`document.body.classList.remove("reviewing");`);
			check(
				"a reply box's Start Review sends the reply into a new review, and isn't offered while one is pending",
				[shown, sent && [sent.type, sent.thread, sent.body, sent.review], hidden],
				[true, ["reply", "T5", "Starting here", true], true],
			);
		}
		// Under an open thread, Resolve Conversation while the reply box is
		// empty and Reply and Resolve once it has text; while a review is
		// pending, Reply reads Add Review Comment. Collapse All folds every
		// thread, and an edit's buttons are Cancel then Save
		{
			const at = await page(`const p = ${row(3)}.closest(".part"); return { row: Number(p.dataset.row), side: p.dataset.commentSide };`);
			const html = threadHtml({ id: "T7", resolved: false, comments: [{ id: "C7", author: "kim", body: "Mine", at: new Date().toISOString(), canEdit: true, reactions: [] }] }, ["<p>Mine</p>"], Date.now(), { login: "kim" });
			await fresh([{ ...at, html }]);
			const shown = () =>
				page(`return [...document.querySelectorAll("#inline .thread .reply-buttons button")].filter((b) => getComputedStyle(b).display !== "none").map((b) => b.innerText.trim());`);
			await page(`${area("#inline .thread .reply-box textarea")}.focus();`);
			await wait();
			const empty = await shown();
			await type("Done, thanks");
			const typed = await shown();
			await page(`document.body.classList.add("reviewing");`);
			const reviewing = await shown();
			await page(`document.body.classList.remove("reviewing");`);
			await page(`document.querySelector("#inline .thread .reply-resolve").click();`);
			const sent = await lastPosted();
			check(
				"a reply box offers Resolve Conversation while empty and Reply and Resolve with text, which sends the reply to be resolved after",
				[empty, typed, reviewing, sent && [sent.type, sent.thread, sent.body, sent.resolve]],
				[
					["Attach File…", "Resolve Conversation", "Start Review", "Reply"],
					["Attach File…", "Reply and Resolve", "Start Review", "Reply"],
					["Attach File…", "Reply and Resolve", "Add Review Comment"],
					["reply", "T7", "Done, thanks", true],
				],
			);
			await page(`window.postMessage({ type: "done", request: ${JSON.stringify(sent && sent.request)}, restore: true }, "*");`);
			await wait();
			await page(`document.querySelector('#inline .comment[data-id="C7"] .edit').click();`);
			const edit = await page(`return [...document.querySelectorAll('#inline .comment[data-id="C7"] .edit-buttons button')].map((b) => b.textContent);`);
			await page(`document.querySelector('#inline .comment[data-id="C7"] .cancel-edit').click();`);
			await page(`document.querySelector("#inline .thread .collapse-all").click();`);
			check(
				"an edit offers Cancel then Save, and Collapse All Comments folds every thread, as on a code file",
				[edit, await page(`return [...document.querySelectorAll(".thread")].every((t) => t.classList.contains("collapsed"));`)],
				[["Cancel", "Save"], true],
			);
			await page(`document.querySelectorAll(".thread").forEach((t) => t.querySelector(".collapse").click());`);
		}
		// Finish Review and Discard Review in a thread's title ask the
		// extension, which offers the choices Finish Review offers everywhere;
		// the page draws no review bar of its own
		{
			const was = await page(`const was = document.body.className; document.body.classList.add("comments", "reviewing"); return was;`);
			await page(`document.querySelector("#inline .thread .thread-head .submit-review").click();`);
			const submit = await lastPosted();
			await page(`window.postMessage({ type: "done", request: ${JSON.stringify(submit && submit.request)}, restore: true }, "*");`);
			await wait();
			await page(`document.querySelector("#inline .thread .thread-head .discard-review").click();`);
			const discard = await lastPosted();
			await page(`window.postMessage({ type: "done", request: ${JSON.stringify(discard && discard.request)}, restore: true }, "*");`);
			await wait();
			check(
				"a thread's Finish Review asks the extension to finish your review and Discard Review to discard it, and there's no review bar on the page",
				[submit && submit.type, discard && discard.type, await page(`return !!document.getElementById("review");`)],
				["finishReview", "discard", false],
			);
			await page(`document.body.className = ${JSON.stringify(was)};`);
		}
		// A comment with focus takes e, d and c, as a code file's box does: Edit
		// and Delete on your own, Copy link on any; typed in a box they're text
		{
			const at = await page(`const p = ${row(3)}.closest(".part"); return { row: Number(p.dataset.row), side: p.dataset.commentSide };`);
			const comment = (id, own) => ({ id, author: own ? "kim" : "amy", body: "Words of " + id, at: new Date().toISOString(), canEdit: own, canDelete: own, url: "https://github.com/o/r/pull/1#" + id, reactions: [] });
			const html = threadHtml({ id: "T6", resolved: false, comments: [comment("C61", true), comment("C62", false)] }, ["<p>mine</p>", "<p>theirs</p>"], Date.now(), { login: "kim" });
			await fresh([{ ...at, html }]);
			const C = (id) => `document.querySelector('#inline .comment[data-id="${id}"]')`;
			const posted = () => page(`return window.__posted.filter((m) => ["delete", "copyLink"].includes(m.type)).map((m) => m.type + ":" + (m.comment || m.url));`);
			await page(`${C("C62")}.focus();`);
			const ring = await page(`const s = getComputedStyle(${C("C62")}); return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;`);
			await key("e");
			await key("d");
			await key("c");
			const onTheirs = [await page(`return !!${C("C62")}.querySelector(".body textarea");`), await posted()];
			await page(`${C("C61")}.focus();`);
			await key("e");
			const editing = await page(`const a = ${C("C61")}.querySelector(".body textarea"); return !!a && document.activeElement === a && a.value;`);
			await page(`const a = ${C("C61")}.querySelector(".body textarea"); a.setSelectionRange(a.value.length, a.value.length);`);
			await key("d");
			await type("d");
			const typed = await page(`return ${C("C61")}.querySelector(".body textarea").value;`);
			await page(`${C("C61")}.querySelector(".cancel-edit").click(); ${C("C61")}.focus();`);
			await key("d");
			check(
				"a focused comment shows a ring; c copies anyone's link, d and e act only on your own, and typed in a box they stay text",
				[ring, onTheirs, await posted(), editing, typed],
				[true, [false, ["copyLink:https://github.com/o/r/pull/1#C62"]], ["copyLink:https://github.com/o/r/pull/1#C62", "delete:C61"], "Words of C61", "Words of C61d"],
			);
			await page(`window.__posted.filter((m) => m.type === "delete").forEach((m) => window.postMessage({ type: "done", request: m.request, restore: true }, "*"));`);
			await wait();
		}

		// A thread: reply, edit, and a reload keeping what was being written
		const part = await page(`const p = ${row(3)}.closest(".part"); return { row: Number(p.dataset.row), side: p.dataset.commentSide };`);
		const thread = {
			row: part.row,
			side: part.side,
			html: threadHtml(
				{
					id: "T1",
					resolved: false,
					comments: [{ id: "C1", author: "amy", body: "First", at: new Date().toISOString(), canEdit: true, canDelete: true, reactions: [] }],
				},
				["<p>First</p>"],
				Date.now(),
				{ login: "amy" },
			),
		};
		await fresh([thread]);
		// Each thread is in both layouts' copies of the page; the inline one shows
		const REPLY = "#inline .thread .reply-box textarea";
		await page(`${area(REPLY)}.focus();`);
		await wait();
		await type("A reply " + "that runs long ".repeat(30));
		check(
			"an opened reply box's coloured copy sits on it exactly and wraps the same",
			await page(`const a = ${area(REPLY)}, m = a.parentElement.querySelector(".mirror"); const ab = a.getBoundingClientRect(), mb = m.getBoundingClientRect();
				return ["left", "top", "width", "height"].every((k) => Math.abs(ab[k] - mb[k]) < 1) && Math.abs(a.scrollHeight - m.scrollHeight) < 2;`),
			true,
		);
		await key("Enter", ["meta"]);
		const reply = await lastPosted();
		check("Cmd+Enter in a reply presses Reply", [reply.type, reply.thread], ["reply", "T1"]);
		check(
			"Reply shows it's sending",
			await page(`const b = document.querySelector("#inline .thread .reply"); return [b.disabled, b.textContent.includes("Replying"), ${area(REPLY)}.readOnly];`),
			[true, true, true],
		);
		await page(`window.postMessage({ type: "done", request: ${JSON.stringify(reply.request)}, error: "Not now" }, "*");`);
		await wait();
		check(
			"a refused reply shows why and keeps the text",
			await page(`return [(document.querySelector("#inline .thread .send-error") || {}).textContent, ${area(REPLY)}.value.startsWith("A reply")];`),
			["Not now", true],
		);
		await page(`${area(REPLY)}.focus();`);
		await key("Enter", ["meta"]);
		const again = await lastPosted();
		await page(`window.postMessage({ type: "done", request: ${JSON.stringify(again.request)} }, "*"); window.postMessage({ type: "reloadFailed", error: "Done on GitHub, but the comments couldn't load again: rate limited. Refresh to see them." }, "*");`);
		await wait();
		check(
			"a reply GitHub took whose threads can't load again gives its button back, clears what was sent and says to refresh",
			await page(`const b = document.querySelector("#inline .thread .reply"); return [b.disabled, b.classList.contains("busy"), ${area(REPLY)}.value, [...document.querySelectorAll("#inline .thread .send-error")].pop().textContent.endsWith("Refresh to see them.")];`),
			[false, false, "", true],
		);
		await page(`${area(REPLY)}.focus();`);
		await type("A reply, unsent");
		await page(`document.querySelector("#inline .thread .comment .edit").click();`);
		const EDIT = "#inline .thread .comment .body textarea";
		await page(`${area(EDIT)}.focus(); ${area(EDIT)}.select();`);
		await type("First, edited");
		await key("Enter", ["meta"]);
		const saved = await lastPosted();
		check("Cmd+Enter in an edit presses Save", [saved.type, saved.comment, saved.body], ["edit", "C1", "First, edited"]);
		check(
			"Save shows it's sending",
			await page(`const b = document.querySelector("#inline .thread .comment .save"); return [b.disabled, b.classList.contains("busy"), ${area(EDIT)}.readOnly];`),
			[true, true, true],
		);
		await page(`window.postMessage({ type: "done", request: ${JSON.stringify(saved.request)}, error: "Try again" }, "*");`);
		await wait();
		await hover(row(8));
		await page(`document.querySelector("#inline .part:hover > .add").click(); ${area(NEW)}.focus();`);
		await type("an unsent comment");
		await page(`${area(REPLY)}.focus();`);
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify([thread])}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await wait(100);
		check(
			"loading the threads again keeps an unsent comment, reply and edit, and the box you were in",
			await page(`return [(${area(NEW)} || {}).value, (${area(REPLY)} || {}).value.startsWith("A reply"), (${area(EDIT)} || {}).value, document.activeElement === ${area(REPLY)}];`),
			["an unsent comment", true, "First, edited", true],
		);
		{
			// The file changes: the page is drawn again from new HTML, keeping only
			// its saved state
			const kept = await page(`return window.__state;`);
			await open();
			await page(`window.__state = ${JSON.stringify(kept)};
				window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify([thread])}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
			await wait(100);
			check(
				"a page drawn again for a change to the file puts back the unsent comment, reply and edit",
				await page(`return [(${area(NEW)} || {}).value, ((${area(REPLY)} || {}).value || "").startsWith("A reply"), (${area(EDIT)} || {}).value, !document.querySelector("#inline .new-comment .post").disabled];`),
				["an unsent comment", true, "First, edited", true],
			);
		}
		// Saved and sent: the edit box closes on the saved text, and the reply
		// box empties, once the threads are drawn again
		await page(`${area(EDIT)}.focus();`);
		await key("Enter", ["meta"]);
		const edited = await lastPosted();
		await page(`${area(REPLY)}.focus();`);
		await key("Enter", ["meta"]);
		const replied = await lastPosted();
		const replies = () => page(`return window.__posted.filter((m) => m.type === "reply").length;`);
		const repliesSent = await replies();
		await key("Enter", ["meta"]);
		check("Cmd+Enter again while a reply is sending sends nothing more", await replies(), repliesSent);
		await page(`window.postMessage({ type: "done", request: ${JSON.stringify(replied.request)} }, "*");`);
		await wait();
		await page(`${area(REPLY)}.focus();`);
		await key("Enter", ["meta"]);
		check(
			"nor once GitHub took it, before the threads are drawn again: its button stays busy",
			[await replies(), await page(`const b = document.querySelector("#inline .thread .reply"); return [b.disabled, b.classList.contains("busy")];`)],
			[repliesSent, [true, true]],
		);
		const after = {
			...thread,
			html: threadHtml(
				{
					id: "T1",
					resolved: false,
					comments: [
						{ id: "C1", author: "amy", body: "First, edited", at: new Date().toISOString(), canEdit: true, canDelete: true, reactions: [] },
						{ id: "C2", author: "amy", body: "A reply", at: new Date().toISOString(), canEdit: true, canDelete: true, reactions: [] },
					],
				},
				["<p>First, edited</p>", "<p>A reply</p>"],
				Date.now(),
				{ login: "amy" },
			),
		};
		await page(`window.postMessage({ type: "done", request: ${JSON.stringify(edited.request)} }, "*");
			window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify([after])}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await wait(100);
		check(
			"a saved edit closes its box and shows the saved text, and a sent reply leaves its box empty",
			await page(`return [!!${area(EDIT)}, document.querySelector("#inline .comment .body").textContent.trim(), (${area(REPLY)} || {}).value];`),
			[false, "First, edited", ""],
		);
		{
			// The threads sent again while you type a reply: the same thread a few
			// minutes on, and another thread changed
			const at = new Date().toISOString();
			const comment = (id, author, body) => ({ id, author, body, at, canEdit: true, canDelete: true, reactions: [] });
			const t1 = (now, extra = []) => {
				const comments = [comment("C1", "amy", "First, edited"), comment("C2", "amy", "A reply"), ...extra];
				return { ...thread, html: threadHtml({ id: "T1", resolved: false, comments }, comments.map((c) => "<p>" + c.body + "</p>"), now, { login: "amy" }) };
			};
			const t2 = (body) => ({ ...thread, html: threadHtml({ id: "T2", resolved: false, comments: [comment("D1", "bob", body)] }, ["<p>" + body + "</p>"], Date.now(), { login: "amy" }) });
			const send = (threads) =>
				page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
			const T1 = `document.querySelector("#inline .thread[data-id='T1']")`;
			await send([t1(Date.now()), t2("Other")]);
			await wait(100);
			await page(`${area(REPLY)}.focus();`);
			await type("half a reply");
			await page(`${area(REPLY)}.setSelectionRange(4, 4); ${T1}.__same = true; window.scrollTo(0, 40); window.__y = scrollY;`);
			await send([t1(Date.now() + 5 * 60000), t2("Other, changed")]);
			await wait(100);
			check(
				"threads sent again while you type keep your thread, its text, cursor and focus and the scroll, and update another thread",
				await page(`const a = ${area(REPLY)}; return [!!${T1}.__same, document.activeElement === a, a.value, a.selectionStart, scrollY === window.__y,
					document.querySelector("#inline .thread[data-id='T2'] .comment .body").textContent.trim()];`),
				[true, true, "half a reply", 4, true, "Other, changed"],
			);
			check("and your thread's times are brought up to date", await page(`return ${T1}.querySelector(".when").textContent;`), "5 minutes ago");
			await send([t1(Date.now(), [comment("C3", "bob", "Late")]), t2("Other, changed")]);
			await wait(100);
			check("a new comment on the thread you're writing in waits", await page(`return ${T1}.querySelectorAll(".comment").length;`), 2);
			await page(`const a = ${area(REPLY)}; a.value = ""; a.dispatchEvent(new Event("input", { bubbles: true })); a.blur();`);
			await wait(100);
			check("and shows once its box is left empty", await page(`return ${T1}.querySelectorAll(".comment").length;`), 3);
			await send([t1(Date.now(), [comment("C3", "bob", "Late")])]);
			await wait(100);
			check("a thread no longer sent goes", await page(`return !!document.querySelector("#inline .thread[data-id='T2']");`), false);
		}

		// A narrow window: side by side would leave a few letters a line
		const wide = "| " + Array.from({ length: 8 }, (_, i) => "column number " + i).join(" | ") + " |";
		const table = [wide, "|" + "---|".repeat(8), wide.replace(/column/g, "cell")].join("\n");
		const sides = await pageFile(dir, {
			before: "# Narrow\n\nSome old words here.\n\n" + table,
			after: "# Narrow\n\nSome new words here.\n\n" + table,
			layout: "sides",
			name: "sides.html",
		});
		await open(sides);
		await wait();
		const shape = () =>
			page(`return { layout: document.body.classList.contains("inline") ? "inline" : "sides", sideways: document.documentElement.scrollWidth > innerWidth + 1, saved: (window.__posted || []).filter((m) => m.type === "layout").length };`);
		check("a wide window shows side by side as chosen", await shape(), { layout: "sides", sideways: false, saved: 0 });
		await resize(375, 800);
		await wait(150);
		check("below 700px it shows inline, with nothing past the window's edge, and saves no new choice", await shape(), {
			layout: "inline",
			sideways: false,
			saved: 0,
		});
		check(
			"a table wider than its block scrolls inside it",
			await page(`const t = document.querySelector("#inline .part table"); const p = t.closest(".part").getBoundingClientRect(), b = t.getBoundingClientRect();
				return { scrolls: t.scrollWidth > t.clientWidth, inside: b.right <= p.right + 1 };`),
			{ scrolls: true, inside: true },
		);
		await resize(1000, 900);
		await wait(150);
		check("wider again, side by side comes back", (await shape()).layout, "sides");

		// A table row with a few added words in one cell
		const tableRow = (last) => "| " + Array.from({ length: 7 }, (_, i) => "column number " + i).join(" | ") + " | " + last + " |";
		const header = tableRow("last") + "\n" + "|" + "---|".repeat(8);
		const words = await pageFile(dir, {
			before: "# Words\n\n" + header + "\n" + tableRow("the component that sends it"),
			after: "# Words\n\n" + header + "\n" + tableRow("the component that sends it, and each one like it"),
			layout: "sides",
			name: "words.html",
		});
		await open(words);
		await wait();
		check(
			"a row changed in a few words marks only those words, in the cell they're in",
			await page(`const r = document.querySelector('#sides .part[data-side="right"] tr.row-changed');
				const l = document.querySelector('#sides .part[data-side="left"] tr.row-changed');
				return { rows: [!!l, !!r], marked: r && [...r.children].map((c) => c.querySelectorAll("ins, del").length),
					words: r && [...r.querySelectorAll("ins")].map((i) => i.textContent).join(" "), oldMarks: l && l.querySelectorAll("ins, del").length,
					wholeRow: document.querySelectorAll("#sides tr.removed, #sides tr.added").length };`),
			{ rows: [true, true], marked: [0, 0, 0, 0, 0, 0, 0, 1], words: "it, and each one like", oldMarks: 0, wholeRow: 0 },
		);
		check(
			"scrolling one side's table sideways scrolls the other's",
			await page(`const t = (s) => document.querySelector('#sides .part[data-side="' + s + '"] table');
				t("left").scrollLeft = 150;
				await new Promise((r) => setTimeout(r, 150));
				const first = t("right").scrollLeft;
				t("right").scrollLeft = 60;
				await new Promise((r) => setTimeout(r, 150));
				return [first, t("left").scrollLeft];`),
			[150, 60],
		);

		// The scroll bar's marks: one per stretch of changed text and side
		const steps = Array.from({ length: 40 }, (_, i) => (i + 1) + ". step " + (i + 1) + " stays as it was").join("\n");
		const marked = await pageFile(dir, {
			before: "# Marks\n\n" + steps,
			after: "# Marks\n\n## Added section\n\nA new paragraph.\n\n" + steps.replace("step 40 stays", "step 40 now changes"),
			layout: "inline",
			name: "marks.html",
		});
		await open(marked);
		await wait();
		const marks = () =>
			page(`return [...document.querySelectorAll("#ruler .mark.right")].map((m) => parseFloat(m.style.height));`);
		const far = await marks();
		check(
			"an added section and one changed word far below it get two short marks, not one long one",
			[far.length, far.every((h) => h < 20)],
			[2, true],
		);
		const near = await pageFile(dir, {
			before: "# Marks\n\nOne old.\n\nTwo old.",
			after: "# Marks\n\nOne new.\n\nTwo new.",
			layout: "inline",
			name: "near.html",
		});
		await open(near);
		await wait();
		check("changes less than a line apart join into one mark", (await marks()).length, 1);

		// Stepping through changes: each highlighted block, list item and table
		// row on its own, however close together
		const each = await pageFile(dir, {
			before: "# Steps\n\nOne old.\n\nTwo old.\n\n- first item old\n- second item stays\n- third item old\n\n| a | b |\n| - | - |\n| one | old |\n| two | old |\n",
			after: "# Steps\n\nOne new.\n\nTwo new.\n\n- first item new\n- second item stays\n- third item new\n\n| a | b |\n| - | - |\n| one | new |\n| two | new |\n",
			layout: "inline",
			name: "each.html",
		});
		await open(each);
		await wait();
		const step = (...moves) =>
			page(`const scroll = Element.prototype.scrollIntoView;
				Element.prototype.scrollIntoView = function (o) { window.__scrolledTo = this; return scroll.call(this, o); };
				for (const type of ${JSON.stringify(moves)}) window.postMessage({ type }, "*");
				await new Promise((r) => setTimeout(r, 100));
				Element.prototype.scrollIntoView = scroll;
				const m = window.__posted.filter((p) => p.type === "change").pop();
				const own = window.__scrolledTo.cloneNode(true); own.querySelectorAll(".lines, .add, .ln, .threads").forEach((el) => el.remove());
				return [m.current, m.total, own.textContent.trim().replace(/\\s+/g, " ")];`);
		check("each highlighted paragraph, list item and table row counts as a change", await step("previous"), [6, 6, "twooldnew"]);
		check("and the first is the first paragraph", await step("next"), [1, 6, "One old.new."]);
		check("and the next is the paragraph right below, not the next group", await step("next"), [2, 6, "Two old.new."]);
		check("and a list's changed items are stepped to one by one, skipping the one that stays", await step("next", "next"), [4, 6, "third item oldnew"]);
		await page(`window.postMessage({ type: "toggleLayout" }, "*"); await new Promise((r) => setTimeout(r, 300));`);
		check(
			"side by side, the two sides' copies of a change count once",
			await page(`return window.__posted.filter((p) => p.type === "change").pop().total;`),
			6,
		);

		// Colours that are see-through, as the themes' are, never stack
		const stacked = await pageFile(dir, {
			before: "# Terms\n\nA widget is a small part of the page, drawn on its own and reused often.\n\nThis stays.\n\n- the first item stays here\n- the second item stays here\n- the third item stays here\n",
			after: "# Terms\n\nSee the glossary.\n\nThis stays.\n\n- the first item stays here\n- a new item\n- the second item stays here\n- the third item stays here\n",
			layout: "sides",
			name: "stacked.html",
		});
		await open(stacked);
		await wait();
		check(
			"a replaced block's shorter side has no diff colour under its hatching, and its text's colour hides the hatching",
			await page(`const cell = document.querySelector("#sides .part.added.paired"); const fill = cell && getComputedStyle(cell.querySelector(".fill"));
				return cell && [getComputedStyle(cell).backgroundColor, fill.backgroundColor, /gradient/.test(fill.backgroundImage)];`),
			["rgba(0, 0, 0, 0)", "rgb(31, 31, 31)", true],
		);
		check(
			"an added list item is one block, its bullet coloured by a shadow and its words not coloured again",
			await page(`const li = document.querySelector("#sides li.item-added"); const ins = li && li.querySelector("ins");
				return li && [getComputedStyle(li).boxShadow !== "none", ins && getComputedStyle(ins).backgroundColor, getComputedStyle(li, "::after").content];`),
			[true, "rgba(0, 0, 0, 0)", "none"],
		);
		const rows = await pageFile(dir, {
			before: "# Rows\n\n| Name | Size |\n|---|---|\n| first | one |\n| gone | two |\n",
			after: "# Rows\n\n| Name | Size |\n|---|---|\n| first | one |\n| `new` | three |\n",
			layout: "inline",
			name: "rows.html",
		});
		await open(rows);
		await wait();
		const tint = (selector) =>
			page(`const tr = document.querySelector("#inline ${selector}"); if (!tr) return null;
				const cell = tr.querySelector("td"); const part = tr.closest(".part");
				const marks = [...tr.querySelectorAll("ins, del, code")].map((m) => getComputedStyle(m).backgroundColor);
				return [getComputedStyle(tr).backgroundColor, getComputedStyle(cell).backgroundColor !== "rgba(0, 0, 0, 0)", part && getComputedStyle(part).backgroundColor, [...new Set(marks)].filter((c) => c !== "rgba(0, 0, 0, 0)")];`);
		check(
			"an added table row is coloured once, on its cells, with no colour again on its words or its block",
			await tint("tr.added"),
			["rgba(0, 0, 0, 0)", true, "rgba(0, 0, 0, 0)", []],
		);
		check(
			"a removed table row is coloured once, on its cells, with no colour again on its words or its block",
			await tint("tr.removed"),
			["rgba(0, 0, 0, 0)", true, "rgba(0, 0, 0, 0)", []],
		);

		// A pull request's file at an old commit, from an outdated comment
		const outdatedFile = path.join(dir, "outdated.html");
		const block = { kind: "same", inline: "<p>Text</p>", left: "<p>Text</p>", right: "<p>Text</p>", before: { start: 1, end: 1 }, after: { start: 1, end: 1 } };
		fs.writeFileSync(
			outdatedFile,
			pageHtml({ css: () => "", title: "a.md", rows: [block], layout: "inline", outdated: "e6638b3" })
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(outdatedFile);
		await wait();
		check(
			"a file at an old commit says so in an amber bar, solid over the editor's background",
			await page(`const bar = document.querySelector("#outdated"); const bg = bar && getComputedStyle(bar).backgroundColor;
				return bar && [bar.textContent.trim(), /^rgb\\(/.test(bg) || /^color\\(srgb [^/]*\\)$/.test(bg), bg !== getComputedStyle(document.body).backgroundColor];`),
			["Outdated - showing commit e6638b3, not the latest. Open latest", true, true],
		);
		await hover('document.querySelector("#outdated .latest")');
		await page(`document.querySelector("#outdated .latest").click();`);
		check("its Open latest button asks for the file as it is now", await lastPosted(), { type: "openLatest" });

		// A long file at an old commit, scrolled to its end as a comment near
		// the bottom would be: the bar stays at the top, and the pinned
		// headings sit under it rather than over it
		const longOutdated = path.join(dir, "long-outdated.html");
		const longRows = Array.from({ length: 80 }, (_, i) => {
			const html = i % 10 === 0 ? `<h2>Part ${i / 10}</h2>` : `<p>Line ${i}</p>`;
			return { kind: "same", inline: html, left: html, right: html, before: { start: i + 1, end: i + 1 }, after: { start: i + 1, end: i + 1 } };
		});
		fs.writeFileSync(
			longOutdated,
			pageHtml({ css: () => "", title: "a.md", rows: longRows, layout: "inline", outdated: "e6638b3" })
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(longOutdated);
		await wait();
		await page(`scrollTo(0, document.documentElement.scrollHeight); return true;`);
		await wait();
		check(
			"a long file at an old commit keeps its Outdated bar at the top once scrolled to the end, with the pinned headings below it",
			await page(`const bar = document.querySelector("#outdated").getBoundingClientRect();
				const sticky = document.querySelector("#sticky");
				const heads = sticky.getBoundingClientRect();
				return [scrollY > 0, Math.round(bar.top), bar.bottom > 0, !sticky.classList.contains("none"), heads.top >= bar.bottom - 1];`),
			[true, 0, true, true, true],
		);

		// Comment on file stays at hand once its button scrolls away: a copy
		// at the right of the pinned headings, under the Outdated bar and left
		// of the find box, that takes the page back up to the file's box
		const fileCopy = `const copy = document.querySelector("#sticky .file-comment").getBoundingClientRect();
			const shown = getComputedStyle(document.querySelector("#sticky .file-comment")).display !== "none";`;
		const allThreads = `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: [], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
		await page(allThreads);
		await wait();
		await page(`scrollTo(0, document.documentElement.scrollHeight); return true;`);
		await wait();
		check(
			"scrolled down an old commit, Comment on file shows in the pinned headings, below the Outdated bar",
			await page(`${fileCopy}
				const bar = document.querySelector("#outdated").getBoundingClientRect();
				return [shown, copy.top >= bar.bottom - 1, copy.right <= innerWidth];`),
			[true, true, true],
		);
		await page(`document.querySelector("#find").hidden = false; return true;`);
		await wait();
		check(
			"with the find box open, the pinned Comment on file sits beside it, not under it",
			await page(`${fileCopy}
				const find = document.querySelector("#find").getBoundingClientRect();
				return [shown, copy.right <= find.left || copy.top >= find.bottom];`),
			[true, true],
		);
		await page(`document.querySelector("#find").hidden = true; return true;`);
		await page(`document.querySelector("#sticky .file-comment").click(); return true;`);
		await wait();
		check(
			"the pinned Comment on file opens the file's box above the blocks and scrolls back up to it",
			await page(`const box = document.querySelector("#file-comments .new-comment");
				const r = box && box.getBoundingClientRect();
				return [!!box, !!r && r.top >= 0 && r.top < innerHeight, document.activeElement === box.querySelector("textarea")];`),
			[true, true, true],
		);
		await page(`scrollTo(0, 0); return true;`);
		await wait();
		check(
			"at the top of the page, where its own button shows, the pinned copy is gone",
			await page(`${fileCopy} return shown;`),
			false,
		);
		const longPlain = path.join(dir, "long-plain.html");
		fs.writeFileSync(
			longPlain,
			pageHtml({ css: () => "", title: "a.md", rows: longRows, layout: "inline" })
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(longPlain);
		await wait();
		await page(allThreads);
		await page(`scrollTo(0, document.documentElement.scrollHeight); return true;`);
		await wait();
		check(
			"scrolled down a file at its latest commit, Comment on file shows in the pinned headings at the top",
			await page(`${fileCopy} return [shown, copy.top >= 0, copy.top < 40];`),
			[true, true, true],
		);
		await page(`document.querySelector("#find").hidden = false; return true;`);
		await wait();
		check(
			"with the find box open over the pinned headings, Comment on file moves to its left",
			await page(`${fileCopy}
				const find = document.querySelector("#find").getBoundingClientRect();
				return [shown, copy.right <= find.left];`),
			[true, true],
		);
		await page(`document.querySelector("#find").hidden = true; return true;`);

		// A loose list as VS Code's preview renders it: each item's paragraphs
		// and quote marked with their own lines, a wrapped line with none
		const loose =
			'<ul class="code-line" data-line="0"><li class="code-line" data-line="0"><p class="code-line" data-line="0">item one\nwrapped line</p><p class="code-line" data-line="3">Second paragraph.</p><blockquote class="code-line" data-line="5"><p class="code-line" data-line="5">quoted</p></blockquote></li><li class="code-line" data-line="7"><p class="code-line" data-line="7">item two</p></li></ul>';
		const looseFile = path.join(dir, "loose.html");
		fs.writeFileSync(
			looseFile,
			pageHtml({ css: () => "", title: "a.md", rows: [{ kind: "same", inline: loose, left: loose, right: loose, before: { start: 1, end: 8 }, after: { start: 1, end: 8 } }], layout: "inline" })
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(looseFile);
		const on = (id, line) => ({ row: 0, side: "right", line, html: `<div class="thread" data-id="${id}">${id}</div>` });
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify([on("wrapped", 2), on("second", 4), on("quote", 6), on("two", 8)])}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await wait();
		check(
			"a comment on a wrapped line, a later paragraph or a quote in a list item sits in that item",
			await page(`return [...document.querySelectorAll("#inline .thread")].map((t) => [t.dataset.id, t.closest("li") && t.closest("li").querySelector("p").textContent.split("\\n")[0]]);`),
			[["wrapped", "item one"], ["second", "item one"], ["quote", "item one"], ["two", "item two"]],
		);

		// Annotate: the block shows its newest commit's date and author, with the
		// commit in VS Code's hover box, and Close Annotations takes it away
		const blame = {
			lines: ["old", "old", "new", "old", "old", "old", "old", "old"],
			commits: {
				old: { time: 1, text: "2026-01-02 Sam       ", hover: "Sam, old" },
				new: { time: 2, text: "2026-03-04 Alex      ", hover: "Alex, 4 Mar 2026\n\nExplain the list\n\nThe longer reason.\n\nabc1234" },
			},
		};
		await page(`window.postMessage({ type: "blame", blame: ${JSON.stringify(blame)} }, "*");`);
		await wait();
		check(
			"Annotate puts each numbered line's commit beside it, a line with no number of its own counting with the one above, with no browser tooltip",
			await page(`return [...document.querySelectorAll("#inline .part > .blame > .entry")].map((b) => [b.textContent.trim(), b.title]);`),
			[
				["2026-03-04 Alex", ""],
				["2026-01-02 Sam", ""],
				["2026-01-02 Sam", ""],
				["2026-01-02 Sam", ""],
			],
		);
		check(
			"each entry's date and author sit on its own number's row",
			await page(`const part = document.querySelector("#inline .part.blamed");
				const row = (r) => r.top + r.height / 2;
				const numbers = [...part.querySelectorAll(":scope > .ln")].map((n) => row(n.getBoundingClientRect()));
				const whos = [...part.querySelectorAll(".blame .who")].map((w) => row(w.getBoundingClientRect()));
				return numbers.length === whos.length && numbers.every((n, i) => Math.abs(n - whos[i]) <= 3);`),
			true,
		);
		await hover('document.querySelector("#inline .part > .blame > .entry")');
		const hoverBox = () =>
			page(`const box = document.querySelector("#blame-hover"); return box.hidden ? null : [...box.children].map((c) => [c.className, c.textContent]);`);
		check(
			"hovering the column opens the hover box with the author and date, the full message and the short sha",
			await hoverBox(),
			[
				["who", "Alex, 4 Mar 2026"],
				["message", "Explain the list"],
				["message", "The longer reason."],
				["sha", "abc1234"],
			],
		);
		check(
			"the hover box takes VS Code's hover colours and border",
			await page(`const root = document.documentElement.style;
				root.setProperty("--vscode-editorHoverWidget-background", "rgb(1, 2, 3)");
				root.setProperty("--vscode-editorHoverWidget-foreground", "rgb(4, 5, 6)");
				root.setProperty("--vscode-editorHoverWidget-border", "rgb(7, 8, 9)");
				const box = getComputedStyle(document.querySelector("#blame-hover"));
				return [box.backgroundColor, box.color, box.borderTopColor, box.borderTopStyle];`),
			["rgb(1, 2, 3)", "rgb(4, 5, 6)", "rgb(7, 8, 9)", "solid"],
		);
		await hover('document.querySelector("#blame-hover")');
		await new Promise((r) => setTimeout(r, 500));
		check("it stays open while the mouse is on the box", (await hoverBox()) !== null, true);
		await hover('document.querySelector("#inline .part:not(.blamed), #inline .part p")', { x: 0.9 });
		await new Promise((r) => setTimeout(r, 500));
		check("it closes once the mouse leaves the column and the box", await hoverBox(), null);
		await page(`window.postMessage({ type: "blame" }, "*");`);
		await wait();
		check("Close Annotations takes the column away", await page(`return document.querySelectorAll(".part > .blame, .part.blamed").length;`), 0);

		// Two blocks: each blame takes its commit's blue by age and the line
		// beside the content, and the lower one reaches up to the upper one
		const twoFile = path.join(dir, "two-blocks.html");
		const lineBlock = (text, line) => `<p class="code-line" data-line="${line}">${text}</p>`;
		fs.writeFileSync(
			twoFile,
			pageHtml({
				css: () => "",
				title: "a.md",
				rows: [
					{ kind: "same", inline: lineBlock("one", 0), left: lineBlock("one", 0), right: lineBlock("one", 0), before: { start: 1, end: 1 }, after: { start: 1, end: 1 } },
					{ kind: "same", inline: lineBlock("two", 2), left: lineBlock("two", 2), right: lineBlock("two", 2), before: { start: 3, end: 3 }, after: { start: 3, end: 3 } },
				],
				layout: "inline",
			})
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(twoFile);
		const shaded = {
			lines: ["old", "", "new"],
			commits: {
				old: { time: 1, text: "2026-01-02 Sam       ", hover: "Sam, old", background: "rgba(64, 120, 210, 0.16)", line: "rgba(64, 120, 210, 0.32)" },
				new: { time: 2, text: "2026-03-04 Alex      ", hover: "Alex, new", background: "rgba(64, 120, 210, 0.45)", line: "rgba(64, 120, 210, 0.9)" },
			},
		};
		await page(`window.postMessage({ type: "blame", blame: ${JSON.stringify(shaded)} }, "*");`);
		await wait();
		check(
			"each block's blame is shaded in its commit's blue, with a line of it beside the content",
			await page(`return [...document.querySelectorAll("#inline .part > .blame > .entry")].map((b) => [getComputedStyle(b).backgroundColor, getComputedStyle(b).borderRightColor, getComputedStyle(b).borderRightWidth]);`),
			[
				["rgba(64, 120, 210, 0.16)", "rgba(64, 120, 210, 0.32)", "2px"],
				["rgba(64, 120, 210, 0.45)", "rgba(64, 120, 210, 0.9)", "2px"],
			],
		);
		check(
			"the lower block's blame reaches up to the upper block's, so there is no gap between them",
			await page(`const [a, b] = [...document.querySelectorAll("#inline .part > .blame > .entry")].map((c) => c.getBoundingClientRect()); return Math.round(b.top - a.bottom);`),
			0,
		);
		// The margin as a text editor's: the number, the comment +, then the
		// blame, none over another, the blame's text on its number's row
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: [], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await wait();
		check(
			"each number, its + and its blame sit left to right without overlapping, and the blame's text is on the number's row",
			await page(`return [...document.querySelectorAll("#inline .part.blamed")].map((part) => {
				const add = part.querySelector(".add");
				add.style.display = "block";
				const [n, plus, who] = [part.querySelector(".lines"), add, part.querySelector(".blame .who")].map((e) => e.getBoundingClientRect());
				add.style.display = "";
				const row = (r) => r.top + r.height / 2;
				return [n.right <= plus.left, plus.right <= who.left, Math.abs(row(n) - row(who)) <= 3];
			});`),
			[
				[true, true, true],
				[true, true, true],
			],
		);
		check(
			"the numbers take the editor's font size and line number colour",
			await page(`const root = document.documentElement.style;
				root.setProperty("--vscode-editor-font-size", "15px");
				root.setProperty("--vscode-editorLineNumber-foreground", "rgb(10, 20, 30)");
				const n = getComputedStyle(document.querySelector("#inline .part > .lines"));
				return [n.fontSize, n.color];`),
			["15px", "rgb(10, 20, 30)"],
		);
		await page(`document.documentElement.style.removeProperty("--vscode-editor-font-size");`);

		// A paragraph that wraps onto several rows, and one over three lines of
		// source, numbered 11-13: one + each, on the number's row, and the
		// range as wide as the numbers' column, never under the +
		const wrapFile = path.join(dir, "wrapping.html");
		const long =
			'<p data-line="0" class="code-line" dir="auto">This paragraph is long enough to wrap onto several rows in a narrow page, and it points at <a href="GLOSSARY.md" data-href="GLOSSARY.md">GLOSSARY.md</a> for the words it uses, then goes on a while longer so it wraps again and again.</p>';
		const three = '<p data-line="0" class="code-line" dir="auto">A paragraph over\nthree lines of source\nthat says <a href="GLOSSARY.md" data-href="GLOSSARY.md">GLOSSARY.md</a> too.</p>';
		fs.writeFileSync(
			wrapFile,
			pageHtml({
				css: () => "",
				title: "a.md",
				rows: [
					{ kind: "same", inline: long, left: long, right: long, before: { start: 9, end: 9 }, after: { start: 9, end: 9 } },
					{ kind: "same", inline: three, left: three, right: three, before: { start: 11, end: 13 }, after: { start: 11, end: 13 } },
				],
				layout: "inline",
			})
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(wrapFile);
		await resize(520, 600);
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: [], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await wait(200);
		const buttons = [];
		for (const n of [0, 1]) {
			await hover(`document.querySelectorAll("#inline .part")[${n}].querySelector("p")`, { y: 0.9 });
			buttons.push(
				await page(`const part = document.querySelectorAll("#inline .part")[${n}];
					const shown = [...document.querySelectorAll("#inline .add")].filter((a) => getComputedStyle(a).display !== "none");
					const [num, plus] = [part.querySelector(".lines"), shown[0]].map((e) => e.getBoundingClientRect());
					const row = (r) => r.top + r.height / 2;
					return [shown.length, part.contains(shown[0]), Math.abs(row(num) - row(plus)) <= 3, part.querySelector(".lines").scrollWidth <= part.querySelector(".lines").clientWidth, num.right <= plus.left];`),
			);
		}
		check(
			"a wrapping paragraph and a block over three lines each show one +, on their number's row, with the number never under it",
			buttons,
			[
				[1, true, true, true, true],
				[1, true, true, true, true],
			],
		);
		await resize(1000, 900);

		// A table, a list, a fenced code block and a paragraph over two lines of
		// source, as the file's own lines: every line with text gets its own
		// number on its own row and, annotated, its own blame, while a blank line
		// and the table's |---| line get none
		const everyFile = path.join(dir, "every-line.html");
		const everyFence = "\x60\x60\x60";
		const everySource = ["| A | B |", "|---|---|", "| x | y |", "", "- one", "- two", "", everyFence + "js", "a", "b", everyFence, "", "para line one", "para line two"];
		const everyTable = '<table class="code-line" data-line="0"><thead><tr class="code-line" data-line="0"><th>A</th><th>B</th></tr></thead><tbody><tr class="code-line" data-line="2"><td>x</td><td>y</td></tr></tbody></table>';
		const everyList = '<ul class="code-line" data-line="0"><li class="code-line" data-line="0">one</li><li class="code-line" data-line="1">two</li></ul>';
		const everyCode = '<pre><code class="code-line language-js" data-line="0">a\nb\n</code></pre>';
		const everyPara = '<p class="code-line" data-line="0">para line one\npara line two</p>';
		const everyBlock = (html, start, end) => ({ kind: "same", inline: html, left: html, right: html, before: { start, end }, after: { start, end } });
		fs.writeFileSync(
			everyFile,
			pageHtml({
				css: () => "",
				title: "a.md",
				rows: [everyBlock(everyTable, 1, 3), everyBlock(everyList, 5, 6), everyBlock(everyCode, 8, 11), everyBlock(everyPara, 13, 14)],
				layout: "inline",
				source: { left: everySource, right: everySource },
			})
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(everyFile);
		const numbersByBlock = () =>
			page(`return [...document.querySelectorAll("#inline .part")].map((part) =>
				[...part.querySelectorAll(":scope > .ln, :scope > .lines")].filter((l) => !l.hidden).map((l) => [l.textContent, Math.round(l.getBoundingClientRect().top)]));`);
		const numbered = await numbersByBlock();
		check(
			"every line with text is numbered, a table's |---| line and blank lines not",
			numbered.map((rows) => rows.map(([n]) => n)),
			[["1", "3"], ["5", "6"], ["8", "9", "10", "11"], ["13", "14"]],
		);
		check(
			"each number is on its own row, below the one before",
			numbered.flat().every(([, top], i, all) => i === 0 || top - all[i - 1][1] >= 10),
			true,
		);
		check(
			"a code block's lines of code are numbered on the rows of their code",
			await page(`const part = document.querySelectorAll("#inline .part")[2];
				const code = part.querySelector("code").getBoundingClientRect();
				const of = (t) => [...part.querySelectorAll(":scope > .ln")].find((l) => l.textContent === t).getBoundingClientRect();
				const lh = code.height / 2;
				const row = (r) => r.top + r.height / 2;
				return [row(of("9")) > code.top && row(of("9")) < code.top + lh, row(of("10")) > code.top + lh && row(of("10")) < code.top + 2 * lh, row(of("8")) < code.top, row(of("11")) > code.top + 2 * lh];`),
			[true, true, true, true],
		);
		const everyBlame = {
			lines: everySource.map((_, i) => (i + 1 === 10 ? "new" : "old")),
			commits: {
				old: { time: 1, text: "2026-01-02 Sam       ", hover: "Sam, old", background: "rgba(45, 79, 138, 0.1)", line: "rgba(64, 120, 210, 0.4)" },
				new: { time: 2, text: "2026-03-04 Alex      ", hover: "Alex, new", background: "rgba(45, 79, 138, 1)", line: "rgba(64, 120, 210, 1)" },
			},
		};
		await page(`window.postMessage({ type: "blame", blame: ${JSON.stringify(everyBlame)} }, "*");`);
		await wait();
		check(
			"annotated, every numbered line has its own commit's blame, the code block's line 10 its newer one",
			await page(`return [...document.querySelectorAll("#inline .part")].map((part) => [...part.querySelectorAll(".blame > .entry")].map((e) => e.textContent.trim().split(" ")[1]));`),
			[["Sam", "Sam"], ["Sam", "Sam"], ["Sam", "Sam", "Alex", "Sam"], ["Sam", "Sam"]],
		);
		check(
			"and each line's blame is on its number's row, its shade running on into the next without a gap",
			await page(`return [...document.querySelectorAll("#inline .part.blamed")].every((part) => {
				const row = (r) => r.top + r.height / 2;
				const numbers = [...part.querySelectorAll(":scope > .ln, :scope > .lines")].filter((l) => !l.hidden).map((l) => row(l.getBoundingClientRect()));
				const entries = [...part.querySelectorAll(".blame > .entry")].map((e) => e.getBoundingClientRect());
				const whos = [...part.querySelectorAll(".blame .who")].map((w) => row(w.getBoundingClientRect()));
				return numbers.length === whos.length && numbers.every((n, i) => Math.abs(n - whos[i]) <= 3) && entries.every((e, i) => i === 0 || Math.abs(e.top - entries[i - 1].bottom) < 1);
			});`),
			true,
		);

		// Lines that show nothing of their own, as VS Code's preview renders
		// them: a table's |-|:-| line with fewer than three dashes, in a list
		// item and as a list item's first block, an HTML comment over three
		// lines, and a link's reference, which renders as nothing. None gets a
		// number drawn over another's
		const silentFile = path.join(dir, "silent-lines.html");
		const silentSource = ["- item", "", "  | Way | B |", "  |-|:-|", "  | x | y |", "", "<!-- one", "two", "three -->", "", "para", "", "- | A | B |", "  | --- | --- |", "  | x | y |", "", "[ref]: https://github.com/x", "", "para two"];
		const silentTable = (at) =>
			`<table data-line="${at}" class="code-line" dir="auto"><thead data-line="${at}" class="code-line" dir="auto"><tr data-line="${at}" class="code-line" dir="auto"><th>Way</th><th style="text-align:left">B</th></tr></thead><tbody data-line="${at + 2}" class="code-line" dir="auto"><tr data-line="${at + 2}" class="code-line" dir="auto"><td>x</td><td style="text-align:left">y</td></tr></tbody></table>`;
		const silentListTable = `<ul data-line="0" class="code-line" dir="auto"><li data-line="0" class="code-line" dir="auto"><p data-line="0" class="code-line" dir="auto">item</p>${silentTable(2)}</li></ul>`;
		const silentComment = '<div  data-line="0" class="code-line" dir="auto" ></div>\n<!-- one\ntwo\nthree -->';
		const silentPara = '<p data-line="0" class="code-line" dir="auto">para</p>';
		const silentFirst = `<ul data-line="0" class="code-line" dir="auto"><li data-line="0" class="code-line" dir="auto">${silentTable(0)}</li></ul>`;
		fs.writeFileSync(
			silentFile,
			pageHtml({
				css: () => "",
				title: "a.md",
				rows: [everyBlock(silentListTable, 1, 5), everyBlock(silentComment, 7, 9), everyBlock(silentPara, 11, 11), everyBlock(silentFirst, 13, 15), everyBlock("", 17, 17), everyBlock(silentPara.replace("para", "para two"), 19, 19)],
				layout: "inline",
				source: { left: silentSource, right: silentSource },
			})
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(silentFile);
		const silent = (await numbersByBlock()).flat();
		check(
			"a table's |-|:-| line, an HTML comment's lines and a link's reference get no number of their own",
			silent.map(([n]) => n),
			["1", "3", "5", "11", "13", "15", "19"],
		);
		check(
			"and no number is drawn over another",
			silent.every(([, top], i, all) => i === 0 || top - all[i - 1][1] >= 10),
			true,
		);

		// HTML in the file or a comment runs no script, though the page's own does
		const hostileFile = path.join(dir, "hostile.html");
		const hostile = '<p>Text <img src="data:," onerror="window.__ran = (window.__ran || []).concat(\'file\')"></p><script>window.__ran = (window.__ran || []).concat("file script")</script>';
		const hostileHtml = pageHtml({
			css: () => "",
			title: "a.md",
			rows: [{ kind: "same", inline: hostile, left: hostile, right: hostile, before: { start: 1, end: 1 }, after: { start: 1, end: 1 } }],
			layout: "inline",
		});
		const nonce = hostileHtml.match(/<script nonce="([^"]+)"/)[1];
		fs.writeFileSync(hostileFile, hostileHtml.replace("<head>", HEAD.replace("<script>", `<script nonce="${nonce}">`)));
		await open(hostileFile);
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: false, threads: [{ row: 0, side: "right", html: '<div class="thread"><img src="data:," onerror="window.__ran = (window.__ran || []).concat(\\'comment\\')">A comment</div>' }], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await wait(200);
		check(
			"script in the file's or a comment's HTML doesn't run, while the page's own does",
			await page(`return [window.__ran || [], !!document.getElementById("mentions"), !!document.querySelector(".thread")];`),
			[[], true, true],
		);

		// A file opened from a comment, at the comment's line
		const revealFile = path.join(dir, "reveal.html");
		const para = (n) => ({ kind: "same", inline: `<p>Paragraph ${n}</p>`, left: `<p>Paragraph ${n}</p>`, right: `<p>Paragraph ${n}</p>`, before: { start: n * 2 - 1, end: n * 2 - 1 }, after: { start: n * 2 - 1, end: n * 2 - 1 } });
		const many = Array.from({ length: 60 }, (_, i) => para(i + 1));
		fs.writeFileSync(
			revealFile,
			pageHtml({ css: () => "", title: "a.md", rows: many, layout: "inline", reveal: 81 })
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(revealFile);
		await wait();
		const middle = (text) =>
			page(`const p = [...document.querySelectorAll("#inline .part")].find((el) => el.querySelector("p").textContent === ${JSON.stringify(text)});
				const b = p.querySelector("p").getBoundingClientRect(); return Math.abs((b.top + b.bottom) / 2 - innerHeight / 2) < 4;`);
		check("a file opened at a comment's line opens with that line's block in the middle of the screen", await middle("Paragraph 41"), true);
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: false, threads: [{ row: 40, side: "right", html: '<div class="thread" data-id="T1">The comment</div>' }, { row: 10, side: "right", html: '<div class="thread" data-id="T0" style="height: 600px">Tall thread above</div>' }], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await wait();
		check(
			"once the threads above it are drawn, the comment is in the middle again",
			await page(`const t = document.querySelector('#inline .thread[data-id="T1"]'); const b = t.getBoundingClientRect(); return b.top > 0 && b.bottom < innerHeight;`),
			true,
		);
		await page(`window.postMessage({ type: "reveal", line: 41 }, "*");`);
		await wait();
		check("another comment on the same file scrolls the page to it", await middle("Paragraph 21"), true);

		// The page in Better Search's preview: a search match revealed, its
		// block shaded and its text marked
		const previewFile = path.join(dir, "preview.html");
		fs.writeFileSync(
			previewFile,
			pageHtml({ title: "a.md", rows: many, layout: "inline", file: true, preview: true, inlineCss: "" })
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(previewFile);
		await wait();
		await page(`window.postMessage({ type: "reveal", line: 59, side: "right", match: "graph 30" }, "*");`);
		await wait();
		const previewMarks = () =>
			page(`return { hit: [...document.querySelectorAll(".preview-hit")].map((el) => el.querySelector("p").textContent), marks: [...document.querySelectorAll("mark.preview-match")].map((m) => m.textContent) };`);
		check("a preview's match is in the middle of the screen, its block shaded and its text marked", [await middle("Paragraph 30"), await previewMarks()], [true, { hit: ["Paragraph 30"], marks: ["graph 30"] }]);
		await page(`window.postMessage({ type: "reveal", line: 41, side: "right", match: "PARAGRAPH 21" }, "*");`);
		await wait();
		check(
			"the next match takes the last one's marks off, and is found without case when rendering changed it",
			[await middle("Paragraph 21"), await previewMarks(), await page(`return document.querySelector("#inline").textContent.includes("Paragraph 30");`)],
			[true, { hit: ["Paragraph 21"], marks: ["Paragraph 21"] }, true],
		);
		check(
			"with no comment buttons",
			await page(`return [...document.querySelectorAll(".file-comment, .add")].every((el) => getComputedStyle(el).display === "none");`),
			true,
		);

		// The page drawn with the threads GitHub last gave, before asking again
		const threadBox = (id, text, style = "") =>
			`<div class="thread" data-id="${id}" style="${style}"><div class="comment"><span class="avatar"></span><div><span class="who">robin</span><span class="when">last week</span><div class="body"><p>${text}</p></div></div></div></div>`;
		const shot = async (name) => process.env.PAGE_SHOTS && fs.writeFileSync(path.join(process.env.PAGE_SHOTS, name), await app.capture());
		const firstFile = path.join(dir, "first-threads.html");
		fs.writeFileSync(
			firstFile,
			pageHtml({
				css: () => "",
				title: "a.md",
				rows: many,
				layout: "inline",
				reveal: 81,
				threads: {
					type: "threads",
					enabled: true,
					canAdd: false,
					threads: [
						{ row: 40, side: "right", html: threadBox("T1", "Perhaps the tulips could go by the gate.") },
						{ row: 10, side: "right", html: threadBox("T0", "A tall thread above.", "height: 600px") },
					],
					pending: 0,
					filter: { resolved: true, unresolved: true },
				},
			})
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(firstFile);
		await wait();
		check(
			"threads given with the page are there as it shows, the comment opened in the middle of the screen",
			await page(`const t = document.querySelector('#inline .thread[data-id="T1"]'); if (!t) return "none"; const b = t.getBoundingClientRect(); return [b.top > 0 && b.bottom < innerHeight, document.querySelectorAll(".skeleton").length];`),
			[true, 0],
		);
		await shot("first-threads.png");
		await page(`scrollBy(0, 300);`);
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: false, threads: [{ row: 40, side: "right", html: '<div class="thread" data-id="T1">Same</div>' }], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await wait();
		check(
			"GitHub's answer after that redraws them without jumping back to the comment",
			await page(`return Math.round(document.querySelector('#inline .thread[data-id="T1"]').getBoundingClientRect().top) < 0 || scrollY > 0;`),
			true,
		);

		// Nothing known yet: grey bars where the comment opened will show
		const skeletonFile = path.join(dir, "skeleton.html");
		fs.writeFileSync(
			skeletonFile,
			pageHtml({ css: () => "", title: "a.md", rows: many, layout: "inline", reveal: 81, skeleton: true })
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		await open(skeletonFile);
		await wait();
		check(
			"a comment opened before its threads are known shows grey bars at its line, in the middle of the screen",
			await page(`const s = document.querySelectorAll("#inline .skeleton"); if (s.length !== 1) return s.length; const b = s[0].getBoundingClientRect();
				return [s[0].closest(".part").querySelector("p").textContent, b.top > 0 && b.bottom < innerHeight, s[0].getBoundingClientRect().height > 30];`),
			["Paragraph 41", true, true],
		);
		await shot("skeleton.png");
		await page(`window.postMessage({ type: "threads", enabled: true, canAdd: false, threads: [{ row: 40, side: "right", html: ${JSON.stringify(threadBox("T1", "The comment, now loaded."))} }], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await wait();
		check(
			"the threads take the grey bars' place when they come",
			await page(`return [document.querySelectorAll(".skeleton").length, !!document.querySelector('#inline .thread[data-id="T1"]')];`),
			[0, true],
		);
		await shot("skeleton-loaded.png");
		await open(skeletonFile);
		await wait();
		await page(`window.postMessage({ type: "noThreads" }, "*");`);
		await wait();
		check("and go when there are none to show", await page(`return document.querySelectorAll(".skeleton").length;`), 0);

		// Long runs of unchanged blocks fold behind a bar
		const paras = Array.from({ length: 6 }, (_, i) => "Paragraph " + (i + 1) + " stays.").join("\n\n");
		const folded = await pageFile(dir, {
			before: "Old start.\n\n" + paras + "\n\nOld end.",
			after: "New start.\n\n" + paras + "\n\nNew end.",
			layout: "inline",
			name: "folds.html",
		});
		await open(folded);
		await wait();
		const shownText = () =>
			page(`return [...document.querySelectorAll("#inline .part")].filter((p) => p.offsetHeight).map((p) => p.textContent.match(/\\w+ \\d|start|end/)[0]);`);
		check(
			"unchanged blocks between two changes fold, but for the one next to each change",
			[await shownText(), await page(`return document.querySelector("#inline .fold-bar").textContent;`)],
			[["start", "Paragraph 1", "Paragraph 6", "end"], "Show 7 unchanged lines"],
		);
		await page(`document.querySelector("#inline .fold-bar").click();`);
		check("clicking the bar shows them", [(await shownText()).length, await page(`return document.querySelectorAll(".fold-bar").length;`)], [8, 0]);

		// Headings folded away above a change aren't pinned over the bar that
		// shows them, but are once it scrolls under them
		const sixty = Array.from({ length: 60 }, (_, i) => "Paragraph " + (i + 1) + " stays.").join("\n\n");
		const headed = await pageFile(dir, {
			before: "# Plan\n\n## Section\n\n" + sixty + "\n\nOld end.",
			after: "# Plan\n\n## Section\n\n" + sixty + "\n\nNew end.",
			layout: "sides",
			name: "headed.html",
		});
		await open(headed);
		await wait();
		const topBar = () =>
			page(`scrollTo(0, 0); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
				const bar = document.querySelector("#sides .fold-bar"), b = bar.getBoundingClientRect();
				return { pinned: !document.getElementById("sticky").classList.contains("none"), reached: document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === bar };`);
		check("at the top, the bar above a change isn't under the headings it hides", await topBar(), { pinned: false, reached: true });
		const pinnedAfterScroll = () =>
			page(`scrollTo(0, 400); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
				return document.querySelector("#sticky .right").textContent;`);
		await page(`document.querySelector("#sides .fold-bar").click();`);
		check("shown and scrolled past, the headings are pinned", await pinnedAfterScroll(), "# Plan## Section");
		{
			// Suggest change in a reply: the thread's own lines on the new side;
			// a thread on the old side, or outdated, has no Suggest change
			const on = (t) => ({ row: part.row, side: part.side, html: threadHtml({ comments: [{ id: "S", author: "amy", body: "Hm", at: new Date().toISOString(), reactions: [] }], ...t }, ["<p>Hm</p>"], Date.now(), { login: "amy" }) });
			await fresh([on({ id: "S1", side: "right", start: 3, end: 4 }), on({ id: "S2", side: "left", start: 3, end: 3 }), on({ id: "S3", side: "right", start: 3, end: 3, outdated: true })]);
			check(
				"a reply's Suggest change types in its thread's lines, and only a current thread on the new side has it",
				await page(`const t = (id) => document.querySelector('#inline .thread[data-id="' + id + '"]');
					const a = t("S1").querySelector(".reply-box textarea"); a.focus(); t("S1").querySelector(".suggest").click();
					const fence = "\\x60\\x60\\x60";
					return [a.value === fence + "suggestion\\n" + sourceLines.right.slice(2, 4).join("\\n") + "\\n" + fence + "\\n", !!t("S2").querySelector(".suggest"), !!t("S3").querySelector(".suggest")];`),
				[true, false, false],
			);
		}
		{
			// An edit saved on its own, with Save clicked or Cmd+Enter in its
			// box: the box closes once the threads are drawn again with the
			// saved text
			const edited = (body) => ({
				...thread,
				html: threadHtml({ id: "T1", resolved: false, comments: [{ id: "C1", author: "amy", body, at: new Date().toISOString(), canEdit: true, canDelete: true, reactions: [] }] }, ["<p>" + body + "</p>"], Date.now(), { login: "amy" }),
			});
			for (const how of ["Save clicked", "Cmd+Enter"]) {
				await fresh([edited("First")]);
				await page(`document.querySelector("#inline .thread .comment .edit").click();`);
				await page(`${area(EDIT)}.focus(); ${area(EDIT)}.select();`);
				await type("Saved alone");
				if (how === "Cmd+Enter") await key("Enter", ["meta"]);
				else {
					const at = await hover(`document.querySelector("#inline .thread .comment .save")`);
					await press(at.x, at.y);
					await wait();
				}
				const sent = await lastPosted();
				await page(`window.postMessage({ type: "done", request: ${JSON.stringify(sent && sent.request)} }, "*");
					window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify([edited("Saved alone")])}, pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
				await wait(100);
				check(
					`an edit saved alone, with ${how}, closes its box and shows the saved text`,
					[sent && sent.type, await page(`return [!!${area(EDIT)}, document.querySelector("#inline .comment .body").textContent.trim()];`)],
					["edit", [false, "Saved alone"]],
				);
			}
		}
		{
			// Every box that sends, sent both ways a person does: the mouse on
			// its button, which takes the focus, and Cmd+Enter, which leaves the
			// cursor in the box. The extension answers as it does: "done", then
			// the threads drawn again with what was sent. The box then closes
			// or empties and what was sent shows, on the Markdown page and on an
			// HTML file's page alike.
			const at = new Date().toISOString();
			const said = (id, body) => ({ id, author: "amy", body, at, canEdit: true, canDelete: true, reactions: [] });
			const drawn = (where, id, bodies) => ({ ...where, html: threadHtml({ id, resolved: false, comments: bodies.map((b, i) => said(id + "-" + i, b)) }, bodies.map((b) => "<p>" + b + "</p>"), Date.now(), { login: "amy" }) });
			const threadsMessage = (threads, pending = 0) =>
				`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: ${JSON.stringify(threads)}, pending: ${pending}, filter: { resolved: true, unresolved: true } }, "*");`;
			const click = async (selector) => {
				const spot = await hover(selector);
				await press(spot.x, spot.y);
				await wait();
			};
			// While it sends, the button pressed shows its spinning ring and
			// what it's doing, and every button beside it is off, whether it was
			// clicked or pressed with Cmd+Enter
			const sending = (button) =>
				page(`const b = document.querySelector(${JSON.stringify(button)}); const group = b && b.closest(".new-comment, .reply-box > div, .comment .body");
					return b ? [b.disabled, b.classList.contains("busy"), /…/.test(b.textContent), [...group.querySelectorAll("button")].every((o) => o.disabled)] : "no button";`);
			const answer = async (sent, threads, pending = 0) => {
				await page(`window.postMessage({ type: "done", request: ${JSON.stringify(sent && sent.request)} }, "*"); ${threadsMessage(threads, pending)}`);
				await wait(100);
			};
			const html = await pageFile(dir, { before: "<body>\n  <p>Old</p>\n</body>", after: "<body>\n  <h1>Title</h1>\n  <p>Intro</p>\n</body>", name: "framed.html", diffOf: "a.html" });
			const markdown = await pageFile(dir, { name: "sends.html" });
			const pages = [
				{
					name: "the Markdown page",
					file: markdown,
					openBox: async () => {
						await hover(row(8));
						await page(`document.querySelector("#inline .part:hover > .add").click();`);
					},
				},
				{
					name: "an HTML file's page",
					file: html,
					openBox: () => page(`document.body.classList.add("comments", "can-add"); const a = document.getElementById("frame-add"); a.dataset.line = "2"; a.hidden = false; a.click();`),
				},
			];
			for (const p of pages) {
				const load = async (threads = [], pending = 0) => {
					await open(p.file);
					await page(threadsMessage(threads, pending));
					await wait();
				};
				// The place a new comment's box is in, for the thread that takes
				// its place
				const placeOf = () => page(`const part = document.querySelector(".new-comment").closest(".part"); return { row: Number(part.dataset.row), side: part.dataset.commentSide, line: Number(document.querySelector(".new-comment").dataset.line) };`);
				const shownText = () => page(`return [...document.querySelectorAll("#inline .thread .comment .body")].map((b) => b.textContent.trim());`);
				for (const [how, button] of [
					["Add Comment clicked", ".new-comment .post:not([data-review])"],
					["Start Review clicked", ".new-comment .post[data-review]"],
					["Cmd+Enter", ""],
				]) {
					await load();
					await p.openBox();
					const where = await placeOf();
					await page(`document.querySelector(".new-comment textarea").focus();`);
					await type("New on " + how);
					if (button) await click(`document.querySelector(${JSON.stringify("#inline " + button)})`);
					else await key("Enter", ["meta"]);
					const sent = await lastPosted();
					check(`on ${p.name}, a new comment sent with ${how} shows it's sending`, await sending("#inline " + (button || ".new-comment .post:not([data-review])")), [true, true, true, true]);
					await answer(sent, [drawn(where, "N1", ["New on " + how])], sent && sent.review ? 1 : 0);
					check(
						`on ${p.name}, a new comment sent with ${how} closes its box and shows as a thread`,
						[sent && sent.type, await page(`return document.querySelectorAll(".new-comment").length;`), await shownText()],
						["comment", 0, ["New on " + how]],
					);
				}
				for (const how of ["Reply clicked", "Cmd+Enter"]) {
					await load();
					await p.openBox();
					const where = await placeOf();
					await load([drawn(where, "T9", ["First"])]);
					const REPLY_BOX = "#inline .thread .reply-box textarea";
					await page(`${area(REPLY_BOX)}.focus();`);
					await type("Reply by " + how);
					if (how === "Cmd+Enter") await key("Enter", ["meta"]);
					else await click(`document.querySelector("#inline .thread .reply")`);
					const sent = await lastPosted();
					check(`on ${p.name}, a reply sent with ${how} shows it's sending`, await sending("#inline .thread .reply"), [true, true, true, true]);
					await answer(sent, [drawn(where, "T9", ["First", "Reply by " + how])]);
					check(
						`on ${p.name}, a reply sent with ${how} empties its box and shows under the thread`,
						[sent && sent.type, await value(REPLY_BOX), await shownText()],
						["reply", "", ["First", "Reply by " + how]],
					);
				}
				for (const how of ["Save clicked", "Cmd+Enter"]) {
					await load();
					await p.openBox();
					const where = await placeOf();
					await load([drawn(where, "T8", ["Before"])]);
					await page(`document.querySelector("#inline .thread .comment .edit").click();`);
					const EDIT_BOX = "#inline .thread .comment .body textarea";
					await page(`${area(EDIT_BOX)}.focus(); ${area(EDIT_BOX)}.select();`);
					await type("After " + how);
					if (how === "Cmd+Enter") await key("Enter", ["meta"]);
					else await click(`document.querySelector("#inline .thread .comment .save")`);
					const sent = await lastPosted();
					check(`on ${p.name}, an edit saved with ${how} shows it's sending`, await sending("#inline .thread .comment .save"), [true, true, true, true]);
					await answer(sent, [drawn(where, "T8", ["After " + how])]);
					check(
						`on ${p.name}, an edit saved with ${how} closes its box and shows the saved text`,
						[sent && sent.type, await page(`return !!${area(EDIT_BOX)};`), await shownText()],
						["edit", false, ["After " + how]],
					);
				}
			}
		}
	} catch (err) {
		check.ok("the page tests ran", false, err.message);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done(` (${((Date.now() - started) / 1000).toFixed(1)}s)`);
})();
