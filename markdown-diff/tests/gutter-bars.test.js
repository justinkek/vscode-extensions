// A changed block's bar in the margin, as the editor's gutter marks a changed
// line: red on the old side of a block with words taken out, green on the new
// side of one with words put in, and inline blue for a block with both. A
// block changed in a word or two is tinted too; unchanged blocks show none.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");
const { launch } = require("./page-window");

const check = checker();

const lines = (start, end = start) => ({ start, end });
const ROWS = [
	{ kind: "same", inline: "<p>Kept.</p>", left: "<p>Kept.</p>", right: "<p>Kept.</p>", before: lines(1), after: lines(1) },
	{
		kind: "changed",
		inline: "<ul><li>Edition <del>2022</del><ins>2019 rev 2</ins> borrowed from the library.</li></ul>",
		left: "<ul><li>Edition <del>2022</del> borrowed from the library.</li></ul>",
		right: "<ul><li>Edition <ins>2019 rev 2</ins> borrowed from the library.</li></ul>",
		before: lines(3),
		after: lines(3),
	},
	{ kind: "changed", inline: "<p>Only <ins>more</ins> words.</p>", left: "<p>Only words.</p>", right: "<p>Only <ins>more</ins> words.</p>", before: lines(5), after: lines(5) },
	{ kind: "added", inline: "<p>A new paragraph.</p>", right: "<p>A new paragraph.</p>", after: lines(7) },
	{ kind: "removed", inline: "<p>An old paragraph.</p>", left: "<p>An old paragraph.</p>", before: lines(7) },
	{ kind: "replaced", inline: '<div class="removed"><p>Was.</p></div><div class="added"><p>Is.</p></div>', left: "<p>Was.</p>", right: "<p>Is.</p>", before: lines(9), after: lines(9) },
	{ kind: "changed", block: "code", inline: '<pre class="diff-code"><code><span class="dl removed">a</span><span class="dl added">b</span></code></pre>', left: '<pre class="diff-code"><code><span class="dl removed">a</span></code></pre>', right: '<pre class="diff-code"><code><span class="dl added">b</span></code></pre>', before: lines(11), after: lines(11) },
	{ kind: "changed", block: "table", inline: table("both", "<del>not</del><ins>also</ins>"), left: table("before", "<del>not</del>"), right: table("after", "<ins>also</ins>"), before: lines(13, 17), after: lines(13, 17) },
	{ kind: "changed", inline: list("<del>2022</del><ins>2019</ins>"), left: list("<del>2022</del>"), right: list("<ins>2019</ins>"), before: lines(19, 21), after: lines(19, 21) },
	{ kind: "changed", inline: list("<del>2022</del>"), left: list("<del>2022</del>"), right: list(""), before: lines(23, 25), after: lines(23, 25) },
];
function list(mark) {
	return `<ul class="code-line" data-line="0"><li class="code-line" data-line="0">first, kept</li><li class="row-changed code-line" data-line="1">Edition ${mark}</li><li class="code-line" data-line="2">last, kept</li></ul>`;
}
function table(words, mark) {
	const tr = (line, cells, cls = "") => `<tr class="${cls}code-line" data-line="${line}">${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
	return `<table class="code-line" data-line="0"><thead class="code-line" data-line="0"><tr class="code-line" data-line="0"><th>Tool</th><th>Why</th></tr></thead><tbody>${tr(2, ["first", "kept"])}${tr(3, ["water-plants", `possibly ${mark} needed`], `row-changed ${words} `)}${tr(4, ["last", "kept"])}</tbody></table>`;
}

const page = (layout) => pageHtml({ css: (n) => n, title: "a.md", rows: ROWS, layout });
const partClass = (html, row, side) => {
	const tag = html.match(new RegExp(`<div class="part ([^"]*)" data-row="${row}" data-side="${side}"`));
	return tag ? tag[1].split(" ").filter((c) => c.startsWith("change-")) : null;
};

const sides = page("sides");
check("an unchanged block has no bar", [partClass(sides, 0, "left"), partClass(sides, 0, "right"), partClass(sides, 0, "inline")], [[], [], []]);
check("a word changed in a list item: red on the old side, green on the new", [partClass(sides, 1, "left"), partClass(sides, 1, "right")], [["change-removed"], ["change-added"]]);
check("inline, a block with words taken out and put in is modified", partClass(sides, 1, "inline"), ["change-modified"]);
check("words only put in: blue on the old side, as its line changed, green on the new and inline", [partClass(sides, 2, "left"), partClass(sides, 2, "right"), partClass(sides, 2, "inline")], [["change-modified"], ["change-added"], ["change-added"]]);
check("words only taken out of a list item: red on the old side, blue on the new", [partClass(sides, 9, "left"), partClass(sides, 9, "right"), partClass(sides, 9, "inline")], [["change-removed"], ["change-modified"], ["change-removed"]]);
check("an added paragraph is green, on the new side and inline", [partClass(sides, 3, "right"), partClass(sides, 3, "inline")], [["change-added"], ["change-added"]]);
check("a removed paragraph is red, on the old side and inline", [partClass(sides, 4, "left"), partClass(sides, 4, "inline")], [["change-removed"], ["change-removed"]]);
check("a replaced block is red, green, and modified inline", [partClass(sides, 5, "left"), partClass(sides, 5, "right"), partClass(sides, 5, "inline")], [["change-removed"], ["change-added"], ["change-modified"]]);
check("a changed code block is red and green by its lines", [partClass(sides, 6, "left"), partClass(sides, 6, "right"), partClass(sides, 6, "inline")], [["change-removed"], ["change-added"], ["change-modified"]]);
const whole = pageHtml({ css: (n) => n, title: "a.md", rows: [{ kind: "added", inline: "<p>All new.</p>", right: "<p>All new.</p>", after: lines(1) }], layout: "sides" });
check("a file added whole is one column, with its bars hidden", /body\.single \.part::after, body\.single \.change-bar \{ display: none; \}/.test(whole) && whole.includes('class="vscode-body inline single'), true);

const THEME = `:root { --vscode-editorGutter-deletedBackground: rgb(241, 76, 76); --vscode-editorGutter-addedBackground: rgb(46, 160, 67); --vscode-editorGutter-modifiedBackground: rgb(0, 120, 212); --vscode-diffEditor-removedLineBackground: rgba(255, 0, 0, 0.2); --vscode-diffEditor-insertedLineBackground: rgba(0, 255, 0, 0.2); --vscode-editor-background: #1f1f1f; } body { background: #1f1f1f; color: #ccc; }`;
const HEAD = `<head><style>${THEME}</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const STYLES = `const part = (row, side) => document.querySelector('#' + (side === "inline" ? "inline" : "sides") + ' .part[data-row="' + row + '"][data-side="' + side + '"]');
const bar = (row, side) => { const p = part(row, side); if (!p || !p.getClientRects().length) return null; const s = getComputedStyle(p, "::after"); return s.content === "none" ? "none" : s.backgroundColor + " " + s.width; };
const tint = (row, side) => { const t = part(row, side).querySelector(":scope > .change-tint"); return getComputedStyle(t || part(row, side)).backgroundColor; };
const lineTints = (row, side) => {
	const p = part(row, side);
	const changed = p.querySelector("li.row-changed").getBoundingClientRect();
	return [getComputedStyle(p).backgroundColor, [...p.querySelectorAll(":scope > .change-tint")].map((t) => {
		const box = t.getBoundingClientRect();
		return [getComputedStyle(t).backgroundColor, Math.abs(box.top - changed.top) < 1 && Math.abs(box.bottom - changed.bottom) < 1];
	})];
};
const numbers = (row, side) => [...part(row, side).querySelectorAll(":scope > .ln, :scope > .lines")].filter((l) => !l.hidden).map((l) => l.textContent);
const rowBars = (row, side) => {
	const p = part(row, side);
	const changed = p.querySelector(".row-changed").getBoundingClientRect();
	return [...p.querySelectorAll(":scope > .change-bar")].map((b) => {
		const box = b.getBoundingClientRect();
		return [getComputedStyle(b).backgroundColor, Math.abs(box.top - changed.top) < 1 && Math.abs(box.bottom - changed.bottom) < 1];
	});
};`;

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gutter-bars."));
	const write = (name, layout) => {
		const file = path.join(dir, name);
		fs.writeFileSync(file, page(layout).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
		return file;
	};
	const shots = process.env.GUTTER_SHOTS;
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the gutter bar tests finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(write("sides.html", "sides"));
		await app.open();
		const shown = await app.page(`${STYLES} return { same: bar(0, "left"), left: bar(1, "left"), right: bar(1, "right"), added: bar(3, "right"), leftTint: tint(1, "left"), rightTint: tint(1, "right"), sameTint: tint(0, "right") };`);
		check("side by side, the bars are drawn in the gutter's colours, 3px wide", [shown.same, shown.left, shown.right, shown.added], ["none", "rgb(241, 76, 76) 3px", "rgb(46, 160, 67) 3px", "rgb(46, 160, 67) 3px"]);
		check("a block changed in a few words is tinted as a changed line, an unchanged one not", [shown.leftTint, shown.rightTint, shown.sameTint], ["rgba(255, 0, 0, 0.2)", "rgba(0, 255, 0, 0.2)", "rgba(0, 0, 0, 0)"]);
		const changedTable = await app.page(`${STYLES} return { left: numbers(7, "left"), right: numbers(7, "right"), leftBars: rowBars(7, "left"), rightBars: rowBars(7, "right"), whole: [7, 8].flatMap((row) => ["left", "right"].map((side) => getComputedStyle(part(row, side), "::after").display)) };`);
		check("a changed table's old side numbers each row by its own line, as the new side does", [changedTable.left, changedTable.right], [["13", "15", "16", "17"], ["13", "15", "16", "17"]]);
		check("a changed table's bar is beside its changed row only: red on the old side, green on the new", [changedTable.leftBars, changedTable.rightBars], [[["rgb(241, 76, 76)", true]], [["rgb(46, 160, 67)", true]]]);
		check("and neither the table nor the list has a bar down its whole height", changedTable.whole, ["none", "none", "none", "none"]);
		check(
			"a changed list's bar is beside its changed item only",
			await app.page(`${STYLES} return [rowBars(8, "left"), rowBars(8, "right"), numbers(8, "left")];`),
			[[["rgb(241, 76, 76)", true]], [["rgb(46, 160, 67)", true]], ["19", "20", "21"]],
		);
		check(
			"a list item that only lost words has a blue bar beside the same item on the new side, and none down the whole list",
			await app.page(`${STYLES} return [rowBars(9, "left"), rowBars(9, "right"), getComputedStyle(part(9, "right"), "::after").display];`),
			[[["rgb(241, 76, 76)", true]], [["rgb(0, 120, 212)", true]], "none"],
		);
		check(
			"a changed list is tinted on its changed item only, its kept items not",
			await app.page(`${STYLES} return [lineTints(8, "left"), lineTints(8, "right")];`),
			[
				["rgba(0, 0, 0, 0)", [["rgba(255, 0, 0, 0.2)", true]]],
				["rgba(0, 0, 0, 0)", [["rgba(0, 255, 0, 0.2)", true]]],
			],
		);
		if (shots) fs.writeFileSync(path.join(shots, "sides.png"), await app.capture());
		await app.finish();
		app = await launch(write("inline.html", "inline"));
		await app.open();
		const inline = await app.page(`${STYLES} return { same: bar(0, "inline"), modified: bar(1, "inline"), added: bar(3, "inline"), removed: bar(4, "inline") };`);
		check("inline, modified is blue, added green, removed red", [inline.same, inline.modified, inline.added, inline.removed], ["none", "rgb(0, 120, 212) 3px", "rgb(46, 160, 67) 3px", "rgb(241, 76, 76) 3px"]);
		check("inline, a changed table's row and a changed list's item have their own blue bar", await app.page(`${STYLES} return [rowBars(7, "inline"), rowBars(8, "inline")];`), [[["rgb(0, 120, 212)", true]], [["rgb(0, 120, 212)", true]]]);
		if (shots) fs.writeFileSync(path.join(shots, "inline.png"), await app.capture());
	} catch (error) {
		check.ok("the gutter bar window ran", false, error.message);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
	}
	check.done();
})();
