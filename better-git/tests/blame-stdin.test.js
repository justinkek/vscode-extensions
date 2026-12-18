// Checks that blaming a long file git gives up on before reading it, as one
// outside a repository, fails with git's message and throws nothing else.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();

(async () => {
	load(path.join(__dirname, ".."), fakeVscode().vscode);
	const { blameText } = require("../blame");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blame-stdin."));
	const thrown = [];
	process.on("uncaughtException", (err) => thrown.push(err.code || err.message));
	const refused = await blameText(path.join(dir, "a.txt"), "line\n".repeat(2000000)).then(
		() => "",
		(err) => err.message,
	);
	await new Promise((r) => setTimeout(r, 200));
	check("git's own message comes back", /not a git repository/.test(refused), true);
	check("and nothing is thrown for the text git didn't read", thrown, []);
	fs.rmSync(dir, { recursive: true, force: true });
	check.done();
})();
