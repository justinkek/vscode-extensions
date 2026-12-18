// The files the extensions draw as rendered Markdown, by name: .md, .mdx and
// .markdown
const MARKDOWN_FILE = /\.(md|mdx|markdown)$/i;

const isMarkdownFile = (file) => MARKDOWN_FILE.test(String(file || ""));
const isMdxFile = (file) => /\.mdx$/i.test(String(file || ""));
const withoutMarkdownExtension = (file) => String(file).replace(MARKDOWN_FILE, "");

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const INDENTED = /^( {4}|\t)/;
const COMPONENT_TAG = /<(?=\/?[A-Z])/g;

// A line with each component tag shown as text, outside its code spans: a
// run of backticks up to the next run of the same length
function outsideCodeSpans(line) {
	let out = "";
	let at = 0;
	const runs = /`+/g;
	let run;
	while ((run = runs.exec(line))) {
		const closing = new RegExp(`(?<!\`)${run[0]}(?!\`)`, "g");
		closing.lastIndex = run.index + run[0].length;
		const end = closing.exec(line);
		if (!end) continue;
		out += line.slice(at, run.index).replace(COMPONENT_TAG, "&lt;") + line.slice(run.index, end.index + end[0].length);
		at = runs.lastIndex = end.index + end[0].length;
	}
	return out + line.slice(at).replace(COMPONENT_TAG, "&lt;");
}

// An .mdx file's text made plain Markdown with the same lines: a JSX
// component's tags (a name starting with a capital, <Callout> or </Callout>)
// shown as the text they are, outside fenced and indented code blocks and
// code spans. Its import and export lines are already plain text.
function mdxAsText(text) {
	let fence = null;
	let blank = true;
	let indented = false;
	return String(text)
		.split("\n")
		.map((line) => {
			const opens = line.match(FENCE);
			if (fence) {
				if (opens && opens[1][0] === fence[0] && opens[1].length >= fence.length && !line.slice(opens[0].length).trim()) fence = null;
				return line;
			}
			const empty = !line.trim();
			indented = !empty && INDENTED.test(line) && (blank || indented);
			blank = empty;
			if (indented || empty) return line;
			if (opens) {
				fence = opens[1];
				return line;
			}
			return outsideCodeSpans(line);
		})
		.join("\n");
}

module.exports = { MARKDOWN_FILE, isMarkdownFile, isMdxFile, withoutMarkdownExtension, mdxAsText };
