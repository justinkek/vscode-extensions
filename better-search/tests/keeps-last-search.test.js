// Checks that Find in Files opened again shows the last search: its text,
// switches, files and replace text, searched again, with the row selected
// and the list's scroll as they were. Text selected replaces only the text.
const { project, show } = require("./search-window");
const { until, checker } = require("../../test-support/fake-vscode");

const check = checker();

(async () => {
	const lines = Array.from({ length: 60 }, (_, i) => `Bar line ${i}`).join("\n");
	const p = project({ "a.java": `  \n${lines}\n`, "b.txt": "Bar\n" });
	const { Range, Position } = p.fake.vscode;
	await p.fake.run("betterSearch.search");
	const [first] = p.fake.panels;
	first.receive({ type: "search", query: "Bar", files: "*.java", matchCase: true, wholeWord: false, regex: false, replace: null });
	await until(() => first.posted.some((m) => m.type === "results"));
	first.receive({ type: "place", active: 40, scrollTop: 500 });
	first.dispose();

	await p.fake.run("betterSearch.search");
	const second = p.fake.panels[1];
	const html = second.webview.html;
	check("the view opened again has the last search's text", /id="query"[^>]*value="Bar"/.test(html), true);
	check("and its Match Case switch on", /class="toggle on" id="matchCase"/.test(html), true);
	check("and its files", html.includes('files.value = "*.java";'), true);

	const results = () => second.posted.filter((m) => m.type === "results");
	second.receive({ type: "search", query: "Bar", files: "*.java", matchCase: true, wholeWord: false, regex: false, replace: null });
	await until(() => results().length > 0);
	const view = await show(second);
	try {
		await view.send(results().pop());
		const place = await view.page(`return [window.betterSearchApi.active(), document.querySelector("main").scrollTop > 0];`);
		check("its first results select the row selected before, scrolled as before", place, [40, true]);
	} finally {
		await view.finish();
	}
	second.dispose();

	const at = new Position(1, 0);
	p.fake.vscode.window.activeTextEditor.selection = Object.assign(new Range(at, new Position(1, 4)), { active: at });
	await p.fake.run("betterSearch.search");
	const third = p.fake.panels[2].webview.html;
	check("text selected replaces the last search's text", /id="query"[^>]*value="Bar "/.test(third), true);
	check("and keeps its files", third.includes('files.value = "*.java";'), true);
	p.remove();
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
