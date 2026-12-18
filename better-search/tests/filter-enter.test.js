// Checks that Enter in the references view opens nothing when the filter
// leaves no row, and the selected row otherwise.
const { project, show } = require("./search-window");
const { settle, checker } = require("../../test-support/fake-vscode");

const check = checker();

(async () => {
	const p = project({ "a.java": "class Bar {}\nBar one;\nBar two;\n" }, { character: 7 });
	p.fake.commandResults["vscode.executeReferenceProvider"] = () => [p.at("a.java", 1, 0, 3), p.at("a.java", 2, 0, 3)];
	await p.fake.run("betterSearch.split");
	await settle();
	const view = await show(p.fake.panels[0]);
	try {
		await view.type("#filter", "no such code");
		await view.key("Enter", "#filter");
		check("Enter with no row left by the filter opens nothing", await view.sent("open"), []);
		await view.type("#filter", "two");
		await view.key("Enter", "#filter");
		check("Enter opens the row the filter leaves", await view.sent("open"), [{ type: "open", index: 1 }]);
	} finally {
		await view.finish();
		p.remove();
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
