// In real VS Code, hidden: a PDF opened as any file is opens in the PDF
// viewer, not as a binary file, and its page draws every page with its text.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { start } = require("../../test-support/hidden-vscode");
const { checker } = require("../../test-support/fake-vscode");
const { makePdf } = require("./make-pdf");

const check = checker();
const LINES = ["Alpha page one", "Bravo page two"];

(async () => {
	const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pdf-viewer-vscode.")));
	const folder = path.join(base, "folder");
	fs.mkdirSync(folder);
	const pdf = path.join(folder, "two pages.pdf");
	fs.writeFileSync(pdf, makePdf(LINES));
	const answer = path.join(base, "answer.json");
	const tests = path.join(base, "run.js");
	fs.writeFileSync(
		tests,
		`exports.run = async () => {
			const vscode = require("vscode");
			const fs = require("fs");
			const uri = vscode.Uri.file(${JSON.stringify(pdf)});
			const said = {};
			try {
				await vscode.commands.executeCommand("vscode.open", uri);
				const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
				said.viewType = tab && tab.input && tab.input.viewType;
				const viewer = vscode.extensions.getExtension("justinkek.pdf-viewer-kek");
				for (const started = Date.now(); Date.now() - started < 30000 && !(viewer.isActive && viewer.exports.drawn(uri)); ) await new Promise((r) => setTimeout(r, 200));
				said.drawn = viewer.isActive ? viewer.exports.drawn(uri) : undefined;
				// A comment on the second page's line, as its page sends one
				const wait = async (test) => { for (const started = Date.now(); Date.now() - started < 30000 && !test(); ) await new Promise((r) => setTimeout(r, 200)); };
				viewer.exports.comment(uri, { type: "add", page: 2, quote: "Bravo page two", box: { x: 0.05, y: 0.07, width: 0.9, height: 0.07 }, body: "Check this" });
				await wait(() => (viewer.exports.drawn(uri).threads || []).length);
				said.added = viewer.exports.drawn(uri).threads;
				// Closed and opened again: the comment comes back on its page and text
				await vscode.commands.executeCommand("workbench.action.closeAllEditors");
				await wait(() => !viewer.exports.drawn(uri));
				await vscode.commands.executeCommand("vscode.open", uri);
				await wait(() => viewer.exports.drawn(uri) && viewer.exports.drawn(uri).threads);
				said.reopened = viewer.exports.drawn(uri).threads;
			} catch (err) {
				said.error = err.message;
			}
			fs.writeFileSync(${JSON.stringify(answer)}, JSON.stringify(said));
		};`,
	);
	const hidden = await start({ extension: path.join(__dirname, ".."), tests, folder, dir: path.join(base, "run"), quitAfterMs: 90000 });
	for (const started = Date.now(); !fs.existsSync(answer) && Date.now() - started < 90000; ) await new Promise((r) => setTimeout(r, 200));
	await hidden.stop();
	let said = {};
	try {
		said = JSON.parse(fs.readFileSync(answer, "utf8"));
	} catch {}
	check("the run finished without an error", said.error, undefined);
	check("the page reports no problem", said.drawn && said.drawn.problem, undefined);
	check("a PDF opens in the PDF viewer", said.viewType, "pdfViewer.file");
	check("its page lays out every page", said.drawn && said.drawn.pages, LINES.length);
	check("each page's text is laid over it, so it can be selected and found", said.drawn && said.drawn.text.map((t) => t.trim()), LINES);
	const where = (threads) => (threads || []).map((t) => [t.number, t.page, t.text]);
	check("a comment added shows as thread 1 on its page's text", where(said.added), [[1, 2, "Bravo page two"]]);
	check("closed and opened again, the comment is back on its page's text", where(said.reopened), [[1, 2, "Bravo page two"]]);
	fs.rmSync(base, { recursive: true, force: true });
	check.done();
})();
