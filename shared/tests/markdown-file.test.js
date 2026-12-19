// An .mdx file is Markdown wherever the extensions draw Markdown rendered,
// its component tags shown as the text they are
const fs = require("fs");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
const { userFile } = require("../../test-support/user-config");

const check = checker();
const extensions = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(file, "utf8");
const shared = path.join(extensions, "shared", "markdown-file.js");

check("shared/markdown-file.js says which files are Markdown", fs.existsSync(shared), true);
const { isMarkdownFile, withoutMarkdownExtension, mdxAsText } = fs.existsSync(shared) ? require(shared) : {};

if (isMarkdownFile) {
	check(
		"Markdown files by name",
		["a.md", "docs/b.mdx", "c.markdown", "D.MDX", "e.txt", "f.mdxx", "g.html"].map((f) => `${f} ${isMarkdownFile(f)}`),
		["a.md true", "docs/b.mdx true", "c.markdown true", "D.MDX true", "e.txt false", "f.mdxx false", "g.html false"],
	);
	check("an exported .mdx file's name drops .mdx", withoutMarkdownExtension("guide.mdx"), "guide");

	const mdx = [
		'import { Callout } from "../components"',
		"export const meta = { title: 'Guide' }",
		"",
		"# Guide",
		"",
		'<Callout type="warn">',
		"Some **bold** text, <b>html</b> and `<Inline />` code",
		"</Callout>",
		"",
		"<Chart data={points} />",
		"",
		"```jsx",
		"<Callout>in a fence</Callout>",
		"```",
	].join("\n");
	check(
		"component tags in an indented code block or a longer code span stay as they are",
		mdxAsText(["Tabs:", "", "    <TabItem>one</TabItem>", "    <Tabs />", "", "Use ``<TabItem>` x`` around <Tabs>"].join("\n")).split("\n"),
		["Tabs:", "", "    <TabItem>one</TabItem>", "    <Tabs />", "", "Use ``<TabItem>` x`` around &lt;Tabs>"],
	);
	check("an indented line inside a paragraph is not code", mdxAsText("Text\n    <Callout>").split("\n")[1], "    &lt;Callout>");
	const shown = mdxAsText(mdx);
	check("the text keeps its lines, so line numbers and comments stay put", shown.split("\n").length, mdx.split("\n").length);
	check(
		"component tags show as text, HTML, code spans and code blocks stay as they are",
		shown.split("\n"),
		[
			'import { Callout } from "../components"',
			"export const meta = { title: 'Guide' }",
			"",
			"# Guide",
			"",
			'&lt;Callout type="warn">',
			"Some **bold** text, <b>html</b> and `<Inline />` code",
			"&lt;/Callout>",
			"",
			"&lt;Chart data={points} />",
			"",
			"```jsx",
			"<Callout>in a fence</Callout>",
			"```",
		],
	);
}

const sources = (function walk(dir) {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		if (e.name === "node_modules" || e.name === "tests" || e.name === "test-support") return [];
		const full = path.join(dir, e.name);
		return e.isDirectory() ? walk(full) : e.name.endsWith(".js") ? [full] : [];
	});
})(extensions);
check(
	"no extension decides Markdown by its own pattern that leaves out .mdx",
	sources.filter((file) => /md\|markdown/.test(read(file))).map((file) => path.relative(extensions, file)),
	[],
);
check(
	"every place Markdown Diff renders a file renders an .mdx file's component tags as text",
	sources
		.filter((file) => file.includes(`${path.sep}markdown-diff${path.sep}`) && /markdown\.api\.render/.test(read(file)) && !/mdxAsText/.test(read(file)))
		.map((file) => path.relative(extensions, file)),
	[],
);

const manifest = JSON.parse(read(path.join(extensions, "markdown-diff", "package.json")));
const selector = manifest.contributes.customEditors.find((e) => e.viewType === "markdownDiff.file").selector.map((s) => s.filenamePattern);
check("the rendered page opens .mdx files", selector.includes("*.mdx"), true);
const whens = JSON.stringify(manifest.contributes.menus).match(/"when":"[^"]*"/g) || [];
check(
	"every menu shown for Markdown files is shown for .mdx files",
	whens.filter((w) => /resourceLangId == markdown|resourceExtname =~/.test(w) && !/mdx/.test(w)),
	[],
);

const settings = userFile("settings.json") && read(userFile("settings.json"));
if (settings) check(
	"an .mdx file opens rendered, as an .md file does",
	["*.mdx", "git:/**/*.mdx", "markdownDiff-git:/**/*.mdx", "pullRequests-git:/**/*.mdx"].filter((key) => !settings.includes(`"${key}":`)),
	[],
);
check.done();
