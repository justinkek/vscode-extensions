const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const extension = path.join(__dirname, "..");
const name = process.platform === "win32" ? "rg.exe" : "rg";
const universal = `${process.platform}-${process.arch}`;
const MATCH = JSON.stringify({
	type: "match",
	data: { path: { text: "./a.txt" }, lines: { text: "found\n" }, line_number: 1, submatches: [{ start: 0, end: 5 }] },
});

const layouts = [
	["@vscode/ripgrep in node_modules", ["node_modules", "@vscode", "ripgrep", "bin"]],
	["@vscode/ripgrep in node_modules.asar.unpacked", ["node_modules.asar.unpacked", "@vscode", "ripgrep", "bin"]],
	["@vscode/ripgrep-universal in node_modules", ["node_modules", "@vscode", "ripgrep-universal", "bin", universal]],
	["@vscode/ripgrep-universal in node_modules.asar.unpacked", ["node_modules.asar.unpacked", "@vscode", "ripgrep-universal", "bin", universal]],
];

(async () => {
	for (const [label, folders] of layouts) {
		const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ripgrep-layout."));
		const bin = path.join(appRoot, ...folders);
		fs.mkdirSync(bin, { recursive: true });
		fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nprintf '%s\\n' '${MATCH}'\n`, { mode: 0o755 });
		const fake = fakeVscode({ appRoot });
		load(extension, fake.vscode);
		const { runRg } = require(path.join(extension, "search.js"));
		const found = await runRg(appRoot, { query: "found" })
			.done.then(({ matches }) => matches.map((m) => m.text))
			.catch((err) => err.message);
		check(`ripgrep is found as ${label}`, found, ["found"]);
		fs.rmSync(appRoot, { recursive: true, force: true });
	}
	check.done();
})().catch((err) => {
	console.log(`  KO  ${err.stack}`);
	process.exit(1);
});
