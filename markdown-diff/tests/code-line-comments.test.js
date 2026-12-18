// A changed code block takes a comment on each of its lines, as GitHub's
// diff does: each line has its own number, the + follows the line under the
// pointer, and the comment goes on that line of its side's file, a removed
// line on the old side and an added one on the new. Inline, a removed line
// has no number.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { diffMarkdown } = require("../diff");
const { renderRows } = require("../render");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();

const BEFORE = "Intro.\n\n```\nfirst line\nsecond line\nthird line, removed\n```\n\nAfter.";
const AFTER = "Intro.\n\n```\nfirst line\nsecond line\n```\n\nAfter.";
const ONE_BEFORE = "Intro.\n\n```\nold only line\n```";
const ONE_AFTER = "Intro.\n\n```\nnew only line\n```";
const FENCE = "\x60\x60\x60";
const SAME_SOURCE = ["# Basket", "", FENCE + "gherkin", "Feature: Basket", "  Scenario: Add a pear", "    Given an empty basket", "    When I add a pear", "    Then the basket holds one pear", FENCE, "", "After."];
const SAME_CODE = '<pre><code class="code-line language-gherkin" data-line="0">' + SAME_SOURCE.slice(3, 8).join("\n") + "\n</code></pre>";
const SAME_BLOCK = (html, start, end) => ({ kind: "same", inline: html, left: html, right: html, before: { start, end }, after: { start, end } });

const HEAD = `<head><style>:root { --vscode-editorGutter-commentRangeForeground: #c5c5c5; --vscode-editorGutter-commentGlyphForeground: #1f1f1f; } body { background: #1f1f1f; color: #ccc; }</style><script>window.__sent = []; acquireVsCodeApi = () => ({ postMessage(m) { window.__sent.push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const THREADS = `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: [], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const PART = `const part = (row, side) => document.querySelector('#' + (side === "inline" ? "inline" : "sides") + ' .part[data-row="' + row + '"][data-side="' + side + '"]');
const numbers = (row, side) => [...part(row, side).querySelectorAll(":scope > .ln, :scope > .lines")].filter((l) => !l.hidden).map((l) => l.textContent);
const lineBox = (row, side, text) => { const el = [...part(row, side).querySelectorAll(".dl")].find((e) => e.textContent === text); const b = el.getBoundingClientRect(); return [Math.round(b.left + 40), Math.round(b.top + b.height / 2)]; };
const add = (row, side) => { const a = part(row, side).querySelector(":scope > .add"); return a && getComputedStyle(a).display !== "none" ? a.getBoundingClientRect() : null; };`;

const page = async (before, after, layout) => {
	const parts = diffMarkdown(before, after);
	const rows = await renderRows(parts, async (text) => `<p>${text}</p>`);
	return pageHtml({ css: (n) => n, title: "a.md", rows, layout })
		.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
		.replace("<head>", HEAD);
};

(async () => {
	const parts = diffMarkdown(BEFORE, AFTER);
	const row = parts.findIndex((p) => p.block === "code");
	const rows = await renderRows(parts, async (text) => `<p>${text}</p>`);
	check(
		"the old side numbers each code line by its line in the old block",
		[...rows[row].left.matchAll(/data-line="(\d+)">([^<]*)</g)].map((m) => `${m[1]}:${m[2]}`),
		["1:first line", "2:second line", "3:third line, removed"],
	);
	check("inline, a removed code line has no number", /data-line="\d+">third line, removed</.test(rows[row].inline), false);

	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "code-line-comments."));
	const write = async (name, before, after, layout) => {
		const file = path.join(dir, name);
		fs.writeFileSync(file, await page(before, after, layout));
		return file;
	};
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the code line comment tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(await write("sides.html", BEFORE, AFTER, "sides"));
		await app.open();
		await app.page(THREADS);
		await app.page(wait(`document.body.classList.contains("can-add")`));
		check("each line of a changed code block has its own number, each side by its own file", await app.page(`${PART} return [numbers(${row}, "left"), numbers(${row}, "right")];`), [["4", "5", "6"], ["4", "5"]]);
		const [x, y] = await app.page(`${PART} return lineBox(${row}, "left", "third line, removed");`);
		await app.pointer(x, y);
		await app.page(wait(`document.querySelector('#sides .part[data-row="${row}"][data-side="left"] > .add').dataset.line === "6"`));
		const shown = await app.page(`${PART} const a = add(${row}, "left"); return { line: part(${row}, "left").querySelector(":scope > .add").dataset.line, level: a && Math.abs(a.top + a.height / 2 - ${y}) < 12 };`);
		check("the + follows the removed line under the pointer", shown, { line: "6", level: true });
		const plus = await app.page(`${PART} const a = add(${row}, "left"); return [Math.round(a.left + a.width / 2), Math.round(a.top + a.height / 2)];`);
		await app.press(plus[0], plus[1]);
		await app.page(wait(`document.querySelector(".new-comment textarea")`));
		await app.type("on the removed line");
		await app.page(`document.querySelector(".new-comment .post.quiet").click();`);
		const sent = await app.page(`return window.__sent.filter((m) => m.type === "comment").map(({ row, side, line, body }) => ({ row, side, line, body }));`);
		check("the comment goes on that line of the old file", sent, [{ row, side: "left", line: 6, body: "on the removed line" }]);
		if (process.env.CODE_LINE_SHOTS) fs.writeFileSync(path.join(process.env.CODE_LINE_SHOTS, "sides.png"), await app.capture());
		await app.finish();

		const one = diffMarkdown(ONE_BEFORE, ONE_AFTER).findIndex((p) => p.block === "code");
		app = await launch(await write("one.html", ONE_BEFORE, ONE_AFTER, "sides"));
		await app.open();
		await app.page(THREADS);
		await app.page(wait(`document.body.classList.contains("can-add")`));
		check("a code block with one line changed numbers that line alone, not the block with its fences", await app.page(`${PART} return [numbers(${one}, "left"), numbers(${one}, "right")];`), [["4"], ["4"]]);
		await app.finish();

		const same = path.join(dir, "same.html");
		fs.writeFileSync(
			same,
			pageHtml({
				css: (n) => n,
				title: "a.md",
				rows: [SAME_BLOCK('<h1 class="code-line" data-line="0">Basket</h1>', 1, 1), SAME_BLOCK(SAME_CODE, 3, 9), SAME_BLOCK('<p class="code-line" data-line="0">After.</p>', 11, 11)],
				layout: "inline",
				source: { left: SAME_SOURCE, right: SAME_SOURCE },
			})
				.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
				.replace("<head>", HEAD),
		);
		app = await launch(same);
		await app.open();
		await app.page(THREADS);
		await app.page(wait(`document.body.classList.contains("can-add")`));
		const CODE = `const part = document.querySelector('#inline .part[data-row="1"]');
const label = (n) => [...part.querySelectorAll(":scope > .ln")].find((l) => l.textContent === String(n)).getBoundingClientRect();
const middle = (n) => { const b = label(n); return b.top + b.height / 2; };`;
		const [cx, cy] = await app.page(`${CODE} const code = part.querySelector("code").getBoundingClientRect(); return [Math.round(code.left + 60), Math.round(middle(4))];`);
		await app.pointer(cx, cy);
		await app.page(wait(`document.querySelector('#inline .part[data-row="1"] > .add').dataset.line === "4"`));
		check("over an unchanged code block's first line of code, the + is on that line", await app.page(`${CODE} return part.querySelector(":scope > .add").dataset.line;`), "4");
		const codePlus = await app.page(`${CODE} const a = part.querySelector(":scope > .add").getBoundingClientRect(); return [Math.round(a.left + a.width / 2), Math.round(a.top + a.height / 2)];`);
		await app.press(codePlus[0], codePlus[1]);
		await app.page(wait(`document.querySelector(".new-comment textarea")`));
		await app.page(wait(`(() => { ${CODE} return middle(5) > document.querySelector(".new-comment").getBoundingClientRect().bottom; })()`));
		check(
			"the new comment's box opens right under the line it's on, above the code block's next line",
			await app.page(`${CODE} const box = document.querySelector(".new-comment").getBoundingClientRect(); return [box.top > middle(4), box.top - middle(4) < 40, middle(5) > box.bottom, !!document.querySelector(".new-comment").closest("pre")];`),
			[true, true, true, true],
		);
		await app.type("on the first line of code");
		await app.page(`document.querySelector(".new-comment .post.quiet").click();`);
		check(
			"the comment goes on the line the + was on",
			await app.page(`return window.__sent.filter((m) => m.type === "comment").map(({ row, side, line, body }) => ({ row, side, line, body }));`),
			[{ row: 1, side: "right", line: 4, body: "on the first line of code" }],
		);
		await app.page(`window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: [{ row: 1, side: "right", line: 6, html: '<div class="thread" data-id="T6">on the given line</div>' }], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`);
		await app.page(wait(`document.querySelector('#inline .thread[data-id="T6"]')`));
		await app.page(wait(`(() => { ${CODE} return middle(7) > document.querySelector('#inline .thread[data-id="T6"]').getBoundingClientRect().bottom; })()`));
		check(
			"a thread on a line of a code block shows under that line, above the next",
			await app.page(`${CODE} const t = document.querySelector('#inline .thread[data-id="T6"]').getBoundingClientRect(); return [t.top > middle(6), middle(7) > t.bottom, middle(5) < middle(6)];`),
			[true, true, true],
		);
		check(
			"the code's lines not split by a box stay one row apart, the fence's included",
			await app.page(`${CODE} const row = middle(4) - middle(3); return [row > 5, [[5, 6], [7, 8], [8, 9]].every(([a, b]) => Math.abs(middle(b) - middle(a) - row) < 2)];`),
			[true, true],
		);
		if (process.env.CODE_LINE_SHOTS) fs.writeFileSync(path.join(process.env.CODE_LINE_SHOTS, "same.png"), await app.capture());
	} catch (error) {
		check.ok("the code line comment window ran", false, error.message);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
	}
	check.done();
})();
