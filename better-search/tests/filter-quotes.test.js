// Checks that the references view's filter finds code after a quotation mark.
const { project, show } = require("./search-window");
const { settle, checker } = require("../../test-support/fake-vscode");

const check = checker();

(async () => {
	const p = project({ "a.java": 'class Bar {}\nlog("Bar", tail);\nlog("Bar", other);\n' }, { character: 7 });
	p.fake.commandResults["vscode.executeReferenceProvider"] = () => [p.at("a.java", 1, 5, 8), p.at("a.java", 2, 5, 8)];
	await p.fake.run("betterSearch.split");
	await settle();
	const view = await show(p.fake.panels[0]);
	try {
		await view.type("#filter", "tail");
		const left = await view.page(`return [...document.querySelectorAll(".row:not(.hidden)")].map((r) => r.querySelector(".code").textContent);`);
		check("a filter on code after a quotation mark keeps the rows that have it", left, ['log("Bar", tail);']);
		const names = await view.page(`return [...document.querySelector(".row").attributes].map((a) => a.name);`);
		check("and code adds nothing else to its row", names, ["class", "data-i", "data-search"]);
	} finally {
		await view.finish();
		p.remove();
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
