// Checks how the rendered diff splits, compares and marks Markdown
const { splitBlocks, wordDiff, wordSides, diffMarkdown, sides, lineDiff, tableRows, codeLines, dedent } = require("../diff");

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
	const ok = JSON.stringify(actual) === JSON.stringify(expected);
	ok ? pass++ : fail++;
	console.log(
		`  ${ok ? "OK" : "KO"}  ${name}${ok ? "" : ` - got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`}`,
	);
}

check("blocks split at blank lines", splitBlocks("# Title\n\nOne\ntwo\n\n\nThree"), ["# Title", "One\ntwo", "Three"]);
check("a fenced code block stays whole across blank lines", splitBlocks("Before\n```js\na\n\nb\n```\nAfter"), [
	"Before",
	"```js\na\n\nb\n```",
	"After",
]);
check(
	"front matter stays one block across a blank line in it",
	splitBlocks("---\ntitle: Doc\n\ndescription: long\n---\n\n# Doc"),
	["---\ntitle: Doc\n\ndescription: long\n---", "# Doc"],
);
check("a --- rule later on is a block of its own", splitBlocks("Intro.\n\n---\n\nNext."), ["Intro.", "---", "Next."]);
check("changed words are marked", wordDiff("the quick fox", "the slow fox"), "the <del>quick</del><ins>slow</ins> fox");
check("an added word on its own", wordDiff("a c", "a b c"), "a <ins>b</ins> c");
{
	const query = "`notion-query-data-sources {\"query\":\"SELECT x LIKE '%<word>%'\"}`";
	const was = `- Notion: \`notion-search\` is refused; query by title: ${query}`;
	const now = `${was}. To find a person, look them up: \`notion-get-users {"query":"<name>"}\`.`;
	const added = '<ins>. To find a person, look them up: `notion-get-users {"query":"<name>"}`.</ins>';
	check("a sentence added after an inline code span is marked after it, not inside it", wordDiff(was, now), `${was}${added}`);
	check(
		"side by side, the old side keeps the code span unmarked and the new side marks only the added sentence",
		wordSides(was, now),
		{ before: was, after: `${was}${added}` },
	);
	check("a changed inline code span is marked whole, outside its backticks", wordDiff("use `a b` here", "use `a c` here"), "use <del>`a b`</del><ins>`a c`</ins> here");
	const list = (last) => ["- First item, kept.", "- Second item, kept.", "- Third item, kept.", last].join("\n");
	check(
		"in a list, only the changed item's added words are marked",
		diffMarkdown(list(was), list(now)).map((p) => p.sides.after.split("\n").filter((line) => /<ins>|<del>/.test(line)).length),
		[1],
	);
}
check(
	"marks stop at the end of a line",
	wordDiff("- one\n- two", "- uno\n- two"),
	"- <del>one</del><ins>uno</ins>\n- two",
);
check(
	"kept, changed, removed and added blocks",
	diffMarkdown("# T\n\nold words\n\nGone\n\n```\ncode\n```", "# T\n\nnew words\n\n```\ncode 2\n```\n\nNew").map(
		({ kind, text, block }) => ({ kind, text, block }),
	),
	[
		{ kind: "same", text: "# T" },
		{ kind: "changed", text: "<del>old</del><ins>new</ins> words" },
		{ kind: "removed", text: "Gone" },
		{ kind: "changed", text: "```\ncode 2\n```", block: "code" },
		{ kind: "added", text: "New" },
	],
);
check(
	"a section added above a changed list shows above it, as in the new file",
	diffMarkdown("# T\n\n1. one\n2. two\n3. three", "# T\n\n## Added\n\nNew text\n\n1. one\n2. two\n3. three more").map((p) => p.kind),
	["same", "added", "added", "changed"],
);
check(
	"a changed code block is marked line by line",
	diffMarkdown("```\na\nb\n```", "```\na\nc\n```")[0].lines.map((l) => l.kind[0] + l.text),
	["s```", "sa", "rb", "ac", "s```"],
);
{
	const lines = (before, after) =>
		codeLines(lineDiff(before, after)).map((l) =>
			l.kind !== "changed" ? l.kind[0] + " " + l.text : "c " + l.pieces.map((p) => (p.kind === "same" ? p.text : `${p.kind[0]}(${p.text})`)).join(""),
		);
	check(
		"a code line changed in a few words is one changed line, with only those words marked",
		lines("a\nconst timeout = 30;", "a\nconst timeout = 60;"),
		["s a", "c const timeout = r(30)a(60);"],
	);
	check(
		"code lines with nothing in common stay a removed line and an added line",
		lines("x = 1", "return y"),
		["r x = 1", "a return y"],
	);
}
{
	const rows = (before, after) => tableRows(lineDiff(before, after)).map((r) => r.kind[0] + " " + r.text);
	const head = "| a | b |\n|---|---|\n";
	check(
		"a table row changed in a few words is one changed row, marked in the changed cell only",
		rows(head + "| x | sends it |", head + "| x | sends it, and more |"),
		["s | a | b |", "s |---|---|", "c | x | sends <del>it</del><ins>it, and more</ins> |"],
	);
	check(
		"an unchanged cell in it keeps its text with no marks",
		tableRows(lineDiff(head + "| x | sends it |", head + "| x | sends it, and more |"))[2].text.split("|")[1],
		" x ",
	);
	check(
		"rows with nothing in common stay a removed row and an added row, in the old order",
		rows(head + "| x | one |\n| gone | z |", head + "| x | one two |\n| new | row |"),
		["s | a | b |", "s |---|---|", "c | x | one <ins>two</ins> |", "r | gone | z |", "a | new | row |"],
	);
	check(
		"so do rows with a different number of cells",
		rows(head + "| x | one |", head + "| x | one | extra |").map((r) => r[0]),
		["s", "s", "r", "a"],
	);
}
check(
	"so is a changed table, row by row",
	diffMarkdown("| x | y |\n| - | - |\n| 1 | 2 |", "| x | y |\n| - | - |\n| 1 | 3 |")[0].lines.map((l) => l.kind),
	["same", "same", "removed", "added"],
);
check(
	"HTML is never marked inside, only put beside the HTML that replaced it",
	diffMarkdown("<div>a</div>", "<div>b</div>").map((p) => p.kind),
	["replaced"],
);
check(
	"paragraphs with nothing in common are put side by side in order, the extra one on its own",
	diffMarkdown(
		"## Terms\n\n**A widget** = a small part of the page.\n\n**A gizmo** = a larger part.\n",
		"## Terms\n\nSee [GLOSSARY.md](GLOSSARY.md) for the words this page uses.\n",
	).map((p) => [p.kind, p.was && p.was.slice(0, 9), p.text.slice(0, 9)]),
	[
		["same", undefined, "## Terms"],
		["replaced", "**A widge", "See [GLOS"],
		["removed", undefined, "**A gizmo"],
	],
);

check("side by side, each side keeps its own marks", sides("the <del>quick</del><ins>slow</ins> fox"), {
	before: "the <del>quick</del> fox",
	after: "the <ins>slow</ins> fox",
});

check(
	"each block knows its lines on each side",
	diffMarkdown("# T\n\nold words\nmore", "# T\n\n\nnew words\nmore").map(({ kind, before, after }) => [
		kind,
		before,
		after,
	]),
	[
		["same", { start: 1, end: 1 }, { start: 1, end: 1 }],
		["changed", { start: 3, end: 4 }, { start: 4, end: 5 }],
	],
);

check(
	"a list stays one block, with its indented paragraphs and later items, as the preview renders it",
	splitBlocks("Intro\n\n1. One\n\n   More on one\n\n2. Two\n\nAfter"),
	["Intro", "1. One\n\n   More on one\n\n2. Two", "After"],
);

check(
	"a list item added to a changed list keeps its number outside the mark, so it stays a list item",
	wordDiff("8. Reach one", "8. Reach one\n9. Reach two"),
	"8. Reach one\n9. <ins>Reach two</ins>",
);

check(
	"the old side of a list that gained an item has no empty number for it",
	sides("8. Reach one\n9. <ins>Reach two</ins>"),
	{ before: "8. Reach one", after: "8. Reach one\n9. <ins>Reach two</ins>" },
);

{
	const removedItem = wordDiff("- alpha one\n- xray two\n- bravo three", "- alpha one\n- bravo three");
	check("a removed list item is marked whole, on its own line", removedItem, "- alpha one\n- <del>xray two</del>\n- bravo three");
	check("each side of it reads as that side's list", sides(removedItem), {
		before: "- alpha one\n- <del>xray two</del>\n- bravo three",
		after: "- alpha one\n- bravo three",
	});
	const removedLine = wordDiff("line one here\nline two here\nline three here", "line one here\nline three here");
	check("a removed line of a paragraph stays its own line on the old side, and goes on the new", sides(removedLine), {
		before: "line one here\n<del>line two here</del>\nline three here",
		after: "line one here\nline three here",
	});
}

{
	// A list whose old version had a paragraph the new one lost, and a new
	// paragraph in its place: each side has as many lines as its file, each
	// line where the file has it, so the page numbers them and places a
	// comment on a line as the file does
	const before = "1. Water the beds.\n\n   Roses get a full can.\n\n   Herbs get a cup each.\n\n2. Rake the paths.";
	const after = "1. Water the beds.\n   - The front beds\n\n   Neither bed gets a full can.\n\n2. Rake the paths.";
	const part = diffMarkdown(before, after).find((p) => p.kind === "changed");
	const plain = (text) => text.replace(/<\/?(del|ins)>/g, "");
	check("a changed list's new side has the new file's lines, in place", plain(part.sides.after).split("\n"), after.split("\n"));
	check("its old side has the old file's lines, in place", plain(part.sides.before).split("\n"), before.split("\n"));
	check("and only the new side's words are marked on it", part.sides.after.includes("<del>"), false);
}
check("a changed line keeps the spaces of its old side", wordSides("The chosen gardener checks the plant tag", "The gardener checks the tag"), {
	before: "The <del>chosen</del> gardener checks the <del>plant</del> tag",
	after: "The gardener checks the tag",
});
check("a list marker that changed stays outside the mark", wordSides("1. Ask once", "2. Ask twice"), { before: "1. Ask <del>once</del>", after: "2. Ask <ins>twice</ins>" });

check(
	"a block indented under a list item loses the indent its lines share",
	[dedent("    Move a helper\n    into the module."), dedent("    ```\n    a\n      b\n    ```"), dedent("plain")],
	[
		{ text: "Move a helper\ninto the module.", indent: 4 },
		{ text: "```\na\n  b\n```", indent: 4 },
		{ text: "plain", indent: 0 },
	],
);

{
	const before = "# Title\n\nSome  words\nwrapped here.\n\n-   item\n";
	const after = "# Title\n\nSome words wrapped here.\n\n- item\n";
	check(
		"a block whose spaces or line breaks changed is a change, and the same with whitespace hidden, shown as the new file has it",
		[diffMarkdown(before, after).map((p) => p.kind), diffMarkdown(before, after, { ignoreWhitespace: true }).map((p) => [p.kind, p.text])],
		[
			["same", "changed", "changed"],
			[
				["same", "# Title"],
				["same", "Some words wrapped here."],
				["same", "- item"],
			],
		],
	);
	check(
		"a change to the words still shows with whitespace hidden",
		diffMarkdown("A  b c\n", "A b d\n", { ignoreWhitespace: true }).map((p) => p.kind),
		["changed"],
	);
}

{
	const before = "Intro\n\n| | **A** | **B** |\n|---|---|:-:|\n| **Row** | yes | no |\n| **Two** | x | y |\n";
	const after =
		"Intro\n\n|         | **A**   | **B** |\n| ------- | ------- | :---: |\n| **Row** | yes     | no    |\n| **Two** | x       | y     |\n";
	check(
		"a table whose cells were padded and whose separator row got longer is the same with whitespace hidden, shown as the new file has it",
		diffMarkdown(before, after, { ignoreWhitespace: true }).map((p) => [p.kind, p.text]),
		[
			["same", "Intro"],
			["same", after.split("\n\n")[1].trimEnd()],
		],
	);
	check(
		"a separator row whose alignment changed is still a change with whitespace hidden",
		diffMarkdown("| a | b |\n|---|---|\n", "| a | b |\n|---|--:|\n", { ignoreWhitespace: true }).map((p) => p.kind),
		["changed"],
	);
	const edited = after.replace("| x       |", "| z       |");
	check(
		"a padded table with one cell changed shows only that row changed with whitespace hidden",
		diffMarkdown(before, edited, { ignoreWhitespace: true })
			.filter((p) => p.kind !== "same")
			.map((p) => [p.kind, p.block, (p.lines || []).filter((l) => l.kind !== "same").map((l) => [l.kind, l.text])]),
		[
			[
				"changed",
				"table",
				[
					["removed", "| **Two** | x | y |"],
					["added", "| **Two** | z       | y     |"],
				],
			],
		],
	);
}

{
	const { commentableLines } = require("../diff");
	const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
	const changed = lines.slice();
	changed[9] = "changed";
	const added = lines.slice();
	added.splice(20, 0, "new one", "new two");
	check(
		"the lines GitHub takes a comment on are the changed ones and 3 either side, on each side",
		[commentableLines(lines, changed), commentableLines(lines, added)],
		[
			{ left: [[7, 13]], right: [[7, 13]] },
			{ left: [[18, 23]], right: [[18, 25]] },
		],
	);
	check("two texts the same take a comment on no line", commentableLines(lines, lines), { left: [], right: [] });
}

// A table under a list item is part of the list's paragraph of Markdown, so
// is marked as prose is; it must stay a table
{
	const { inlineDiff } = require("../diff");
	const item = (rows) => ["- Every fruit is graded:", "", ...rows.map((r) => "  " + r), "", "  After."].join("\n");
	const before = item(["| Fruit | Hue |", "| ----- | --- |", "| `fig:1` | dark green |", "| `kiwi:2` | bright yellow |"]);
	const after = item([
		"| Fruit (name and grade) | Hue        |",
		"| ---------------------- | ---------- |",
		"| `fig:1@grade:a`        | dark green |",
		"| `kiwi:2@grade:b`       | bright yellow |",
		"| `plum:3@grade:c`       | pale purple skin |",
	]);
	const inline = inlineDiff(before, after);
	const lines = inline.text.split("\n");
	check(
		"a table under a list item keeps its |---| line unmarked when its columns got wider, so it is still a table",
		lines[3],
		"  | ---------------------- | ---------- |",
	);
	check(
		"its changed rows are marked cell by cell and its added row in each cell, so every row starts with its |",
		[lines[2], lines[4], lines[6]],
		[
			"  | Fruit <ins>(name and grade)</ins> | Hue        |",
			"  | <del>`fig:1`</del><ins>`fig:1@grade:a`</ins> | dark green |",
			"  | <ins>`plum:3@grade:c`</ins> | <ins>pale purple skin</ins> |",
		],
	);
	check("and each of its lines is the new text's line it shows", inline.lines, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
	check(
		"side by side, each side keeps its |---| line unmarked and its rows marked cell by cell",
		wordSides(before, after).before.split("\n").slice(2, 6),
		["  | Fruit | Hue |", "  | ----- | --- |", "  | <del>`fig:1`</del> | dark green |", "  | <del>`kiwi:2`</del> | bright yellow |"],
	);
	const removed = inlineDiff(item(["| a | b |", "| - | - |", "| 1 | 2 |", "| 3 | 4 |"]), item(["| a | b |", "| - | - |", "| 3 | 4 |"]));
	check(
		"a removed row is marked in each cell and shows no line of the new text",
		[removed.text.split("\n")[4], removed.lines],
		["  | <del>1</del> | <del>2</del> |", [0, 1, 2, 3, null, 4, 5, 6]],
	);
	const widened = inlineDiff(item(["| a | b |", "| - | - |", "| 1 | 2 |"]), item(["| a | b | c |", "| - | - | - |", "| 1 | 2 | 3 |"]));
	check(
		"a table that gained a column shows the old table, removed, then a blank line and the new one, added",
		widened.text.split("\n").slice(2, 10),
		[
			"  | <del>a</del> | <del>b</del> |",
			"  | - | - |",
			"  | <del>1</del> | <del>2</del> |",
			"",
			"  | <ins>a</ins> | <ins>b</ins> | <ins>c</ins> |",
			"  | - | - | - |",
			"  | <ins>1</ins> | <ins>2</ins> | <ins>3</ins> |",
			"",
		],
	);
	check("with only the new table's lines numbered", widened.lines, [0, 1, null, null, null, null, 2, 3, 4, 5, 6]);
	check(
		"a rewritten header row: the new one stays the header and the old one goes under the |---| line",
		inlineDiff(item(["| x | y |", "| - | - |", "| 1 | 2 |"]), item(["| p | q |", "| - | - |", "| 1 | 2 |"])).text.split("\n").slice(2, 6),
		["  | <ins>p</ins> | <ins>q</ins> |", "  | - | - |", "  | <del>x</del> | <del>y</del> |", "  | 1 | 2 |"],
	);
}

// A table on its own, re-padded wider for a longer cell, as a formatter does
{
	const before = "| Step | What |\n| ---- | ---- |\n| 1.1  | one  |\n| 1.2  | two  |";
	const after = "| Step | What                   |\n| ---- | ---------------------- |\n| 1.1  | one                    |\n| 1.2  | two                    |\n| 1.3  | a much longer last row |";
	const parts = diffMarkdown(before, after);
	check(
		"a table re-padded wider with a row added is one changed table with only that row added",
		[parts.map((p) => [p.kind, p.block]), tableRows(parts[0].lines).map((r) => r.kind)],
		[[["changed", "table"]], ["same", "same", "same", "same", "added"]],
	);
	check(
		"each row keeps its place in the old and new table",
		tableRows(lineDiff("| a |\n| - |\n| 1 |\n| 2 |", "| a |\n| - |\n| 2 |\n| 3 |")).map((r) => [r.kind[0], r.a, r.b]),
		[["s", 0, 0], ["s", 1, 1], ["r", 2, undefined], ["s", 3, 2], ["a", undefined, 3]],
	);
	const keyed = [
		"| Step | Why |\n| - | - |\n| `water-plants` | possibly not needed: light rain is forecast |",
		"| Step | Why |\n| - | - |\n| `water-plants` | needed, or heavy rain forecast: only light rain is forecast, and the beds now need heavy rain |",
	];
	check(
		"a row that keeps its first cell is one changed row, however much of the rest was rewritten",
		tableRows(lineDiff(...keyed)).map((r) => r.kind),
		["same", "same", "changed"],
	);
	check(
		"so its old and new sides mark only the words each has",
		wordSides(...keyed).before.split("\n")[2],
		"| `water-plants` | <del>possibly not needed:</del> light rain is <del>forecast</del> |",
	);
	check(
		"a table whose number of columns changed is the old table beside the new one",
		diffMarkdown("| a | b |\n| - | - |\n| 1 | 2 |", "| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |").map((p) => p.kind),
		["replaced"],
	);
}

// A changed table's rows numbered as their own lines, as the page numbers
// what the renderer records: with VS Code's renderer each row's <tr> has a
// class and the line it starts in the text rendered
{
	const { renderRows } = require("../render");
	const render = async (text) => {
		const lines = text.split("\n");
		const tr = (i, cell) => `<tr data-line="${i}" class="code-line" dir="auto">${lines[i].split("|").slice(1, -1).map((c) => `<${cell}>${c.trim()}</${cell}>`).join("")}</tr>`;
		const body = lines.slice(2).map((_, k) => tr(k + 2, "td")).join("");
		return `<table data-line="0" class="code-line"><thead data-line="0" class="code-line">${tr(0, "th")}</thead><tbody data-line="2" class="code-line">${body}</tbody></table>`;
	};
	const rowsOf = (html) => [...html.matchAll(/<tr([^>]*)>(?:<t[hd]>([^<]*))?/g)].map((m) => [m[2], (m[1].match(/class="([^"]*)"/) || [])[1], (m[1].match(/data-line="(\d+)"/) || [])[1]]);
	(async () => {
		const added = (await renderRows(diffMarkdown("| Step | What |\n| - | - |\n| 1.1 | a |\n| 1.3 | c |", "| Step | What |\n| - | - |\n| 1.1 | a |\n| 1.3 | c |\n| 1.4 | d |"), render))[0];
		check(
			"an added row keeps the class that has the page number it, and its own line",
			rowsOf(added.inline),
			[
				["Step", "code-line", "0"],
				["1.1", "code-line", "2"],
				["1.3", "code-line", "3"],
				["1.4", "added code-line", "4"],
			],
		);
		const removed = (await renderRows(diffMarkdown("| Step | What |\n| - | - |\n| 1.1 | a |\n| 1.2 | b |\n| 1.3 | c |", "| Step | What |\n| - | - |\n| 1.1 | a |\n| 1.3 | c |"), render))[0];
		check(
			"inline, a removed row has no line of the new file, and the rows after it keep theirs",
			rowsOf(removed.inline),
			[
				["Step", "code-line", "0"],
				["1.1", "code-line", "2"],
				["1.2", "removed", undefined],
				["1.3", "code-line", "3"],
			],
		);
		check("so does the body, which would take its first row's number", /<tbody[^>]*data-line/.test(removed.inline), false);
		check(
			"the old side numbers its rows by the old file",
			rowsOf(removed.left).map((r) => r[2]),
			["0", "2", "3", "4"],
		);
		{
			const was = "- Option 1 - defaults\n\n  ```\n  application.yml (DF) + application-west.yml\n  ```";
			const now = was.replace("west", "east");
			const changed = diffMarkdown(was, now)[0];
			check(
				"a changed word in a fenced block under a list item gets no <ins> or <del> in its text",
				[changed.text, changed.sides.before, changed.sides.after].some((text) => /<\/?(ins|del)>/.test(text)),
				false,
			);
			const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
			const asCode = async (text) => `<pre><code><span class="hljs-string">${escape(text).replace(/\(DF\)/, '</span>(DF)<span class="hljs-string">')}</span></code></pre>`;
			const rows = (await renderRows([changed], asCode))[0];
			check("its old side shows the removed word marked, not the tag as text", [/<del>application-west\.yml<\/del>/.test(rows.left), /&lt;del&gt;/.test(rows.left)], [true, false]);
			check("its new side shows the added word marked, not the tag as text", [/<ins>application-east\.yml<\/ins>/.test(rows.right), /&lt;ins&gt;/.test(rows.right)], [true, false]);
			check("inline shows both words marked", [/<del>application-west\.yml<\/del>/.test(rows.inline), /<ins>application-east\.yml<\/ins>/.test(rows.inline)], [true, true]);
			const cut = (await renderRows([{ ...changed, sides: { before: "xa</span>by", after: "" } }], async (text) => text))[0];
			check("a mark a highlighting tag cuts through closes before it and opens again after it", cut.left, "x<del>a</del></span><del>b</del>y");
		}
		console.log(`\n${pass} passed, ${fail} failed`);
		process.exit(fail ? 1 : 0);
	})();
}
