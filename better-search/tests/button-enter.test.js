// Checks that Enter on one of the search's buttons presses it, rather than
// opening the selected match and closing the search.
const { project, show } = require("./search-window");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();

(async () => {
	const p = project({ "a.java": "Bar one;\n" });
	await p.fake.run("betterSearch.replace");
	const view = await show(p.fake.panels[0]);
	try {
		await view.type("#query", "Bar");
		await view.wait(300);
		await view.send({ type: "results", html: '<tr class="row" data-i="0"><td class="file">a.java</td><td class="num">1</td><td class="code">Bar</td></tr>', count: 1 });
		await view.key("Enter", "#matchCase");
		check("Enter on Match Case turns it on", [await view.page(`return document.getElementById("matchCase").classList.contains("on");`), (await view.sent("open")).length], [true, 0]);
		await view.wait(300);
		await view.send({ type: "results", html: '<tr class="row" data-i="0"><td class="file">a.java</td><td class="num">1</td><td class="code">Bar</td></tr>', count: 1 });
		await view.key("Enter", "#replaceAll");
		check("Enter on Replace All presses it", [(await view.sent("replaceAll")).length, (await view.sent("open")).length], [1, 0]);
		await view.key("Enter", "#query");
		check("Enter in the search box opens the match", (await view.sent("open")).length, 1);
	} finally {
		await view.finish();
		p.remove();
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
