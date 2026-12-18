// A PDF opened from a side the pull request views give VS Code only as text
// is read as bytes through their reader, as VS Code's file system can't read
// it; a file on disk is read as before.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const DIR = path.join(__dirname, "..");

(async () => {
	const storage = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-viewer-sides."));
	const fake = fakeVscode();
	const { vscode } = fake;
	// A file on disk is watched for changes; this test changes none
	vscode.RelativePattern = class {
		constructor(base, pattern) {
			Object.assign(this, { base, pattern });
		}
	};
	const watched = [];
	vscode.workspace.createFileSystemWatcher = (pattern) => (watched.push(pattern), { onDidChange: () => ({ dispose() {} }), dispose() {} });
	const ownFiles = vscode.workspace.fs.readFile;
	vscode.workspace.fs.readFile = async (uri) => {
		if (uri.scheme !== "file") throw new Error(`no file system serves ${uri.scheme}:`);
		return ownFiles(uri);
	};
	const asked = [];
	vscode.commands.registerCommand("pullRequests.readBytes", async (uri) => (asked.push(uri.toString()), new Uint8Array(Buffer.from("%PDF from git"))));
	const extension = load(DIR, vscode);
	extension.activate({ ...fakeContext({ globalStorage: storage }), extensionUri: vscode.Uri.file(DIR) });
	const provider = fake.customEditors["pdfViewer.file"];

	// The page opened on a file and asked for it, as VS Code opens a custom editor
	const opened = async (uri) => {
		const panel = vscode.window.createWebviewPanel("pdfViewer.file", "test");
		await provider.resolveCustomEditor(provider.openCustomDocument(uri), panel);
		await panel.receive({ type: "ready" });
		await settle(20);
		const sent = panel.posted.find((m) => m.type === "load" || m.type === "error");
		return sent && (sent.type === "load" ? Buffer.from(sent.data).toString() : sent.message);
	};

	const side = vscode.Uri.from({ scheme: "pullRequests-git", path: "/docs/steps.pdf", query: JSON.stringify({ dir: "/shop", ref: "abc123", file: "docs/steps.pdf" }) });
	check("a side from the pull request views is read through their reader", [await opened(side), asked.length], ["%PDF from git", 1]);
	const onDisk = path.join(storage, "here.pdf");
	fs.writeFileSync(onDisk, "%PDF on disk");
	check("a file on disk is read from disk, without the reader", [await opened(vscode.Uri.file(onDisk)), asked.length], ["%PDF on disk", 1]);
	check("only the file on disk is watched for changes", watched.map((w) => w.pattern), ["here.pdf"]);
	const other = vscode.Uri.from({ scheme: "elsewhere", path: "/x.pdf" });
	check("a side no file system or reader serves says it couldn't be read", /^Couldn't read the file: no file system serves elsewhere:/.test(await opened(other)), true);
	fs.rmSync(storage, { recursive: true, force: true });
	check.done();
})();
