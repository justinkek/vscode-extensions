// A PDF file opens as its pages, drawn by Mozilla's PDF.js in a page of its
// own, instead of VS Code's "binary file" message. The pages scroll one after
// another, zoom in and out or fit the width, show which page is in view, and
// carry their text, so it can be selected, copied and found with Cmd+F.
// Comments go on selected text or a point of a page, in a column beside the
// pages, kept on this computer (see comments.js).
const os = require("os");
const crypto = require("crypto");
const vscode = require("vscode");
const { pageHtml } = require("./page");
const { CommentStore } = require("./comments");
const { answerTo } = require("../shared/send-guard");

const VIEW_TYPE = "pdfViewer.file";
// The open pages, newest last, so a command reaches the one in front
const panels = new Set();
// What each page last said it drew, by the file's address: { pages, text }
const drawn = new Map();
let store;

// Every open page of a PDF sent its threads as they now are, the page that
// asked told which of its sends this answers
function sendThreads(pdf, threads, from, message) {
	for (const panel of panels) if (panel.pdf === pdf) panel.webview.postMessage(panel === from ? answerTo(message, { type: "threads", threads }) : { type: "threads", threads });
}

// A message about comments from a PDF's page, kept and sent to its pages.
// A change that can't be kept still answers, so the page's buttons come back.
function handle(pdf, message, from) {
	let threads;
	try {
		threads = store.handle(pdf, message);
	} catch (err) {
		vscode.window.showErrorMessage(`Couldn't keep the comment: ${err.message}`);
		threads = store.threads(pdf);
	}
	sendThreads(pdf, threads, from, message);
	return threads;
}

// The schemes whose files no file system serves, each with the command that
// reads one as bytes: the pull request views' sides from git, which they
// give VS Code only as text
const BYTE_READERS = { "pullRequests-git": "pullRequests.readBytes" };

// A file's bytes: through VS Code's file system, which serves the worktree
// and Source Control's git: sides, or else through its scheme's own reader
async function readBytes(uri) {
	try {
		return new Uint8Array(await vscode.workspace.fs.readFile(uri));
	} catch (err) {
		const reader = BYTE_READERS[uri.scheme];
		const data = reader && (await Promise.resolve(vscode.commands.executeCommand(reader, uri)).catch(() => undefined));
		if (data) return new Uint8Array(data);
		throw err;
	}
}

// The file's bytes sent to its page, which draws them
async function send(panel, uri) {
	try {
		// A plain Uint8Array, as a Node Buffer reaches the page as an object
		const data = await readBytes(uri);
		await panel.webview.postMessage({ type: "load", data });
	} catch (err) {
		await panel.webview.postMessage({ type: "error", message: `Couldn't read the file: ${err.message}` });
	}
}

// Mozilla's PDF.js, the legacy build of the pdfjs-dist npm package pinned in
// package.json, which runs in VS Code's Electron where the modern build
// calls newer JavaScript than it has
const { PDFJS } = require("./diff-page");

class Provider {
	constructor(context) {
		this.context = context;
	}
	openCustomDocument(uri) {
		return { uri, dispose() {} };
	}
	async resolveCustomEditor(document, panel) {
		const { extensionUri } = this.context;
		const uri = document.uri;
		const folder = vscode.Uri.joinPath(uri, "..");
		panel.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(extensionUri, "media"), vscode.Uri.joinPath(extensionUri, ...PDFJS), folder],
		};
		const own = (...parts) => panel.webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...parts)).toString();
		panel.webview.html = pageHtml({
			cspSource: panel.webview.cspSource,
			nonce: crypto.randomBytes(16).toString("base64"),
			viewer: own("media", "viewer.js"),
			pdfjs: own(...PDFJS, "pdf.min.mjs"),
			worker: own(...PDFJS, "pdf.worker.min.mjs"),
			title: uri.path.split("/").pop(),
		});
		panel.pdf = uri.fsPath;
		panels.add(panel);
		// Only a file on disk changes under the page; a side from git never does
		const watcher = uri.scheme === "file" ? vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, uri.path.split("/").pop())) : undefined;
		const subscriptions = [
			panel.webview.onDidReceiveMessage((message) => {
				if (message.type === "ready") send(panel, uri), panel.webview.postMessage({ type: "threads", threads: store.threads(uri.fsPath) });
				else if (message.type === "drawn") drawn.set(uri.toString(), { pages: message.pages, text: message.text, threads: message.threads });
				else if (["add", "reply", "resolve", "delete"].includes(message.type)) handle(uri.fsPath, message, panel);
				else if (message.type === "problem") drawn.set(uri.toString(), { problem: message.message });
			}),
			...(watcher ? [watcher.onDidChange(() => send(panel, uri)), watcher] : []),
			panel.onDidChangeViewState(() => {
				if (panel.active) panels.delete(panel), panels.add(panel);
			}),
		];
		panel.onDidDispose(() => {
			panels.delete(panel);
			if (![...panels].some((p) => p.pdf === panel.pdf)) drawn.delete(uri.toString());
			for (const s of subscriptions) s.dispose();
		});
	}
}

// The page in front, when it's a PDF's
function front() {
	return [...panels].reverse().find((p) => p.active);
}

function activate(context) {
	store = new CommentStore(context.globalStorageUri.fsPath, os.userInfo().username);
	context.subscriptions.push(
		vscode.window.registerCustomEditorProvider(VIEW_TYPE, new Provider(context), {
			webviewOptions: { enableFindWidget: true, retainContextWhenHidden: true },
			supportsMultipleEditorsPerDocument: true,
		}),
	);
	for (const [command, zoom] of [
		["pdfViewer.zoomIn", "in"],
		["pdfViewer.zoomOut", "out"],
		["pdfViewer.fitWidth", "fit"],
	])
		context.subscriptions.push(
			vscode.commands.registerCommand(command, () => {
				const panel = front();
				if (panel) panel.webview.postMessage({ type: "zoom", zoom });
			}),
		);
	// For tests: what the page for a file last said it drew
	// For tests: what the page for a file last said it drew, and a comment
	// message handled as one from its page is
	return { drawn: (uri) => drawn.get(uri.toString()), comment: (uri, message) => handle(uri.fsPath, message) };
}

function deactivate() {}

module.exports = { activate, deactivate, VIEW_TYPE };
