// Checks that after Replace the list selects the match now at the place
// Replace was pressed, or the last one, rather than going back to the first.
const fs = require("fs");
const path = require("path");
const { project, show } = require("./search-window");
const { until, checker } = require("../../test-support/fake-vscode");

const check = checker();

(async () => {
	const p = project({ "a.java": "Bar one\nBar two\nBar three\n" });
	await p.fake.run("betterSearch.replace");
	const [panel] = p.fake.panels;
	const results = () => panel.posted.filter((m) => m.type === "results");
	const listing = async (text) => {
		fs.writeFileSync(path.join(p.root, "a.java"), text);
		const before = results().length;
		panel.receive({ type: "search", query: "Bar", files: "", matchCase: true, wholeWord: false, regex: false, replace: "New" });
		await until(() => results().length > before);
		return results().pop();
	};
	const three = await listing("Bar one\nBar two\nBar three\n");
	const secondGone = await listing("Bar one\nNew two\nBar three\n");
	const lastGone = await listing("Bar one\nBar two\nNew three\n");

	const view = await show(panel);
	try {
		const selected = () => view.page(`return [window.betterSearchApi.active(), Number(document.querySelector(".row.active .num").textContent)];`);
		const pick = (i) => view.page(`document.querySelectorAll(".row")[${i}].click(); return true;`);
		await view.type("#query", "Bar");
		await view.wait(300);
		await view.send(three);
		await view.type("#replace", "New");
		await view.wait(300);
		await view.send(three);

		await pick(1);
		await view.key("Enter", "#replace");
		check("Replace on the second match sends it", (await view.sent("replaceOne")).map((m) => m.index), [1]);
		await view.send(secondGone);
		check("the list searched again selects the match now in its place, the next one, on line 3", await selected(), [1, 3]);

		await view.send({ type: "answered", send: (await view.sent("replaceOne"))[0].send });
		await view.send(three);
		await pick(2);
		await view.key("Enter", "#replace");
		await view.send(lastGone);
		check("Replace on the last match selects the new last one, on line 2", await selected(), [1, 2]);

		await view.send({ type: "answered", send: (await view.sent("replaceOne"))[1].send });
		await pick(1);
		await view.type("#query", "Ba");
		await view.wait(300);
		await view.send(three);
		check("a search you type selects the first match, as before", await selected(), [0, 1]);
	} finally {
		await view.finish();
		p.remove();
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
