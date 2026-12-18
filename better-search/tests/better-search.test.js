// Checks Better Search's logic that needs no running VS Code: the extension
// is loaded with a stand-in for the vscode module, and its helpers are tested
// directly. Run by test-better-search.sh.
const fs = require("fs");
const Module = require("module");
const path = require("path");

class Position {
	constructor(line, character) {
		Object.assign(this, { line, character });
	}
}
class Range {
	constructor(a, b, c, d) {
		Object.assign(this, { start: new Position(a, b), end: new Position(c, d) });
		this.isSingleLine = a === c;
		this.isEmpty = a === c && b === d;
	}
}

const settings = {};
const vscode = {
	Position,
	Range,
	env: { appRoot: "/Applications/Visual Studio Code.app/Contents/Resources/app" },
	workspace: {
		getConfiguration: (section) => ({
			get: (key) =>
				section === "search" && key === "exclude" ? { "**/node_modules": true, "**/off": false } : settings[key],
		}),
	},
	extensions: {
		all: [
			{
				packageJSON: {
					contributes: {
						languages: [
							{ id: "groovy", extensions: [".groovy", ".gvy"] },
							{ id: "typescriptreact", extensions: [".tsx"] },
							{ id: "json", filenames: ["package.json"], extensions: [".json"] },
							{ id: "dockerfile", filenames: ["Dockerfile"] },
						],
					},
				},
			},
		],
	},
};

const source = path.join(__dirname, "..", "extension.js");
const loader = Module._load;
Module._load = (request, ...rest) =>
	request === "vscode" ? vscode : request === "./colour" ? { colourLines() {} } : loader(request, ...rest);
const ext = new Module(source);
ext.filename = source;
ext.paths = Module._nodeModulePaths(path.dirname(source));
ext._compile(
	`${fs.readFileSync(source, "utf8")}
module.exports = { isTest, shortPath, pathHtml, codeHtml, clipLine, rowText, mapLimit, nameRange, languageOf, iconFor, splitHtml, IMPORT_PATTERN, TEST_FILES };`,
	source,
);
const t = ext.exports;

const { checker } = require("../../test-support/fake-vscode");
const check = checker();

(async () => {
	// Test files, by the default patterns and by a setting.
	for (const [file, expected] of [
		["src/test/groovy/shop/FooSpec.groovy", true],
		["src/main/groovy/shop/Foo.groovy", false],
		["web/src/app.test.ts", true],
		["web/src/__tests__/app.ts", true],
		["pkg/server_test.go", true],
		["app/test_models.py", true],
		["src/latest/Main.java", false],
		["contest/Entry.java", false],
	])
		check(`test file: ${file}`, t.isTest(file), expected);
	settings.testFiles = ["specs/**"];
	check("test files from the setting", [t.isTest("specs/a/b.rb"), t.isTest("src/test/A.java")], [true, false]);
	delete settings.testFiles;

	// Import lines.
	const importLine = new RegExp(t.IMPORT_PATTERN);
	for (const [line, expected] of [
		["import shop.event.Foo", true],
		["  import { a } from 'b'", true],
		["from pkg import Foo", true],
		["using System;", true],
		["#include <stdio.h>", true],
		["use crate::foo;", true],
		["require('x')", true],
		["Foo foo = new Foo()", false],
		["imports.add(Foo)", false],
		["users.add(x)", false],
	])
		check(`import line: ${line}`, importLine.test(line), expected);

	// Short paths.
	check("short path keeps the first folder and the file", t.shortPath("src/main/groovy/shop/Foo.groovy"), "src/.../Foo.groovy");
	check("short path leaves two parts alone", t.shortPath("src/Foo.groovy"), "src/Foo.groovy");
	check(
		"a file cell carries the full path and the short one, the page picking whichever fits",
		t.pathHtml("src/main/<x>/Foo.groovy"),
		'<span class="path-full">src/main/&lt;x&gt;/Foo.groovy</span><span class="path-short">src/.../Foo.groovy</span>',
	);
	check("a path with nothing to shorten is written once", t.pathHtml("src/Foo.groovy"), "src/Foo.groovy");

	// The references header counts in the singular for one.
	const row = (line) => ({ path: "src/Foo.java", line, text: "Bar bar;", from: 0, to: 3 });
	const header = (rows, imports) => (t.splitHtml("Bar", rows, undefined, imports).match(/<header><b>(.*?)<\/b>(?:<span class="hidden-count">(.*?)<\/span>)?/) || []).slice(1);
	check(
		"the references header says one reference and one import in the singular, more in the plural",
		[header([row(1)], 1), header([row(1), row(2)], 2), header([row(1)], 0)],
		[
			["1 reference to Bar", "1 import hidden"],
			["2 references to Bar", "2 imports hidden"],
			["1 reference to Bar", undefined],
		],
	);

	// Code HTML: tokens coloured, the reference marked, text escaped.
	check(
		"code html colours tokens and marks the reference",
		t.codeHtml("void on(Foo e)", 8, 11, [
			{ start: 0, end: 4, color: "#111" },
			{ start: 4, end: 8 },
			{ start: 8, end: 11, color: "#222", bold: true },
			{ start: 11, end: 14 },
		]),
		'<span style="color: #111">void</span> on(<mark><span style="color: #222; font-weight: bold">Foo</span></mark> e)',
	);
	check("code html without tokens", t.codeHtml("a < b", 4, 5), "a &lt; <mark>b</mark>");

	// Long lines (minified code): cut to the part around the match.
	const short = "  return Foo;";
	check("a line that fits is kept whole, its indent trimmed", t.rowText(short, 9, 12), { text: "return Foo;", from: 7, to: 10 });
	const long = "x".repeat(5000) + "Foo" + "y".repeat(5000);
	const clipped = t.rowText(long, 5000, 5003);
	check(
		"a long line keeps 400 characters around the match, marked as cut on both ends",
		[clipped.text.length, clipped.text.startsWith("…"), clipped.text.endsWith("…"), clipped.text.slice(clipped.from, clipped.to)],
		[402, true, true, "Foo"],
	);
	const atStart = t.clipLine("Foo" + "y".repeat(5000), 0, 3);
	check("a match at the start of a long line is cut at the end only", [atStart.text.length, atStart.from, atStart.to, atStart.text.endsWith("…")], [401, 0, 3, true]);
	const atEnd = t.clipLine("y".repeat(5000) + "Foo", 5000, 5003);
	check("a match at the end of a long line is cut at the start only", [atEnd.text.length, atEnd.text.slice(atEnd.from, atEnd.to)], [401, "Foo"]);
	check("a preview line with no match is cut after 400 characters", t.clipLine(long, -1, -1).text.length, 401);
	check(
		"code html for a long line's tokens, each found in order",
		t.codeHtml("ab cd", 3, 5, [
			{ start: 0, end: 2, color: "#111" },
			{ start: 2, end: 3 },
			{ start: 3, end: 5, color: "#222" },
		]),
		'<span style="color: #111">ab</span> <mark><span style="color: #222">cd</span></mark>',
	);

	// Parallel reads keep order and respect the limit.
	for (const limit of [0, 2]) {
		let live = 0;
		let peak = 0;
		const out = await t.mapLimit([3, 1, 2], limit, async (n) => {
			peak = Math.max(peak, ++live);
			await new Promise((r) => setTimeout(r, n * 5));
			live--;
			return n * 10;
		});
		check(`parallel reads, limit ${limit}`, { out, peak }, { out: [30, 10, 20], peak: limit || 3 });
	}

	// Declared names: the first word of names like "Foo extends Bar".
	const doc = (text) => ({ lineAt: (n) => ({ text: text.split("\n")[n] }), getText: () => "" });
	const range = (r) => r && [r.start.line, r.start.character, r.end.character];
	check(
		"declared name from a whole-line symbol",
		range(t.nameRange(doc("class Foo extends Bar {"), { name: "Foo extends Bar", location: { range: new Range(0, 0, 3, 0) } })),
		[0, 6, 9],
	);
	check(
		"declared name of a method",
		range(t.nameRange(doc("  def save(x) {"), { name: "save", location: { range: new Range(0, 0, 2, 0) } })),
		[0, 6, 10],
	);

	// Languages from file names.
	check(
		"language from extension and file name",
		["/a/Foo.groovy", "/a/App.tsx", "/a/package.json", "/a/Dockerfile", "/a/x.unknown"].map((p) => t.languageOf(p)),
		["groovy", "typescriptreact", "json", "dockerfile", "plaintext"],
	);

	// Icons: file name, then the longest extension, then the language.
	const theme = {
		fileNames: { "package.json": "npm" },
		fileExtensions: { "test.ts": "test", ts: "ts" },
		languageIds: { groovy: "grails" },
		file: "default",
	};
	check(
		"icon lookup order",
		[["package.json"], ["a.test.ts"], ["b.ts"], ["Foo.groovy", "groovy"], ["x.zzz"]].map(([p, l]) => t.iconFor(theme, p, l)),
		["npm", "test", "ts", "grails", "default"],
	);

	// Find in Files: ripgrep's arguments and positions.
	const search = require(path.join(__dirname, "..", "search.js"));
	const args = search.rgArgs({ query: "Foo", wholeWord: true, files: "*.groovy, !*Spec.groovy" });
	check(
		"search: toggles become ripgrep flags",
		["--ignore-case", "--word-regexp", "--fixed-strings"].every((f) => args.includes(f)),
		true,
	);
	check(
		"search: your file patterns come before the excludes",
		args.filter((a, i) => args[i - 1] === "--glob"),
		["*.groovy", "!*Spec.groovy", "!**/.git", "!**/node_modules"],
	);
	check("search: files are read in path order", args.join(" ").includes("--sort path"), true);
	check("search: regex and match case drop their flags", search.rgArgs({ query: "a.b", regex: true, matchCase: true }).includes("--fixed-strings"), false);
	check("search: byte positions become character positions", search.charOffset("é Foo", 3), 2);
	const offset = search.charOffsets("é Foo é Foo");
	check("search: positions in one line, counted on from the last", [offset(3), offset(6), offset(10), offset(13)], [2, 5, 8, 11]);
	check("search: an ASCII line's positions are its bytes", search.charOffsets("a Foo")(2), 2);

	// A minified file: one line of megabytes, matching thousands of times.
	const minified = fs.mkdtempSync(path.join(require("os").tmpdir(), "better-search-"));
	fs.writeFileSync(path.join(minified, "app.min.js"), "var é=1;".repeat(200000));
	// The time the extension's own thread spends working between two turns of
	// its event loop, which a loaded machine's waits for a turn don't add to
	const cpuMs = () => {
		const { user, system } = process.cpuUsage();
		return (user + system) / 1000;
	};
	const started = cpuMs();
	let blocked = 0;
	let last = cpuMs();
	const watch = setInterval(() => {
		blocked = Math.max(blocked, cpuMs() - last);
		last = cpuMs();
	}, 5);
	const found = await search.runRg(minified, { query: "=1" }).done;
	clearInterval(watch);
	fs.rmSync(minified, { recursive: true, force: true });
	check(
		"search: a minified line stops at the cap, its matches at the right characters",
		[found.matches.length, found.more, found.matches[1].start, found.matches[1999].text.slice(found.matches[1999].start, found.matches[1999].end)],
		[2000, true, 13, "=1"],
	);
	check("search: reading a minified line never holds up the extension for a second", blocked < 1000 && cpuMs() - started < 10000, true);
	check(
		"comments: plain text is taken as written, whole word and case honoured, a bad pattern matches nothing",
		[
			search.matcher({ query: "a.b" })("xa.by"),
			search.matcher({ query: "a.b" })("axb"),
			search.matcher({ query: "a.b", regex: true })("axb"),
			search.matcher({ query: "bar", wholeWord: true })("barbara bar"),
			search.matcher({ query: "Bar", matchCase: true })("bar"),
			search.matcher({ query: "(", regex: true }),
		],
		[[1, 4], undefined, [0, 3], [8, 11], undefined, undefined],
	);
	check(
		"whole word matches as ripgrep's does: no letter, digit or _ either side of the match, even when it starts or ends with a mark or a letter outside English",
		[
			search.matcher({ query: "foo.", wholeWord: true })("call foo. now"),
			search.matcher({ query: "foo.", wholeWord: true })("foo.bar"),
			search.matcher({ query: "foo.", wholeWord: true })("xfoo. y"),
			search.matcher({ query: "caf", wholeWord: true })("café"),
		],
		[[5, 9], undefined, undefined, undefined],
	);
	check(
		"regex: removed lines and comments take ripgrep's syntax where JavaScript's differs, and (?x) still matches nothing",
		[
			search.matcher({ query: "(?i)foo", regex: true, matchCase: true })("a FOO b"),
			search.matcher({ query: "foo(?i)bar|baz", regex: true, matchCase: true })("x BAZ"),
			search.matcher({ query: "foo(?i)bar|baz", regex: true, matchCase: true })("FOObar"),
			search.matcher({ query: "(?P<n>a)\\x{42}", regex: true, matchCase: true })("xaB"),
			search.matcher({ query: "\\Afoo\\z", regex: true })("foo"),
			search.matcher({ query: "[[:digit:]]+", regex: true })("ab12c"),
			search.matcher({ query: "(?-i)Foo", regex: true })("foo"),
			search.matcher({ query: "(?x) a b", regex: true }),
			search.replacementFor("FOO", { query: "(?i)(foo)", regex: true, matchCase: true, replace: "<$1>" }),
		],
		[[2, 5], [2, 5], undefined, [1, 3], [0, 3], [2, 4], undefined, undefined, "<FOO>"],
	);
	check(
		"regex: \\w, \\d and \\b take letters and digits outside English, as ripgrep's do, while [[:alpha:]] and the other bracket classes take English ones only",
		[
			search.matcher({ query: "[[:alpha:]]+", regex: true })("naïve"),
			search.matcher({ query: "[[:alnum:]]+", regex: true })("naïve"),
			search.matcher({ query: "\\bcaf\\b", regex: true })("café"),
			search.matcher({ query: "caf\\B", regex: true })("café"),
			search.matcher({ query: "\\w+", regex: true })("-naïve b"),
			search.matcher({ query: "[\\w]+", regex: true })("naïve"),
			search.matcher({ query: "[[:word:]]+", regex: true })("naïve"),
			search.matcher({ query: "\\W", regex: true })("naïve x"),
			search.matcher({ query: "\\d+", regex: true })("x ٣4"),
			search.matcher({ query: "\\bfoo\\b", regex: true })("a foo b"),
		],
		[[0, 2], [0, 2], undefined, [0, 3], [1, 6], [0, 5], [0, 2], [5, 6], [2, 4], [2, 5]],
	);
	check(
		"replace: plain text, regex groups, and no replace box",
		[
			search.replacementFor("Foo", { query: "Foo", replace: "Bar" }),
			search.replacementFor("fooBar", { query: "foo(\\w+)", regex: true, replace: "$1Baz" }),
			search.replacementFor("Foo", { query: "Foo", replace: null }),
		],
		["Bar", "BarBaz", undefined],
	);
	check(
		"replace: a regex search's replace box reads as VS Code's own search does: $0 is the whole match, \\n a new line, \\t a tab, \\\\ a backslash, and $$0 a dollar and a 0",
		[
			search.replacementFor("foo", { query: "fo+", regex: true, replace: "[$0]" }),
			search.replacementFor("foo", { query: "f(o+)", regex: true, replace: "a\\nb\\t$1" }),
			search.replacementFor("foo", { query: "foo", regex: true, replace: "c:\\\\x" }),
			search.replacementFor("foo", { query: "foo", regex: true, replace: "$$0" }),
			search.replacementFor("foo", { query: "foo", replace: "[$0]\\n" }),
		],
		["[foo]", "a\nb\too", "c:\\x", "$0", "[$0]\\n"],
	);
	check(
		"replace: \\u, \\l, \\U and \\L before a group change its case as VS Code's own search does, and stay as written anywhere else",
		[
			search.replacementFor("foo bar", { query: "(\\w+) (\\w+)", regex: true, replace: "\\u$1 \\U$2" }),
			search.replacementFor("FOO BAR", { query: "(\\w+) (\\w+)", regex: true, replace: "\\l$1-\\L$2" }),
			search.replacementFor("fooBAR", { query: "(\\w+)", regex: true, replace: "\\u\\L$1" }),
			search.replacementFor("foo", { query: "(foo)", regex: true, replace: "\\uabc $1" }),
			search.replacementFor("a$b", { query: "(a\\$b)", regex: true, replace: "\\U$1" }),
			search.replacementFor("foo", { query: "(foo)", regex: true, replace: "$$\\u$1" }),
			search.replacementFor("foo", { query: "(foo)", replace: "\\u$1" }),
		],
		["Foo BAR", "fOO-bar", "Foobar", "\\uabc foo", "A$B", "$Foo", "\\u$1"],
	);
	check(
		"replace: a pattern that needs the text around its match (\\B, a look behind or ahead) is matched in its line, not in the matched text alone",
		[
			search.replacementFor("bar", { query: "\\B(ba)r", regex: true, replace: "<$1>" }, { line: "foobar", start: 3 }),
			search.replacementFor("bar", { query: "(?<=foo)(b)ar", regex: true, replace: "$1$1" }, { line: "foobar", start: 3 }),
			search.replacementFor("foo", { query: "(foo)(?=bar)", regex: true, replace: "\\U$1" }, { line: "foobar", start: 0 }),
			search.replacementFor("bar", { query: "\\B(ba)r", regex: true, replace: "<$1>" }, { line: "foobar", start: 0 }),
		],
		["<ba>", "bb", "FOO", "bar"],
	);
	check(
		"replace: rows show the old text struck out and the new text after it",
		t.codeHtml("a Foo b", 2, 5, undefined, "Bar"),
		"a <mark><del>Foo</del></mark><ins>Bar</ins> b",
	);
	check(
		"removed lines: each '-' line of a diff by its old file and line, a removed line starting '--' taken as a line, not a file header",
		search.parseRemoved(
			[
				"diff --git a/a.sql b/a.sql",
				"index 1..2 100644",
				"--- a/a.sql",
				"+++ b/a.sql",
				"@@ -2,2 +2,0 @@",
				"--- a comment",
				"-select 1;",
				"@@ -9 +7 @@",
				"-old",
				"+new",
				"\\ No newline at end of file",
				"diff --git a/new.txt b/new.txt",
				"--- /dev/null",
				"+++ b/new.txt",
				"@@ -0,0 +1 @@",
				"+added",
			].join("\n"),
		),
		[
			{ path: "a.sql", line: 1, text: "-- a comment" },
			{ path: "a.sql", line: 2, text: "select 1;" },
			{ path: "a.sql", line: 8, text: "old" },
		],
	);
	check(
		"removed lines: a path with a space in it, which git ends with a tab on its --- line, is the file's own path",
		search.parseRemoved(["diff --git a/my notes.txt b/my notes.txt", "--- a/my notes.txt\t", "+++ b/my notes.txt\t", "@@ -2 +1,0 @@", "-beta"].join("\n")),
		[{ path: "my notes.txt", line: 1, text: "beta" }],
	);
	check(
		"removed lines: a submodule's old commit, which git shows as a '-Subproject commit' line, is no removed line",
		search.parseRemoved(
			[
				"diff --git a/lib b/lib",
				"index 3de3b21..9699c8f 160000",
				"--- a/lib",
				"+++ b/lib",
				"@@ -1 +1 @@",
				"-Subproject commit 3de3b21701eca8f0f7c33274b466f5fd0c5a9e80",
				"+Subproject commit 9699c8f04a277e3576a14d21414693682ba7e009",
				"diff --git a/gone b/gone",
				"deleted file mode 160000",
				"index 3de3b21..0000000",
				"--- a/gone",
				"+++ /dev/null",
				"@@ -1 +0,0 @@",
				"-Subproject commit 3de3b21701eca8f0f7c33274b466f5fd0c5a9e80",
				"diff --git a/a.txt b/a.txt",
				"index 1..2 100644",
				"--- a/a.txt",
				"+++ b/a.txt",
				"@@ -1 +0,0 @@",
				"-Subproject commit is just text here",
				"diff --git a/was-file b/was-file",
				"old mode 100644",
				"new mode 160000",
				"--- a/was-file",
				"+++ b/was-file",
				"@@ -1 +1 @@",
				"-a line of the file it was",
				"+Subproject commit 9699c8f04a277e3576a14d21414693682ba7e009",
			].join("\n"),
		),
		[
			{ path: "a.txt", line: 0, text: "Subproject commit is just text here" },
			{ path: "was-file", line: 0, text: "a line of the file it was" },
		],
	);
	{
		const keep = search.pathFilter("*.groovy, !*Spec.groovy", ["**/build"]);
		check(
			"removed lines: the files box's patterns pick files at any depth, a ! leaves some out, and excluded folders stay out",
			["src/A.groovy", "src/ASpec.groovy", "A.groovy", "src/A.java", "build/B.groovy", "x/build/B.groovy"].map(keep),
			[true, false, true, false, false, false],
		);
		const docs = search.pathFilter("docs/**/*.md", []);
		check("a pattern with a folder in it is matched from the top", ["docs/a/b.md", "docs/b.md", "src/docs/b.md"].map(docs), [true, true, false]);
		check(
			"a pattern keeps the files it names, as ripgrep's does, not every file in a folder it names, while a ! still leaves out a whole folder",
			[
				...["a.js", "lib.js/readme.md", "src/x.js"].map(search.pathFilter("*.js", [])),
				...["src/test/b.txt", "test"].map(search.pathFilter("test", [])),
				...["src/c.txt", "src/test/b.txt"].map(search.pathFilter("src/*.txt", [])),
				search.pathFilter("src/", [])("src/c.txt"),
				search.pathFilter("!*.js", [])("lib.js/readme.md"),
			],
			[true, false, true, false, true, true, false, false, false],
		);
	}

	check.done();
})();
