// Checks that Enter on a row of the last search, while the next one runs,
// leaves the search open rather than closing it with nothing opened.
const { project } = require("./search-window");
const { until, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();

(async () => {
	const p = project({ "a.java": "Bar one;\n" });
	await p.fake.run("betterSearch.search");
	const [panel] = p.fake.panels;
	const results = () => panel.posted.filter((m) => m.type === "results").length;
	const search = { type: "search", query: "Bar", files: "", matchCase: true, wholeWord: false, regex: false, replace: null };
	panel.receive(search);
	await until(() => results() === 1);
	panel.receive(search);
	await panel.receive({ type: "open", index: 0 });
	check("Enter before the next search has answered keeps the search open", !!panel.disposed, false);
	await until(() => results() === 2);
	await panel.receive({ type: "open", index: 0 });
	await settle();
	check("Enter after it opens the match and closes the search", [!!panel.disposed, p.fake.shown.length], [true, 1]);
	p.remove();
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
