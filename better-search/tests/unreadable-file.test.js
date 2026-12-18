// Checks that a reference in a file that can't be read, such as one deleted
// since it was indexed, doesn't leave the references view loading for good.
const { project } = require("./search-window");
const { settle, checker } = require("../../test-support/fake-vscode");

const check = checker();

(async () => {
	const files = { "a.java": "class Bar {}\n", "b.java": "Bar one;\nBar two;\n" };
	{
		const p = project(files, { character: 7 });
		p.fake.commandResults["vscode.executeReferenceProvider"] = () => [p.at("b.java", 0, 0, 3), p.at("b.java", 1, 0, 3), p.at("gone.java", 0, 0, 3)];
		await p.fake.run("betterSearch.split").catch(() => {});
		await settle();
		const html = p.fake.panels[0].webview.html;
		check("the references in the other files are listed", [/Finding references/.test(html), (html.match(/<b>(.*?)<\/b>/) || [])[1]], [false, "2 references to Bar"]);
		p.remove();
	}
	{
		const p = project(files, { character: 7 });
		p.fake.commandResults["vscode.executeReferenceProvider"] = () => [p.at("gone.java", 0, 0, 3)];
		await p.fake.run("betterSearch.split").catch(() => {});
		await settle();
		check("with none of them readable the view closes and says so", [p.fake.panels[0].disposed, p.fake.messages.map((m) => m.text)], [true, ["The files with references to Bar couldn't be read."]]);
		p.remove();
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
