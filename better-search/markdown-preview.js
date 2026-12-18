// A Markdown file in the preview, drawn by Markdown Diff as its own rendered
// page draws it (markdownDiff.previewPage): the same line numbers, pinned
// heading, margins and styles, shown read-only in a frame. Each file's page
// is made once while its text stays the same, so moving through its matches
// only scrolls the frame.

const { isMarkdownFile } = require("../shared/markdown-file");

const isMarkdown = (filePath, languageId) => languageId === "markdown" || isMarkdownFile(filePath);

// The pages made, newest last, by file: { id, text, html }. id names the
// page to the view, which keeps the last one it was sent
const KEPT = 20;
const pages = new Map();
let ids = 0;
function pageFor(key, text, make) {
	const kept = pages.get(key);
	if (kept && kept.text === text) {
		pages.delete(key);
		pages.set(key, kept);
		return kept;
	}
	const entry = { id: ++ids, text, html: Promise.resolve().then(make) };
	entry.html.then(
		(html) => typeof html !== "string" && pages.get(key) === entry && pages.delete(key),
		() => pages.get(key) === entry && pages.delete(key),
	);
	pages.delete(key);
	pages.set(key, entry);
	while (pages.size > KEPT) pages.delete(pages.keys().next().value);
	return entry;
}

module.exports = { isMarkdown, pageFor };
