// Checks that Replace pressed twice replaces once, with what the replace box
// says when it's pressed, and that a file that can't be opened stops neither
// the rest nor the next Replace.
const fs = require("fs");
const path = require("path");
const { project, show } = require("./search-window");
const { until, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();

(async () => {
	const p = project({ "a.java": "Bar one\nBar two\n", "b.java": "Bar three\n" });
	// Edits reach the files, as VS Code's do
	p.fake.vscode.workspace.applyEdit = async (edit) => {
		p.fake.appliedEdits.push(edit);
		for (const e of edit.edits) {
			const lines = fs.readFileSync(e.uri.fsPath, "utf8").split("\n");
			const { line, character } = e.range.start;
			lines[line] = lines[line].slice(0, character) + e.text + lines[line].slice(e.range.end.character);
			fs.writeFileSync(e.uri.fsPath, lines.join("\n"));
		}
		return true;
	};
	const read = (name) => fs.readFileSync(path.join(p.root, name), "utf8");
	await p.fake.run("betterSearch.replace");
	const [panel] = p.fake.panels;
	const results = () => panel.posted.filter((m) => m.type === "results");
	const search = async (replace) => {
		const before = results().length;
		panel.receive({ type: "search", query: "Bar", files: "", matchCase: true, wholeWord: false, regex: false, replace });
		await until(() => results().length > before);
		return results().pop();
	};
	const listed = await search("Barn");
	panel.receive({ type: "replaceOne", index: 0, replace: "Barn" });
	panel.receive({ type: "replaceOne", index: 0, replace: "Barn" });
	await until(() => results().length > 1);
	await settle();
	check("Replace pressed twice before the list is searched again replaces once", [read("a.java"), p.fake.appliedEdits.length], ["Barn one\nBar two\n", 1]);

	await search("Barn");
	panel.receive({ type: "replaceOne", index: 1, replace: "New" });
	await until(() => p.fake.appliedEdits.length > 1);
	await settle();
	check("Replace puts in what the box says now, not what was last searched with", read("a.java"), "Barn one\nNew two\n");

	await search("X");
	fs.rmSync(path.join(p.root, "b.java"));
	const before = results().length;
	panel.receive({ type: "replaceAll", replace: "X" });
	await until(() => results().length > before);
	check(
		"a file deleted since is skipped, and the rest replaced",
		[read("a.java"), p.fake.messages.map((m) => m.text)],
		["Xn one\nNew two\n", ["1 match changed since the search and was skipped."]],
	);

	await search("Y");
	const from = panel.posted.length;
	panel.receive({ type: "replaceOne", index: 99, replace: "Y", send: "send1" });
	await until(() => panel.posted.some((m) => m.send === "send1"));
	check("a Replace of nothing is answered too", panel.posted.slice(from).filter((m) => m.send).map((m) => [m.type, m.send]), [["answered", "send1"]]);
	const again = panel.posted.length;
	fs.writeFileSync(path.join(p.root, "a.java"), "Bar one\n");
	await search("Z");
	const at = panel.posted.length;
	panel.receive({ type: "replaceOne", index: 0, replace: "Z", send: "send2" });
	await until(() => panel.posted.some((m) => m.send === "send2"));
	check("a Replace is answered once, after the list is searched again", [panel.posted.slice(again).filter((m) => m.send).length, panel.posted.slice(at).map((m) => m.type).filter((t) => t === "results" || t === "answered")], [1, ["results", "answered"]]);

	const view = await show(panel);
	try {
		const answer = () => view.send(listed);
		const sentReplaces = async () => (await view.sent("replaceOne")).map(({ send, ...msg }) => msg);
		await view.type("#query", "Bar");
		await view.wait(300);
		await answer();
		await view.type("#replace", "Now");
		await view.key("Enter", "#replace");
		await view.key("Enter", "#replace");
		check("Enter pressed twice in the replace box sends one Replace, with the text just typed", await sentReplaces(), [{ type: "replaceOne", index: 0, replace: "Now" }]);
		const off = () => view.page(`return ["replaceOne", "replaceAll"].map((id) => document.getElementById(id).disabled);`);
		check("both buttons are off", await off(), [true, true]);
		await answer();
		check("and stay off while other results come", await off(), [true, true]);
		await view.send({ type: "answered", send: (await view.sent("replaceOne"))[0].send });
		check("until the extension answers that Replace", await off(), [false, false]);
		await view.type("#query", "Bars");
		await view.key("Enter", "#replace");
		check("Replace does nothing while the list is of another search than the box says", (await view.sent("replaceOne")).length, 1);
		await view.wait(300);
		await answer();
		await view.key("Enter", "#replace");
		check("and works once that search has answered", (await view.sent("replaceOne")).length, 2);
	} finally {
		await view.finish();
		p.remove();
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
