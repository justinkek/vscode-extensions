// One window for killed-window.test.js: loads an extension against the
// stand-in for VS Code and runs one change, given as <action> <repository>
// <storage>, then exits.
const path = require("path");
const childProcess = require("child_process");
const { fakeVscode, fakeContext, load } = require("../../test-support/fake-vscode");

const [action, dir, storage] = process.argv.slice(2);
const extension = (name) => path.join(__dirname, "..", "..", name);
const jobsOf = () => {
	try {
		return require("../background-jobs").jobsOf({ globalStorageUri: { fsPath: storage } });
	} catch {
		return undefined;
	}
};

async function history() {
	const fake = fakeVscode({ folders: [dir] });
	const { vscode } = fake;
	const event = new vscode.EventEmitter().event;
	let provider;
	vscode.window.registerWebviewViewProvider = (_, p) => ((provider = p), { dispose() {} });
	vscode.window.showInputBox = async () => "new words";
	const api = load(extension("better-git"), vscode).activate(fakeContext({ globalStorage: storage }));
	api.annotations.avatars.fetch = async () => undefined;
	provider.resolveWebviewView({ visible: true, onDidChangeVisibility: event, webview: { html: "", cspSource: "", asWebviewUri: (u) => u, postMessage: async () => true, onDidReceiveMessage: event } });
	await api.commits.load();
	const items = api.commits.getChildren();
	if (action === "revert") return fake.run("betterGit.revert", items[0], items.slice(0, 3));
	if (action === "reword") return fake.run("betterGit.reword", items[1], [items[1]]);
	if (action === "conflict") return api.move([items[0].sha], items[1].sha, true);
	if (action === "cherryPick") {
		fake.answers.push("other");
		return fake.run("betterGit.cherryPick", items[0], items.slice(0, 2));
	}
}

async function openPullRequest() {
	const fork = action === "fork";
	const fake = fakeVscode({ folders: [dir] });
	const execFile = (file, args, options, done = options) =>
		file === "gh" ? setImmediate(() => done(null, JSON.stringify({ number: 7, headRefName: "topic", isCrossRepository: fork, headRepositoryOwner: { login: "bob" } }), "")) : childProcess.execFile(file, args, options, done);
	await load(extension("open-project"), fake.vscode, { child_process: { ...childProcess, execFile } }).activate(fakeContext({ globalStorage: storage }));
	return fake.run("openProject.openPullRequest", { html_url: "https://github.com/acme/shop/pull/7" });
}

async function resolve() {
	const fake = fakeVscode({ folders: [dir] });
	load(extension("pull-requests"), fake.vscode);
	fake.answers.push("Merge");
	return require("../../pull-requests/resolve-conflicts").resolveConflicts({ jobs: jobsOf(), dir, here: true, number: 7, base: "main", head: "topic" });
}

async function catchUp() {
	const fake = fakeVscode({ folders: [dir] });
	load(extension("pull-requests"), fake.vscode);
	const { ThisPullRequest } = require("../../pull-requests/this-pull-request");
	const it = Object.create(ThisPullRequest.prototype);
	Object.defineProperties(it, { onBranch: { value: true }, pr: { value: { branch: "topic" } } });
	Object.assign(it, { context: fakeContext({ globalStorage: storage }), owner: { dir }, setBehind() {} });
	return it.catchUp(true);
}

const run = { resolve, catchUp, branch: openPullRequest, fork: openPullRequest }[action] || history;
process.stdout.write("started\n");
run().then(
	() => process.exit(0),
	(err) => (console.error(err), process.exit(1)),
);
