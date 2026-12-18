// Checks that a search finding nothing shows no preview, after a Markdown
// file's rendered page as after a file's lines.
const { project, show } = require("./search-window");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();

(async () => {
	const p = project({ "a.java": "Bar one;\n" });
	await p.fake.run("betterSearch.search");
	const view = await show(p.fake.panels[0]);
	try {
		const none = { type: "results", html: '<tr class="empty"><td colspan="3">No matches</td></tr>', count: 0 };
		const shown = () => view.page(`return [document.getElementById("previewPage").hidden, document.getElementById("previewBody").textContent, document.getElementById("previewPath").textContent];`);
		const page = { type: "preview", markdown: { page: 1, line: 0, match: "" }, html: '<html style=""><head></head><body class="vscode-body"><p>Guide</p></body></html>', path: "guide.md" };
		await view.send(page);
		check("a Markdown match previews as its rendered page", await shown(), [false, "", "guide.md"]);
		await view.send(none);
		check("a search with no matches after it hides that page", await shown(), [true, "", ""]);
		await view.send({ ...page, html: undefined });
		check("which shows again for a match in it", await shown(), [false, "", "guide.md"]);
	} finally {
		await view.finish();
		p.remove();
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
