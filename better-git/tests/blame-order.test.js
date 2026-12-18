// Checks that a file's blame still being worked out never undoes what came
// after it: Close Annotations, or a blame of newer text. git is a stand-in
// whose blames end when the test says.
const path = require("path");
const childProcess = require("child_process");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const SHA = { old: "a".repeat(40), new: "b".repeat(40) };
const porcelain = (sha) => `${sha} 1 1 1\nauthor Sam\nauthor-mail <sam@example.com>\nauthor-time 1700000000\nsummary s\nfilename a.txt\n\tx\n`;

// Each blame asked for, answered by the test; any other git answers at once
const blames = [];
const standIn = {
	...childProcess,
	execFile: (file, args, options, callback) => {
		if (args[0] === "blame") blames.push((sha) => callback(null, porcelain(sha), ""));
		else callback(null, "", "");
		return { stdin: { end() {}, on() {} } };
	},
};

(async () => {
	const start = () => {
		blames.length = 0;
		const fake = fakeVscode({ folders: ["/project"] });
		const { vscode } = fake;
		load(path.join(__dirname, ".."), vscode, { child_process: standIn, vscode });
		const { Annotations } = require("../blame");
		const context = fakeContext({ globalStorage: path.join(require("os").tmpdir(), "blame-order") });
		const annotations = new Annotations(context);
		annotations.avatars.fetch = async () => undefined;
		const uri = vscode.Uri.file("/project/a.txt");
		const document = { uri, version: 1, lineCount: 1, getText: () => "x\n" };
		const drawn = [];
		const editor = { document, selection: { active: { line: 0 } }, setDecorations: (type, list) => drawn.push(list.length) };
		vscode.window.visibleTextEditors = [editor];
		vscode.workspace.textDocuments = [document];
		return { annotations, uri, document, drawn };
	};
	{
		const t = start();
		const opening = t.annotations.open(t.uri);
		await settle();
		t.annotations.close(t.uri);
		t.drawn.length = 0;
		blames[0](SHA.old);
		await opening;
		check("Close Annotations while the file is being blamed leaves it closed", [t.drawn.filter(Boolean), t.annotations.blames.size], [[], 0]);
	}
	{
		const t = start();
		const opening = t.annotations.open(t.uri);
		await settle();
		blames[0](SHA.old);
		await opening;
		const first = t.annotations.refresh(t.document);
		const second = t.annotations.refresh(t.document);
		await settle();
		blames[2](SHA.new);
		blames[1](SHA.old);
		await Promise.all([first, second]);
		check("a blame answered late doesn't replace one asked for after it", t.annotations.blames.get(t.uri.toString())[0].sha, SHA.new);
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
