// Runs Open Project against a stand-in for VS Code, on real git repositories
// and worktrees made in a temporary folder that also stands in for your home.
// gh, and git fetch, which would reach GitHub, are answered by the test.
const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { openPage } = require("../../better-git/tests/page-dom");
const { fakeVscode, fakeContext, load, settle, until, checker } = require("../../test-support/fake-vscode");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "open-project.")));
process.env.HOME = home;
Object.assign(process.env, {
	GIT_AUTHOR_NAME: "Test",
	GIT_AUTHOR_EMAIL: "test@example.com",
	GIT_COMMITTER_NAME: "Test",
	GIT_COMMITTER_EMAIL: "test@example.com",
	GIT_CONFIG_NOSYSTEM: "1",
});

const git = (dir, ...args) =>
	childProcess.execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
function repo(dir, remote) {
	fs.mkdirSync(dir, { recursive: true });
	git(dir, "init", "-q", "-b", "main");
	git(dir, "commit", "-q", "--allow-empty", "-m", "first");
	if (remote) git(dir, "remote", "add", "origin", remote);
	return dir;
}
const write = (file, text = "") => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
	return file;
};
// A branch's tracking branch in the shop project, or "" when it has none
const upstream = (branch) => {
	try {
		return git(path.join(home, "code", "shop"), "rev-parse", "--abbrev-ref", `${branch}@{upstream}`).trim();
	} catch {
		return "";
	}
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The repositories: a project with a linked worktree, a nested repository
// inside it that search skips, one in node_modules and one hidden, and a
// second project with a GitHub remote.
const code = path.join(home, "code");
const shop = repo(path.join(code, "shop"), "git@github.com:Acme/Shop.git");
git(shop, "branch", "feature/login");
git(shop, "branch", "fix");
const shopWorktree = path.join(code, "shop.worktrees", "fix");
git(shop, "worktree", "add", "-q", shopWorktree, "fix");
repo(path.join(shop, "vendor", "shopy"));
repo(path.join(code, "node_modules", "shoplet"));
repo(path.join(code, ".hidden", "shophidden"));
const other = repo(path.join(code, "other"), "https://github.com/acme/other.git");
const plain = path.join(home, "notes");
fs.mkdirSync(plain);

// gh answers with this branch, or fails when it's empty, from a fork owned
// by prFork when that's set; its pull request list is ghList
let prBranch = "";
let prFork = "";
// The commit each pull request's pull/<number>/head stands at on origin
const pullHeads = new Map();
let ghList = [];
// How long gh takes to list them, in milliseconds
let ghWait = 0;
const ghCalls = [];
// git worktrees-clean's answer to its arguments, as { code, out, stderr }, or
// undefined when it isn't installed; and each run, with where it ran
let cleanAnswer = () => undefined;
const cleanCalls = [];
// Each osascript run, so Copy File never reaches the real clipboard
const osascriptCalls = [];
// Each vscode-storage-prune run, so the real script never runs, and the error
// it fails with
const pruneCalls = [];
let pruneError = null;
const execFile = (file, args, options, done) => {
	if (typeof options === "function") done = options;
	if (path.basename(file) === "vscode-storage-prune") {
		pruneCalls.push([file, ...args]);
		return setImmediate(() => done(pruneError, "", pruneError ? "it broke" : ""));
	}
	if (file === "osascript") {
		osascriptCalls.push(args);
		return setImmediate(() => done(null, "", ""));
	}
	if (file === "gh" && args[1] === "list") return setTimeout(() => done(null, JSON.stringify(ghList)), ghWait);
	if (file === "gh") {
		ghCalls.push(args);
		const answer = { number: Number(args[2]), headRefName: prBranch, isCrossRepository: !!prFork, headRepositoryOwner: { login: prFork || "acme" } };
		return setImmediate(() => (prBranch ? done(null, `${JSON.stringify(answer)}\n`) : done(new Error("gh failed"), "")));
	}
	if (file === "git" && args.includes("fetch")) {
		// origin's pull/<number>/head, fetched into a branch or FETCH_HEAD
		const pull = args.map((a) => a.match(/^(\+?)pull\/(\d+)\/head(?::(.+))?$/)).find(Boolean);
		if (pull && pullHeads.has(Number(pull[2]))) {
			const dir = args[args.indexOf("-C") + 1];
			try {
				const sha = pullHeads.get(Number(pull[2]));
				// As git does, a branch is only moved forward without the +
				if (pull[3] && !pull[1]) {
					let old = "";
					try {
						old = git(dir, "rev-parse", "--verify", "--quiet", pull[3]);
					} catch {}
					let forward = !old;
					try {
						if (old) forward = (git(dir, "merge-base", "--is-ancestor", old, sha), true);
					} catch {}
					if (!forward) return setImmediate(() => done(Object.assign(new Error("rejected"), { code: 1 }), "", "! [rejected] (non-fast-forward)"));
				}
				// FETCH_HEAD is kept per worktree
				if (pull[3]) git(dir, "update-ref", pull[3], sha);
				else fs.writeFileSync(git(dir, "rev-parse", "--path-format=absolute", "--git-path", "FETCH_HEAD"), `${sha}\t\t'pull/${pull[2]}/head' of origin\n`);
			} catch {}
		}
		return setImmediate(() => done(null, "", ""));
	}
	if (file === "git-worktrees-clean") {
		cleanCalls.push({ args, cwd: options.cwd });
		const answer = cleanAnswer(args);
		if (!answer) return setImmediate(() => done(Object.assign(new Error("not found"), { code: "ENOENT" }), "", ""));
		const err = answer.code ? Object.assign(new Error("failed"), { code: answer.code }) : null;
		return setImmediate(() => done(err, answer.out || "", answer.stderr || ""));
	}
	if (file === "lsof" && lsofAnswer !== undefined) return setImmediate(() => done(null, lsofAnswer, ""));
	if (file === "git") gitCalls.push(args);
	return childProcess.execFile(file, args, done);
};
const gitCalls = [];
// What lsof says, or undefined for the real one
let lsofAnswer;

// Activates the extension with this folder open; waits for the worktree
// check to be listening when the folder is a repository.
async function start({ folder, globalState = {}, settings = {}, editor, extensionMode } = {}) {
	const fake = fakeVscode({ folders: folder ? [folder] : [], settings });
	fake.vscode.window.activeTextEditor = editor;
	const context = Object.assign(fakeContext({ globalState }), { extensionMode });
	const ext = load(path.join(__dirname, ".."), fake.vscode, { child_process: { ...childProcess, execFile } });
	await ext.activate(context);
	if (folder && fs.existsSync(path.join(folder, ".git"))) await until(() => context.subscriptions.length === (extensionMode === 1 ? 21 : 20));
	await settle();
	return { fake, context, state: context.globalState.values };
}
const editorOn = (file) => ({ document: { uri: { scheme: "file", fsPath: file } } });
const opened = (fake) => fake.executed.filter((c) => c[0] === "vscode.openFolder").map((c) => [c[1].fsPath, c[2]]);
const workspaceFile = (dir, name) =>
	path.join(home, ".local", "share", "vscode-worktrees", dir.replace(/\//g, "_"), `${name}.code-workspace`);

(async () => {
	// Starting up
	{
		const { fake, context, state } = await start({ folder: shop });
		check("registers the project and worktree pickers, cleaning up worktrees, and opening a pull request", fake.registered(), [
			"openProject.pick",
			"openProject.cleanMergedWorktrees",
			"openProject.cleanUpWorktrees",
			"openProject.openPullRequest",
			"openProject.copyPullRequestLink",
			"openProject.revealPullRequestFileInOS",
			"openProject.revealPullRequestFileInExplorer",
			"openProject.copyPullRequestFile",
			"openProject.copyPullRequestFilePath",
			"openProject.copyPullRequestFileRelativePath",
			"openProject.copyFileName",
			"openProject.pickWorktree",
			"openProject.pruneStorage",
			"openProject.diskSpace",
			"openProject.clearCaches",
		]);
		check("handles vscode:// links", fake.uriHandlers.length, 1);
		check("the open repository joins the project list", state.projects, [shop]);
		const [item] = fake.statusBarItems;
		check(
			"the status bar shows the worktree and opens the picker",
			[item.text, item.command, item.visible, item.alignment],
			["$(worktree) shop", "openProject.pickWorktree", true, 1],
		);
		check("everything is a subscription", context.subscriptions.length, 20);
	}
	{
		const { fake, state } = await start({ folder: plain, globalState: { projects: [shop] } });
		check("a folder that isn't a repository isn't listed", state.projects, [shop]);
		check("and has no worktree button, but Cmd+Shift+O still answers", [fake.statusBarItems.length, fake.registered()], [0, ["openProject.pick", "openProject.cleanMergedWorktrees", "openProject.cleanUpWorktrees", "openProject.openPullRequest", "openProject.copyPullRequestLink", "openProject.revealPullRequestFileInOS", "openProject.revealPullRequestFileInExplorer", "openProject.copyPullRequestFile", "openProject.copyPullRequestFilePath", "openProject.copyPullRequestFileRelativePath", "openProject.copyFileName", "openProject.pickWorktree", "openProject.pruneStorage", "openProject.diskSpace", "openProject.clearCaches"]]);
		await fake.run("openProject.pickWorktree");
		check("its worktree picker says there's no repository", fake.messages.map((m) => m.text), ["This window's folder isn't a git repository, so it has no worktrees."]);
	}

	// The project picker
	{
		const { fake, state } = await start({
			globalState: { projects: [other, shop] },
			settings: { "openProject.searchFolders": ["~/code"] },
		});
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		check(
			"lists known projects, most recent first",
			qp.items.map((i) => i.label),
			["other", "shop"],
		);
		check(
			"each with a button that removes it",
			qp.items.map((i) => i.buttons[0].tooltip),
			["Remove from list", "Remove from list"],
		);
		check(
			"the picker is shown, saying typing searches searchFolders",
			[qp.visible, qp.placeholder],
			[true, "Recent projects - type to search ~/code"],
		);

		await qp.setValue("sh");
		await sleep(400);
		check("text a known project matches doesn't search", [qp.busy, qp.items.length], [false, 2]);

		await qp.setValue("vendor");
		check("text no known project matches shows busy at once, before the search starts", qp.busy, true);
		await sleep(500);
		check("and stops being busy when the search ends", qp.busy, false);
		check("a repository's own folders aren't searched", qp.items.length, 2);

		await qp.triggerButton(qp.items[0]);
		check("the × removes a project", [state.projects, qp.items.map((i) => i.label)], [[shop], ["shop"]]);

		await qp.setValue("oth");
		await until(() => qp.items.length > 1);
		check(
			"search results follow a separator, from searchFolders with ~ expanded",
			qp.items.map((i) => [i.label, i.dir, i.buttons && i.buttons.length]),
			[
				["shop", shop, 1],
				["Search results", undefined, undefined],
				["other", other, 0],
			],
		);
		check("the search is no longer busy", qp.busy, false);

		await qp.accept(qp.items[2]);
		check("picking a project hides the picker", [qp.visible, qp.disposed], [false, true]);
		check("moves it to the top of the list", state.projects, [other, shop]);
		check("and opens it in this window", opened(fake), [[other, { forceReuseWindow: true }]]);
	}
	{
		const { fake } = await start({ folder: other, globalState: { projects: [shop, other] } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		check(
			"the project open in this window has a ✓, the others a blank icon",
			qp.items.map((i) => [i.label, i.iconPath.id]),
			[
				["other", "check"],
				["shop", "blank"],
			],
		);
		qp.hide();
	}
	{
		const { fake } = await start({ folder: shopWorktree, globalState: { projects: [other, shop] } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		await until(() => qp.items.some((i) => i.iconPath.id === "check"));
		check(
			"in a worktree, its project has the ✓",
			qp.items.map((i) => [i.label, i.iconPath.id]),
			[
				["other", "blank"],
				["shop", "check"],
			],
		);
		qp.hide();
	}

	// The worktree each project was last on
	{
		const { state } = await start({ folder: shopWorktree, globalState: { projects: [shop] } });
		check("a window on a linked worktree saves it as its project's last", state.lastWorktrees, { [shop]: shopWorktree });
	}
	{
		const inside = path.join(shop, "src");
		fs.mkdirSync(inside, { recursive: true });
		const { state } = await start({ folder: inside, globalState: { projects: [shop], lastWorktrees: { [shop]: shopWorktree } } });
		check("a window on a folder inside a checkout leaves it as it was", state.lastWorktrees, { [shop]: shopWorktree });
		fs.rmSync(inside, { recursive: true });
	}
	{
		const { state } = await start({ folder: shop, globalState: { projects: [shop], lastWorktrees: { [shop]: shopWorktree, [other]: other } } });
		check("and a window on the main checkout saves that", state.lastWorktrees, { [shop]: shop, [other]: other });
	}
	{
		const { fake, state } = await start({ globalState: { projects: [shop, other], lastWorktrees: { [shop]: shopWorktree } } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		check(
			"a project last on a linked worktree names it, with a button for the main checkout, and one on its main checkout says so",
			qp.items.map((i) => [i.label, i.description, i.buttons.map((b) => b.tooltip)]),
			[
				["shop", "worktree fix", ["Remove from list", "Open the main checkout"]],
				["other", "main", ["Remove from list"]],
			],
		);
		await qp.accept(qp.items[0]);
		await until(() => opened(fake).length);
		check("picking it opens that worktree", opened(fake), [[workspaceFile(shopWorktree, "shop"), { forceReuseWindow: true }]]);
		check("and keeps it at the top of the list", state.projects, [shop, other]);
	}
	{
		const { fake } = await start({ globalState: { projects: [shop], lastWorktrees: { [shop]: shopWorktree } }, settings: { "openProject.worktreeWorkspacesFolder": "~/workspaces-elsewhere" } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		await qp.accept(qp.items[0]);
		await until(() => opened(fake).length);
		check(
			"openProject.worktreeWorkspacesFolder moves the worktree's workspace file",
			opened(fake),
			[[path.join(home, "workspaces-elsewhere", shopWorktree.replace(/\//g, "_"), "shop.code-workspace"), { forceReuseWindow: true }]],
		);
	}
	{
		const plain = path.join(path.dirname(code), `plain-${process.pid}`);
		fs.mkdirSync(plain, { recursive: true });
		const { fake } = await start({ globalState: { projects: [plain] } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		check("a folder outside git says nothing under its name", qp.items[0].description, undefined);
		qp.hide();
		fs.rmSync(plain, { recursive: true });
	}
	{
		const drafts = repo(path.join(path.dirname(code), `drafts-${process.pid}`));
		git(drafts, "commit", "-q", "--allow-empty", "-m", "start");
		git(drafts, "checkout", "-q", "-b", "feature-x");
		const detached = repo(path.join(path.dirname(code), `detached-${process.pid}`));
		git(detached, "commit", "-q", "--allow-empty", "-m", "start");
		const commit = git(detached, "rev-parse", "--short=7", "HEAD").trim();
		git(detached, "checkout", "-q", "--detach");
		const { fake } = await start({ globalState: { projects: [drafts, detached] } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		check("a main checkout on another branch names that branch, and one on no branch its commit", qp.items.map((i) => i.description), ["feature-x", commit]);
		qp.hide();
		fs.rmSync(drafts, { recursive: true });
		fs.rmSync(detached, { recursive: true });
	}
	{
		// The project listed by a symbolic link to its folder, its last
		// worktree saved under the real path git gives
		const linked = path.join(path.dirname(code), `linked-shop-${process.pid}`);
		fs.symlinkSync(shop, linked);
		const { fake } = await start({ globalState: { projects: [linked], lastWorktrees: { [fs.realpathSync(shop)]: shopWorktree } } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		check("a project listed through a symbolic link still opens its last worktree", qp.items[0].description, "worktree fix");
		qp.hide();
		fs.unlinkSync(linked);
	}
	{
		const { fake } = await start({ globalState: { projects: [shop], lastWorktrees: { [shop]: shopWorktree } } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		await qp.triggerButton(qp.items[0], qp.items[0].buttons[1]);
		await until(() => opened(fake).length);
		check("its button opens the main checkout instead", [opened(fake), qp.visible], [[[shop, { forceReuseWindow: true }]], false]);
	}
	{
		const { fake } = await start({ globalState: { projects: [shop], lastWorktrees: { [shop]: path.join(code, "shop.worktrees", "gone") } } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		check("a last worktree since removed isn't named, and the main checkout opens instead", [qp.items[0].description, qp.items[0].buttons.length], ["main", 1]);
		await qp.accept(qp.items[0]);
		await until(() => opened(fake).length);
		check("and the project opens on its main checkout", opened(fake), [[shop, { forceReuseWindow: true }]]);
	}
	{
		const { fake } = await start({ globalState: { projects: [shop], lastWorktrees: { [shop]: plain } } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		await qp.accept(qp.items[0]);
		await until(() => opened(fake).length);
		check("a folder git no longer lists as a worktree opens the main checkout", opened(fake), [[shop, { forceReuseWindow: true }]]);
	}
	{
		const { fake } = await start({ settings: { "openProject.searchFolders": [code] } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		await qp.setValue("shop");
		await until(() => qp.items.length);
		check(
			"search skips hidden folders, node_modules, nested repositories and worktrees",
			qp.items.map((i) => i.dir).filter(Boolean),
			[shop],
		);
		await qp.accept(undefined);
		check("accepting with nothing selected does nothing", fake.executed, []);
	}
	{
		// Folders read, counted through a stand-in for fs
		let reads = 0;
		const countingFs = { ...fs, promises: { ...fs.promises, readdir: (...args) => (reads++, fs.promises.readdir(...args)) } };
		const fake = fakeVscode({ folders: [], settings: { "openProject.searchFolders": [code] } });
		const context = fakeContext({ globalState: {} });
		const ext = load(path.join(__dirname, ".."), fake.vscode, { child_process: { ...childProcess, execFile }, fs: countingFs });
		await ext.activate(context);
		await settle();
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		await qp.setValue("sho");
		await until(() => !qp.busy && qp.items.length);
		const once = reads;
		check("search walks the folders once", once > 0, true);
		await qp.setValue("oth");
		check("a different text filters what's found at once, reading no folder again", [qp.busy, qp.items.map((i) => i.label), reads], [false, ["Search results", "other"], once]);
		qp.hide();
		fake.run("openProject.pick");
		const again = fake.quickPicks[1];
		await again.setValue("shop");
		await until(() => again.items.length);
		check("opening the picker again within a minute reuses the walk", [again.items.map((i) => i.label), reads], [["Search results", "shop"], once]);
		again.hide();
	}
	{
		const { fake } = await start({ settings: { "openProject.searchFolders": [code] } });
		fake.run("openProject.pick");
		const qp = fake.quickPicks[0];
		await qp.setValue("other");
		qp.hide();
		await sleep(500);
		check("hiding the picker before the search starts cancels it", [qp.items.length, qp.disposed], [0, true]);
	}
	{
		const { fake } = await start({ globalState: { projects: [shopWorktree] } });
		fake.run("openProject.pick");
		await fake.quickPicks[0].accept(fake.quickPicks[0].items[0]);
		const file = workspaceFile(shopWorktree, "shop");
		check("a linked worktree opens through a workspace file named after its project", opened(fake), [
			[file, { forceReuseWindow: true }],
		]);
		check("which has the worktree as its folder", JSON.parse(fs.readFileSync(file, "utf8")), {
			folders: [{ path: shopWorktree }],
		});
	}

	// The worktree picker
	{
		const { fake } = await start({ folder: shopWorktree });
		ghList = [
			{ number: 7, headRefName: "fix", state: "OPEN", author: { login: "alice" } },
			{ number: 3, headRefName: "fix", state: "MERGED" },
			{ number: 2, headRefName: "main", state: "CLOSED" },
		];
		gitCalls.length = 0;
		const picking = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[0]);
		check("lists the worktrees with two git runs, not two for each worktree", gitCalls.length, 2);
		await until(() => fake.quickPicks[0].items.some((i) => i.description.includes("PR")));
		const qp = fake.quickPicks[0];
		const { items } = qp;
		check(
			"each shows its branch's pull request and its author: the open one, else the newest",
			items.map((i) => i.description.split(" · ")[1]),
			["PR #7 by alice", "PR #2 closed"],
		);
		check("typing matches the branch, pull request and author too", qp.matchOnDescription, true);
		qp.accept(items.find((i) => i.label === "shop"));
		await picking;
		check(
			"lists this worktree first, then the main one",
			items.map((i) => i.label),
			["fix", "shop"],
		);
		check(
			"with branch and last activity",
			items.map((i) => i.description.split(" · ")[0]),
			["fix", "main"],
		);
		check(
			"activity reads as a time",
			items.every((i) => / · (just now|\d+ (minute|hour|day|week)s? ago|yesterday|last week|on .+)$/.test(i.description)),
			true,
		);
		check(
			"this one ticked",
			items.map((i) => i.iconPath.id),
			["check", "worktree"],
		);
		check("titled", qp.placeholder, "Open worktree");
		check("picking another opens it in this window", opened(fake), [[shop, { forceReuseWindow: true }]]);
		fake.executed.length = 0;
		ghList = [];
		ghWait = 500;
		const again = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[1]);
		check(
			"the last answer shows at once while gh is asked again",
			fake.quickPicks[1].items[0].description.split(" · ")[1],
			"PR #7 by alice",
		);
		fake.quickPicks[1].accept(fake.quickPicks[1].items[0]);
		await again;
		ghWait = 0;
		const none = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[2]);
		fake.quickPicks[2].hide();
		await none;
		check("picking this one, or none, does nothing", fake.executed, []);
		ghList = [{ number: 1, headRefName: "elsewhere", state: "OPEN" }];
		const without = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[3] && !fake.quickPicks[3].items.some((i) => i.description.includes("PR")));
		check(
			"a branch with no pull request shows none",
			fake.quickPicks[3].items.map((i) => i.description.split(" · ").length),
			[2, 2],
		);
		fake.quickPicks[3].hide();
		await without;
		ghList = [
			{ number: 7, headRefName: "fix", state: "OPEN", url: "https://github.com/acme/shop/pull/7" },
			{ number: 8, headRefName: "new-work", title: "New work", state: "OPEN", author: { login: "bob" }, url: "https://github.com/acme/shop/pull/8" },
			{ number: 9, headRefName: "main", title: "From a fork", state: "OPEN", isCrossRepository: true, headRepositoryOwner: { login: "carol" }, url: "https://github.com/acme/shop/pull/9" },
		];
		const elsewhere = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[4] && fake.quickPicks[4].items.some((i) => i.url));
		const listed = fake.quickPicks[4].items;
		check(
			"an open pull request with no worktree is listed below the worktrees, a fork's whose branch is main among them",
			listed.map((i) => (i.kind === -1 ? "---" : i.label)),
			["fix", "shop", "---", "#8 New work", "#9 From a fork"],
		);
		check("with its branch and author", listed[3].description, "PR #8 · new-work · by bob");
		check(
			"a fork's shows the branch it opens on, and this clone's main isn't labelled with it",
			[listed[4].description, listed[1].description.includes("PR #9")],
			["PR #9 · pr-9-from-carol", false],
		);
		fake.quickPicks[4].hide();
		await elsewhere;
		ghList = [
			{ number: 7, headRefName: "fix", state: "OPEN", isDraft: true, reviewDecision: "CHANGES_REQUESTED", statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }], url: "https://github.com/acme/shop/pull/7" },
			{ number: 8, headRefName: "new-work", title: "New work", state: "OPEN", reviewDecision: "APPROVED", statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "SUCCESS" }], url: "https://github.com/acme/shop/pull/8" },
		];
		const states = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[5] && fake.quickPicks[5].items.some((i) => (i.description || "").includes("approved")));
		check(
			"each open pull request shows whether it's a draft, its checks and its review",
			fake.quickPicks[5].items.filter((i) => i.description).map((i) => i.description.replace(/ · [^·]*ago$| · just now$/, "")),
			["fix · PR #7 · draft, checks failing, changes requested", "main", "PR #8 · new-work · checks passed, approved"],
		);
		fake.quickPicks[5].hide();
		await states;
		const elsewhere2 = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[6] && fake.quickPicks[6].items.some((i) => i.url));
		const listedAgain = fake.quickPicks[6].items;
		fake.quickPicks[6].accept(listedAgain.find((i) => i.url && i.url.endsWith("/8")));
		await elsewhere2;
		await until(() => fake.messages.length);
		check(
			"and opens as the Chrome extension's link does, asking gh for its branch",
			ghCalls.filter((c) => c[1] === "view").map((c) => c[2]),
			["8"],
		);
		ghList = [];
		ghCalls.length = 0;
	}

	// Long names in the worktree picker
	{
		const long = "a-very-long-worktree-name-that-goes-on";
		git(shop, "worktree", "add", "-q", "-b", `test/${long}`, path.join(code, "shop.worktrees", long));
		const { fake } = await start({ folder: shopWorktree });
		const picking = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[0] && fake.quickPicks[0].items.length);
		const qp = fake.quickPicks[0];
		const row = () => qp.items.find((i) => i.label.startsWith("a-very"));
		check(
			"a long worktree and branch name lose their end",
			[row().label, row().description.split(" · ")[0]],
			["a-very-long-worktre…", "test/a-very-long-wo…"],
		);
		await qp.setValue("goes");
		check("and show whole while you type", [row().label, row().description.split(" · ")[0]], [long, `test/${long}`]);
		check("short names stay as they are", qp.items.find((i) => i.dir === shop).label, "shop");
		qp.hide();
		await picking;
		git(shop, "worktree", "remove", path.join(code, "shop.worktrees", long));
	}

	// Removing a worktree and its branch from the picker
	{
		const tree = (name) => path.join(code, "shop.worktrees", name);
		const branch = (name) => git(shop, "branch", "--list", "--format=%(refname:short)", name).trim();
		git(shop, "worktree", "add", "-q", "-b", "clean", tree("clean"));
		git(shop, "worktree", "add", "-q", "-b", "dirty", tree("dirty"));
		write(path.join(tree("dirty"), "draft.txt"));
		// Branches with their own commit: some squash-merged on GitHub, some not merged
		for (const name of ["squashed", "busy", "later", "unmerged", "kept"]) {
			git(shop, "worktree", "add", "-q", "-b", name, tree(name));
			git(tree(name), "commit", "-q", "--allow-empty", "-m", name);
		}
		const tip = (name) => git(shop, "rev-parse", name).trim();
		ghList = ["squashed", "busy", "later"].map((name, i) => ({ number: 9 + i, headRefName: name, headRefOid: tip(name), state: "MERGED" }));
		git(tree("later"), "commit", "-q", "--allow-empty", "-m", "after the merge");
		const busy = require("child_process").spawn("sleep", ["30"], { cwd: tree("busy") });

		const { fake } = await start({ folder: shopWorktree });
		const picking = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[0] && fake.quickPicks[0].items.some((i) => i.description.includes("PR")));
		const qp = fake.quickPicks[0];
		const row = (name) => qp.items.find((i) => i.dir === tree(name));
		const asked = () => fake.messages.map((m) => m.text);
		// Presses its button with these answers ready, and waits for the
		// removal to finish, whether it went or was kept
		const remove = async (name, ...answers) => {
			fake.messages.length = 0;
			fake.answers.push(...answers);
			await qp.triggerButton(row(name));
		};
		check(
			"every worktree but this one and the main one has a remove button",
			qp.items.filter((i) => !i.buttons.length).map((i) => i.label).sort(),
			["fix", "shop"],
		);

		await remove("clean", undefined);
		check("cancelling keeps it", [fs.existsSync(tree("clean")), branch("clean")], [true, "clean"]);

		await remove("clean", "Remove");
		check(
			"one without a merged pull request asks once, then deletes the worktree and its merged branch",
			[asked(), fs.existsSync(tree("clean")), branch("clean")],
			[['Remove worktree "clean" and its branch "clean"?'], false, ""],
		);

		await remove("dirty", "Remove", "Remove");
		check(
			"one with untracked files asks again before removing it anyway",
			[asked()[1], fs.existsSync(tree("dirty")), branch("dirty")],
			['Remove worktree "dirty" and its uncommitted files?', false, ""],
		);

		await remove("squashed");
		check(
			"one whose pull request was merged at its last commit goes without asking",
			[asked(), fs.existsSync(tree("squashed")), branch("squashed")],
			[[], false, ""],
		);

		await remove("busy", "Remove");
		check("one a program is still in asks first, naming it", asked(), ['Remove worktree "busy" while sleep uses it?']);
		busy.kill();

		await remove("later", "Remove", undefined);
		check(
			"commits after the merge count as not merged",
			[asked(), branch("later")],
			[['Remove worktree "later" and its branch "later"?', 'Delete branch "later", which isn\'t merged?'], "later"],
		);

		await remove("unmerged", "Remove", "Delete Branch");
		check(
			"an unmerged branch asks before it's deleted",
			[asked()[1], branch("unmerged")],
			['Delete branch "unmerged", which isn\'t merged?', ""],
		);

		await remove("kept", "Remove", undefined);
		check("and is kept when you say no", [fs.existsSync(tree("kept")), branch("kept")], [false, "kept"]);
		check("the picker stays open", qp.visible, true);
		qp.hide();
		await picking;
		ghList = [];
	}

	// Files from another worktree or project
	{
		const { fake, state } = await start({ folder: shop, globalState: { projects: [shop] } });
		const inWorktree = write(path.join(shopWorktree, "a.txt"));
		const inOther = write(path.join(other, "src", "b.txt"));
		const outside = write(path.join(home, "loose", "c.txt"));
		const own = write(path.join(shop, "d.txt"));
		const ask = () => fake.messages.filter((m) => m.level === "warning");

		await fake.fireActiveEditor(editorOn(own));
		await fake.fireActiveEditor(editorOn(outside));
		await fake.fireActiveEditor({ document: { uri: { scheme: "untitled", fsPath: "Untitled-1" } } });
		await fake.fireActiveEditor(undefined);
		check("files of this worktree, outside git, or unsaved open without asking", ask(), []);

		fake.answers.push("Open Here");
		await fake.fireActiveEditor(editorOn(inWorktree));
		check(
			"a file from another worktree asks first",
			ask().map((m) => [m.text, m.options, m.items]),
			[
				[
					'Open a.txt in worktree "fix"?',
					{ modal: true, detail: 'It belongs to that worktree, and this window is on "shop".' },
					["Open in That Worktree", "Open Here"],
				],
			],
		);
		await fake.fireActiveEditor(editorOn(inWorktree));
		check("once opened here it isn't asked about again", ask().length, 1);

		fake.vscode.window.tabGroups.all = [
			{ tabs: [{ input: { uri: { fsPath: inOther } } }, { input: { uri: { fsPath: own } } }, { input: {} }] },
		];
		fake.answers.push(undefined);
		await fake.fireActiveEditor(editorOn(inOther));
		check(
			"a file from another project asks, by the project's name",
			ask()[1].text,
			'Open b.txt in project "other"?',
		);
		check(
			"cancelling closes its tabs",
			fake.closedTabs.map((t) => t.input.uri.fsPath),
			[inOther],
		);
		check("and opens nothing", opened(fake), []);

		fake.answers.push("Open in That Project");
		await fake.fireActiveEditor(editorOn(inOther));
		check("opening it there remembers the file for the new window", state.pendingFile, inOther);
		check("adds the project to the list", state.projects, [other, shop]);
		check("closes its tabs", fake.closedTabs.length, 2);
		check("and switches this window", opened(fake), [[other, { forceReuseWindow: true }]]);
	}
	{
		const file = write(path.join(shopWorktree, "e.txt"));
		const { fake, state } = await start({ folder: shopWorktree, globalState: { pendingFile: file } });
		await until(() => fake.shown.length);
		check(
			"the remembered file opens once the window is on its worktree",
			fake.shown.map((s) => s.uri.fsPath),
			[file],
		);
		check("and is forgotten", state.pendingFile, undefined);
	}
	{
		const { fake, state } = await start({
			folder: shop,
			globalState: { pendingFile: path.join(other, "src", "b.txt") },
		});
		check("a remembered file from elsewhere doesn't open", [fake.shown, state.pendingFile], [[], undefined]);
	}
	{
		const { fake } = await start({ folder: shop, editor: editorOn(write(path.join(shopWorktree, "f.txt"))) });
		await until(() => fake.messages.length);
		check(
			"the file open as the window starts is checked too",
			fake.messages.map((m) => m.level),
			["warning"],
		);
	}

	// Pull request links
	const link = (url) => ({ path: "/pr", query: `url=${encodeURIComponent(url)}` });
	const pr = "https://github.com/acme/shop/pull/7";
	{
		const { fake } = await start({ folder: plain });
		fake.uriHandlers[0].handleUri({ path: "/other", query: `url=${encodeURIComponent(pr)}` });
		fake.uriHandlers[0].handleUri({ path: "/pr", query: "" });
		await settle();
		check("links other than /pr?url= are ignored", [fake.messages, ghCalls], [[], []]);

		fake.uriHandlers[0].handleUri(link("https://example.com/x"));
		await until(() => fake.messages.length);
		check(
			"a link that isn't a pull request is an error",
			fake.messages.map((m) => m.text),
			["Not a GitHub pull request link: https://example.com/x"],
		);
	}
	{
		const { fake } = await start({ folder: plain });
		await fake.run("openProject.copyPullRequestLink", { pullRequestModel: { html_url: pr } });
		check("Copy Pull Request Link copies it and says so", [fake.clipboardText, fake.status], [pr, ["Copied " + pr]]);
	}
	// Reveal in Finder and in the Explorer view, from a pull request's file row
	{
		write(path.join(shopWorktree, "docs", "a.md"), "# A\n");
		const row = (fileName, ref = "fix") => ({ changeModel: { fileName }, pullRequest: { number: 7, head: { ref } } });
		const { fake } = await start({ folder: shopWorktree });
		const revealed = () => fake.executed.filter((c) => c[0] === "revealFileInOS" || c[0] === "revealInExplorer").map((c) => [c[0], c[1].fsPath]);
		await fake.run("openProject.revealPullRequestFileInOS", row("docs/a.md"));
		await fake.run("openProject.revealPullRequestFileInExplorer", row("docs/a.md"));
		check(
			"a file row's file in this worktree is shown in Finder, or in the Explorer view",
			revealed(),
			[
				["revealFileInOS", fs.realpathSync(path.join(shopWorktree, "docs", "a.md"))],
				["revealInExplorer", fs.realpathSync(path.join(shopWorktree, "docs", "a.md"))],
			],
		);
		await fake.run("openProject.revealPullRequestFileInOS", { kind: "folder", name: "docs", path: "docs" });
		await fake.run("openProject.copyPullRequestFileRelativePath", { kind: "folder", name: "docs", path: "lib/docs" });
		check("a folder row's folder is shown in Finder, and its whole path copied", [revealed().at(-1), fake.clipboardText], [["revealFileInOS", fs.realpathSync(path.join(shopWorktree, "docs"))], "lib/docs"]);
		const shown = revealed().length;
		await fake.run("openProject.revealPullRequestFileInOS", row("docs/gone.md"));
		await fake.run("openProject.revealPullRequestFileInOS", row("docs/a.md", "feature/login"));
		await fake.run("openProject.revealPullRequestFileInOS", {});
		check(
			"a file not on disk, a pull request checked out elsewhere, or no file row says so instead",
			[revealed().length - shown, fake.messages.map((m) => m.text)],
			[
				0,
				[
					"docs/gone.md isn't in this worktree, as the pull request deletes it.",
					"docs/a.md is on pull request #7's branch feature/login, which isn't checked out in this window.",
					"No pull request file was selected.",
				],
			],
		);
		fs.rmSync(path.join(shopWorktree, "docs"), { recursive: true, force: true });
	}
	// Copy File, from the same row: the file itself goes to the clipboard
	{
		write(path.join(shopWorktree, "docs", "a.md"), "# A\n");
		const row = (fileName) => ({ changeModel: { fileName }, pullRequest: { number: 7, head: { ref: "fix" } } });
		const { fake } = await start({ folder: shopWorktree });
		osascriptCalls.length = 0;
		await fake.run("openProject.copyPullRequestFile", row("docs/a.md"));
		await fake.run("openProject.copyPullRequestFile", row("docs/gone.md"));
		const root = git(shopWorktree, "rev-parse", "--show-toplevel").trim();
		check(
			"a file row's file is put on the clipboard as a file, and a deleted one says so",
			[osascriptCalls.map((args) => args.at(-1)), osascriptCalls[0].slice(0, -1).filter((a) => a !== "-e"), fake.status.at(-1), fake.messages.map((m) => m.text)],
			[
				[path.join(root, "docs", "a.md")],
				["on run argv", "set the clipboard to (POSIX file (item 1 of argv))", "end run"],
				"Copied a.md",
				["docs/gone.md isn't in this worktree, as the pull request deletes it."],
			],
		);
		osascriptCalls.length = 0;
		await fake.run("openProject.copyPullRequestFile", fake.vscode.Uri.file(path.join(root, "docs", "a.md")));
		check("a file given by its address, as Markdown Diff's page gives it, is copied the same way", osascriptCalls.map((args) => args.at(-1)), [path.join(root, "docs", "a.md")]);
		osascriptCalls.length = 0;
		fake.messages.length = 0;
		const platform = Object.getOwnPropertyDescriptor(process, "platform");
		Object.defineProperty(process, "platform", { value: "linux" });
		try {
			await fake.run("openProject.copyPullRequestFile", row("docs/a.md"));
		} finally {
			Object.defineProperty(process, "platform", platform);
		}
		check(
			"off macOS it runs no osascript and says Copy Path is there instead",
			[osascriptCalls, fake.messages.map((m) => [m.level, m.text])],
			[[], [["error", "Copy File copies a file as Finder does, which only works on macOS. Copy Path copies where it is."]]],
		);
		const menu = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).contributes.menus["view/item/context"].find((m) => m.command === "openProject.copyPullRequestFile");
		check("and its menu item shows only on macOS", /&& isMac$/.test(menu.when), true);
		fs.rmSync(path.join(shopWorktree, "docs"), { recursive: true, force: true });
	}
	// Copy Path and Copy Relative Path, from the same row, deleted files too
	{
		write(path.join(shopWorktree, "docs", "a.md"), "# A\n");
		const row = (fileName, ref = "fix") => ({ changeModel: { fileName }, pullRequest: { number: 7, head: { ref } } });
		const { fake } = await start({ folder: shopWorktree });
		const copied = [];
		for (const [command, name] of [
			["openProject.copyPullRequestFilePath", "docs/a.md"],
			["openProject.copyPullRequestFileRelativePath", "docs/a.md"],
			["openProject.copyPullRequestFilePath", "docs/gone.md"],
		]) {
			await fake.run(command, row(name));
			copied.push(fake.clipboardText);
		}
		const root = git(shopWorktree, "rev-parse", "--show-toplevel").trim();
		check(
			"a file row's path is copied whole or from its worktree's top, even when the pull request deletes it",
			copied,
			[path.join(root, "docs", "a.md"), path.join("docs", "a.md"), path.join(root, "docs", "gone.md")],
		);
		await fake.run("openProject.copyPullRequestFilePath", row("docs/a.md", "feature/login"));
		check(
			"a pull request checked out elsewhere says so and copies nothing",
			[fake.clipboardText, fake.messages.map((m) => m.text)],
			[path.join(root, "docs", "gone.md"), ["docs/a.md is on pull request #7's branch feature/login, which isn't checked out in this window."]],
		);
		fs.rmSync(path.join(shopWorktree, "docs"), { recursive: true, force: true });
	}
	// Copy File Name, from a file row, an editor tab or Explorer row, or the
	// active editor
	{
		const { fake } = await start({ folder: plain });
		const copied = [];
		for (const target of [
			{ changeModel: { fileName: "docs/gone.md" } },
			{ scheme: "file", path: "/repo/src/shape_sizes.groovy" },
			{ scheme: "review", path: "/src/checkout.ts" },
			{ scheme: "untitled", path: "Untitled-1" },
		]) {
			await fake.run("openProject.copyFileName", target);
			copied.push(fake.clipboardText);
		}
		fake.vscode.window.activeTextEditor = { document: { uri: { scheme: "file", path: "/repo/README.md" } } };
		await fake.run("openProject.copyFileName");
		copied.push(fake.clipboardText);
		check(
			"Copy File Name copies only the name, whatever the file came from",
			[copied, fake.status.at(-1)],
			[["gone.md", "shape_sizes.groovy", "checkout.ts", "Untitled-1", "README.md"], "Copied README.md"],
		);
		fake.vscode.window.activeTextEditor = undefined;
		await fake.run("openProject.copyFileName");
		check("with no file it says so", fake.messages.map((m) => m.text), ["No file was selected."]);
	}
	{
		const { fake } = await start({ folder: plain });
		await fake.run("openProject.openPullRequest", { pullRequestModel: { html_url: pr } });
		await until(() => fake.messages.length);
		check(
			"a pull request picked in the GitHub Pull Requests list opens as its link does",
			fake.messages.map((m) => m.text),
			["No clone of acme/shop found. Open it once with Open Project, then try again."],
		);
	}
	{
		const { fake } = await start({ folder: plain });
		fake.uriHandlers[0].handleUri(link(pr));
		await until(() => fake.messages.length);
		check(
			"with no clone of the repository it says so",
			fake.messages.map((m) => m.text),
			["No clone of acme/shop found. Open it once with Open Project, then try again."],
		);
	}
	{
		prBranch = "";
		const { fake } = await start({ folder: plain, globalState: { projects: [shopWorktree] } });
		fake.uriHandlers[0].handleUri(link(pr));
		await until(() => fake.messages.length);
		check("the clone is found from a known worktree, matching owner/repo in any case", ghCalls.pop(), [
			"pr",
			"view",
			"7",
			"--repo",
			"acme/shop",
			"--json",
			"number,headRefName,isCrossRepository,headRepositoryOwner",
		]);
		check(
			"gh failing is an error",
			fake.messages.map((m) => m.text),
			["Could not read the branch of acme/shop#7 with gh."],
		);
	}
	{
		prBranch = "fix";
		// origin's copy of the branch, as a fetch would leave it
		git(shop, "update-ref", "refs/remotes/origin/fix", "fix");
		const { fake, state } = await start({ folder: shop, globalState: { projects: [shop] } });
		fake.uriHandlers[0].handleUri(link(`${pr}/files`));
		await until(() => opened(fake).length);
		check("the worktree with the branch checked out is opened", opened(fake), [
			[workspaceFile(shopWorktree, "shop"), { forceReuseWindow: true }],
		]);
		check("with the pull request remembered for it", state.pendingPullRequest, { url: pr, dir: shopWorktree });
		check(
			"and, before the reload, Pull Requests is asked to save what the new window's first frame draws",
			fake.executed.find((e) => e[0] === "pullRequests.prepareWindow"),
			["pullRequests.prepareWindow", { dir: shopWorktree, branch: "fix", url: pr, number: 7 }],
		);
		check(
			"and Layout Modes is told the new window opens on This Pull Request, so its replay doesn't race ours",
			fake.executed.find((e) => e[0] === "layoutModes.rememberView"),
			["layoutModes.rememberView", "workbench.view.extension.thisPullRequest", shopWorktree],
		);
		await until(() => upstream("fix"));
		check(
			"and its branch tracks origin's, for the GitHub Pull Requests extension to find the pull request",
			upstream("fix"),
			"origin/fix",
		);
	}
	{
		const { fake, state } = await start({
			folder: shopWorktree,
			globalState: { pendingPullRequest: { url: pr, dir: shopWorktree } },
		});
		check("the new window shows the This Pull Request side bar first thing, then the remembered pull request's overview", fake.executed, [
			"workbench.view.extension.thisPullRequest",
			["pullRequests.openOverview", { number: Number(pr.match(/\/pull\/(\d+)/)[1]) }],
		]);
		check("and opens nothing outside VS Code", fake.opened, []);
		check("and forgets it", state.pendingPullRequest, undefined);
	}
	{
		const { fake, state } = await start({
			folder: shop,
			globalState: { pendingPullRequest: { url: pr, dir: shopWorktree } },
		});
		check("another folder's window leaves it", [fake.opened, state.pendingPullRequest.dir], [[], shopWorktree]);
	}
	{
		prBranch = "fix";
		const { fake } = await start({ folder: shopWorktree });
		fake.uriHandlers[0].handleUri(link(pr));
		await until(() => fake.executed.some((e) => e[0] === "pullRequests.openOverview"));
		check(
			"already on the branch's worktree, it just shows the pull request",
			[fake.opened.length, opened(fake), fake.executed.filter((e) => e[0] === "pullRequests.openOverview").length],
			[0, [], 1],
		);
	}
	{
		prBranch = "feature/login";
		const { fake } = await start({ folder: shop });
		fake.uriHandlers[0].handleUri(link(pr));
		await until(() => opened(fake).length);
		const made = path.join(`${shop}.worktrees`, "feature-login");
		check(
			"with no worktree on the branch one is made beside the clone",
			git(made, "branch", "--show-current"),
			"feature/login",
		);
		check("then opened", opened(fake), [[workspaceFile(made, "shop"), { forceReuseWindow: true }]]);
		check(
			"a notification shows from the start until the window reloads",
			fake.progress.map((p) => p.title),
			["Opening #7 in its worktree"],
		);

		prBranch = "missing";
		fake.uriHandlers[0].handleUri(link(pr));
		await until(() => fake.messages.length);
		check(
			"a worktree that can't be made is an error",
			/^Could not create the worktree: fatal/.test(fake.messages[0].text),
			true,
		);
	}
	{
		// A fork's pull request whose branch is called main, like this clone's
		const mainTip = git(shop, "rev-parse", "main");
		git(shop, "commit", "-q", "--allow-empty", "-m", "from the fork");
		const forkTip = git(shop, "rev-parse", "HEAD");
		git(shop, "reset", "-q", "--hard", "HEAD~1");
		pullHeads.set(50, forkTip);
		prBranch = "main";
		prFork = "bob";
		const forkPr = "https://github.com/acme/shop/pull/50";
		const { fake } = await start({ folder: shop });
		fake.uriHandlers[0].handleUri(link(forkPr));
		await until(() => opened(fake).length);
		const made = path.join(`${shop}.worktrees`, "pr-50-from-bob");
		check(
			"a fork's pull request opens its own commit, on a branch named after its number and owner, not this clone's main",
			[git(made, "branch", "--show-current"), git(made, "rev-parse", "HEAD") === forkTip, git(shop, "rev-parse", "main") === mainTip],
			["pr-50-from-bob", true, true],
		);
		check(
			"with no tracking branch, but the setting the GitHub Pull Requests extension finds it by",
			[upstream("pr-50-from-bob"), git(shop, "config", "branch.pr-50-from-bob.github-pr-owner-number")],
			["", "acme#shop#50"],
		);
		check("then opened", opened(fake), [[workspaceFile(made, "shop"), { forceReuseWindow: true }]]);

		// The fork pushes again
		git(made, "commit", "-q", "--allow-empty", "-m", "pushed again");
		const newer = git(made, "rev-parse", "HEAD");
		git(made, "reset", "-q", "--hard", "HEAD~1");
		pullHeads.set(50, newer);
		const again = await start({ folder: shop });
		again.fake.uriHandlers[0].handleUri(link(forkPr));
		await until(() => opened(again.fake).length);
		check(
			"opening it again moves that worktree up to its last commit rather than making another",
			[git(made, "rev-parse", "HEAD") === newer, git(shop, "worktree", "list").split("\n").filter((l) => l.includes("pr-50")).length],
			[true, 1],
		);

		// The fork rewrites its history: a commit that doesn't follow newer
		const rewrite = (message) => {
			const sha = git(shop, "commit-tree", "-p", `${newer}~1`, "-m", message, `${newer}^{tree}`);
			pullHeads.set(50, sha);
			return sha;
		};
		const openAgain = async () => {
			const { fake } = await start({ folder: shop });
			fake.uriHandlers[0].handleUri(link(forkPr));
			await until(() => opened(fake).length);
			return fake.messages.filter((m) => m.level === "warning").map((m) => m.text);
		};
		const rewritten = rewrite("rewritten");
		const quiet = await openAgain();
		check(
			"when the fork rewrites its history, a worktree still where it was last brought moves onto the new history, with no warning",
			[git(made, "rev-parse", "HEAD") === rewritten, quiet],
			[true, []],
		);

		git(made, "commit", "-q", "--allow-empty", "-m", "my own");
		const mine = git(made, "rev-parse", "HEAD");
		rewrite("rewritten again");
		const warned = await openAgain();
		check(
			"a worktree with a commit of your own is left as it is, and a warning says it's on old commits",
			[git(made, "rev-parse", "HEAD") === mine, warned.length, /^pr-50-from-bob is left on its old commits, not #50's last one: the fork rewrote its history/.test(warned[0] || "")],
			[true, 1, true],
		);

		// The branch with no worktree, still where it was last brought
		git(made, "reset", "-q", "--hard", pullHeads.get(50));
		git(shop, "config", "branch.pr-50-from-bob.github-pr-head", pullHeads.get(50));
		git(shop, "worktree", "remove", "--force", made);
		const third = rewrite("rewritten a third time");
		const none = await openAgain();
		check(
			"with the branch and no worktree, the fork's rewritten history is what the new worktree opens on",
			[git(made, "rev-parse", "HEAD") === third, none],
			[true, []],
		);
		prFork = "";
	}
	{
		// Pull request 7's last commit, as Pull Requests fetches it by number
		git(shop, "commit", "-q", "--allow-empty", "-m", "seven");
		git(shop, "update-ref", "refs/pull-requests/merged/7", "HEAD");
		git(shop, "reset", "-q", "--hard", "HEAD~1");
		ghCalls.length = 0;
		const { fake } = await start({ folder: shop });
		await fake.run("openProject.openPullRequest", { html_url: pr, merged: true });
		await until(() => opened(fake).length);
		const made = path.join(`${shop}.worktrees`, "pr-7-merged");
		check(
			"a merged one gets a worktree at its last commit, with no branch, without asking gh for its branch",
			[git(made, "rev-parse", "HEAD") === git(shop, "rev-parse", "refs/pull-requests/merged/7"), git(made, "branch", "--show-current"), ghCalls.length],
			[true, "", 0],
		);
		check(
			"then opened, Pull Requests told it's that merged one",
			[opened(fake), fake.executed.find((e) => e[0] === "pullRequests.prepareWindow")],
			[[[workspaceFile(made, "shop"), { forceReuseWindow: true }]], ["pullRequests.prepareWindow", { dir: made, branch: "HEAD", url: pr, number: 7, merged: true }]],
		);
		const again = await start({ folder: made });
		await again.fake.run("openProject.openPullRequest", { html_url: pr, merged: true });
		await until(() => again.fake.executed.some((e) => e[0] === "pullRequests.showMerged"));
		check("from its own worktree, it just shows its files and commits", [opened(again.fake), again.fake.executed.at(-1)], [[], ["pullRequests.showMerged", { number: 7 }]]);
	}
	{
		const second = repo(path.join(home, "elsewhere", "shop2"), "https://github.com/acme/shop");
		prBranch = "fix";
		const { fake } = await start({ folder: plain, globalState: { projects: [shop, second] } });
		fake.answers.push(undefined);
		fake.uriHandlers[0].handleUri(link(pr));
		await until(() => fake.messages.length);
		await settle();
		const [{ items, options }] = fake.messages;
		check(
			"with two clones you pick which",
			[items.map((i) => i.dir), options.placeHolder],
			[[shop, second], "Open acme/shop#7 from"],
		);
		check("picking none opens nothing", opened(fake), []);
	}

	// Clean Up Merged Worktrees, through git worktrees-clean
	{
		const { fake } = await start({ folder: shop });
		cleanAnswer = () => undefined;
		await fake.run("openProject.cleanMergedWorktrees");
		check(
			"without git worktrees-clean, it says how to install it",
			fake.messages.map((m) => [m.level, m.text]),
			[["error", "git worktrees-clean isn't installed. Install it with: brew install justinkek/tap/git-worktrees-clean"]],
		);
	}
	{
		const { fake } = await start({ folder: shop, settings: { "openProject.worktreesCleanInstallHint": "pipx install git-worktrees-clean" } });
		cleanAnswer = () => undefined;
		await fake.run("openProject.cleanMergedWorktrees");
		check("openProject.worktreesCleanInstallHint changes how it says to install it", fake.messages.map((m) => m.text), ["git worktrees-clean isn't installed. Install it with: pipx install git-worktrees-clean"]);
	}
	{
		const { fake } = await start({ folder: shop, settings: { "openProject.worktreesCleanInstallHint": "" } });
		cleanAnswer = () => undefined;
		await fake.run("openProject.cleanMergedWorktrees");
		check("and an empty one only says it isn't installed", fake.messages.map((m) => m.text), ["git worktrees-clean isn't installed."]);
	}
	{
		const { fake } = await start({ folder: shop });
		cleanCalls.length = 0;
		cleanAnswer = () => ({
			code: 0,
			out: `removed 1\n  ${shopWorktree} (fix)\nkept 1\n  ${code}/shop.worktrees/wip (wip) - work not on origin/main\n`,
		});
		await fake.run("openProject.cleanMergedWorktrees");
		check("from the main checkout, it checks every worktree in one run there", cleanCalls, [{ args: [], cwd: shop }]);
		check(
			"and says which were removed, and which were kept and why",
			fake.messages.map((m) => m.text),
			["Removed fix. Kept wip (work not on origin/main)."],
		);
	}
	{
		const { fake } = await start({ folder: shop });
		const other = `${code}/shop.worktrees/other`;
		cleanAnswer = () => ({ code: 0, out: `removed 2\n  ${shopWorktree} (fix)\n  ${other} (other)\nkept 0\n` });
		const asked = [];
		fake.commandResults["betterTerminal.closeShellsIn"] = (dir, options) => {
			asked.push([dir, options.force]);
			if (options.force) return { ended: [{ id: "t3", name: "pi", command: "pi" }], skipped: [] };
			return dir === shopWorktree
				? { ended: [{ id: "t1", name: "zsh", command: "" }, { id: "t2", name: "server", command: "" }], skipped: [{ id: "t3", name: "pi", command: "pi" }] }
				: { ended: [], skipped: [] };
		};
		fake.answers.push("End It");
		await fake.run("openProject.cleanMergedWorktrees");
		check(
			"Better Terminal's shells in each removed worktree end, then one running a command after End It, in its folder only",
			asked,
			[
				[shopWorktree, false],
				[other, false],
				[shopWorktree, true],
			],
		);
		check(
			"and the summary says how many ended and which were left running",
			fake.messages.map((m) => [m.text, m.items]),
			[
				["Removed fix, other. Ended 2 shells in them. Left 1 shell running a command: pi (fix).", ["End It"]],
				["Ended 1 shell.", []],
			],
		);
	}
	{
		const { fake } = await start({ folder: shop });
		const spaced = `${code}/shop.worktrees/fix - old`;
		const bracketed = `${code}/shop.worktrees/fix (2)`;
		cleanAnswer = () => ({ code: 0, out: `removed 2\n  ${spaced} (fix-old)\n  ${bracketed} (fix-2)\nkept 1\n  ${code}/shop.worktrees/a - b (a-b) - work not on origin/main\n` });
		const asked = [];
		fake.commandResults["betterTerminal.closeShellsIn"] = (dir) => (asked.push(dir), { ended: [], skipped: [] });
		await fake.run("openProject.cleanMergedWorktrees");
		check("a removed worktree with \" - \" or brackets in its name ends the shells in it, and in no other folder", asked, [spaced, bracketed]);
		check("and the summary names each whole", fake.messages.map((m) => m.text), ["Removed fix - old, fix (2). Kept a - b (work not on origin/main)."]);
	}
	{
		const { fake } = await start({ folder: shop });
		cleanAnswer = () => ({ code: 0, out: `removed 1\n  ${shopWorktree} (fix)\nkept 0\n` });
		fake.commandResults["betterTerminal.closeShellsIn"] = () => {
			throw new Error("command 'betterTerminal.closeShellsIn' not found");
		};
		await fake.run("openProject.cleanMergedWorktrees");
		check("without Better Terminal, the summary has no shells in it", fake.messages.map((m) => m.text), ["Removed fix."]);
	}
	{
		const { fake } = await start({ folder: shop });
		cleanAnswer = () => ({ code: 0, out: "removed 0\nkept 0\n" });
		await fake.run("openProject.cleanMergedWorktrees");
		check("with nothing merged, it says there's nothing to clean", fake.messages.map((m) => m.text), ["Nothing to clean."]);
	}
	{
		// git worktrees-clean keeps a merged pull request's worktree, as it has
		// no branch
		const made = path.join(`${shop}.worktrees`, "pr-7-merged");
		cleanAnswer = () => ({ code: 0, out: `removed 0\nkept 1\n  ${made} - no branch checked out\n` });
		write(path.join(made, "notes.txt"), "draft");
		const { fake } = await start({ folder: shop });
		await fake.run("openProject.cleanMergedWorktrees");
		check("a merged pull request's worktree with a file of its own is kept", [fake.messages.map((m) => m.text), fs.existsSync(made)], [["Nothing to clean. Kept pr-7-merged (no branch checked out)."], true]);
		fs.rmSync(path.join(made, "notes.txt"));
		const after = await start({ folder: shop });
		await after.fake.run("openProject.cleanMergedWorktrees");
		check("and removed once it's still at the pull request's last commit with no changes", [after.fake.messages.map((m) => m.text), fs.existsSync(made)], [["Removed pr-7-merged."], false]);
	}
	{
		const { fake } = await start({ folder: shop });
		cleanAnswer = () => ({ code: 3, out: "", stderr: "git worktrees-clean: origin/main does not exist.\n" });
		await fake.run("openProject.cleanMergedWorktrees");
		check(
			"a failure from the tool is an error with its message",
			fake.messages.map((m) => [m.level, m.text]),
			[["error", "git worktrees-clean failed: git worktrees-clean: origin/main does not exist."]],
		);
	}
	{
		const extra = path.join(code, "shop.worktrees", "extra");
		git(shop, "worktree", "add", "-q", "-b", "extra", extra);
		const { fake } = await start({ folder: shopWorktree });
		cleanCalls.length = 0;
		cleanAnswer = (args) =>
			args[0] === extra
				? { code: 0, out: `removed 1\n  ${extra} (extra)\nkept 0\n` }
				: { code: 1, out: `removed 0\nkept 1\n  ${args[0]} (other) - uncommitted changes or untracked files\n` };
		await fake.run("openProject.cleanMergedWorktrees");
		const others = git(shop, "worktree", "list", "--porcelain")
			.split("\n")
			.filter((l) => l.startsWith("worktree "))
			.map((l) => l.slice(9))
			.slice(1)
			.filter((d) => d !== shopWorktree);
		check(
			"from a linked worktree, each other worktree is checked on its own, from the main checkout",
			[cleanCalls.map((c) => c.args), cleanCalls.every((c) => c.cwd === shop), others.includes(extra)],
			[others.map((d) => [d]), true, true],
		);
		const kept = others.filter((d) => d !== extra).map((d) => `${path.basename(d)} (uncommitted changes or untracked files)`);
		check(
			"and the one this window has open is kept",
			fake.messages.map((m) => m.text),
			[`Removed extra. Kept ${["fix (open in this window)", ...kept].join(", ")}.`],
		);
		git(shop, "worktree", "remove", "--force", extra);
		git(shop, "branch", "-D", "extra");
	}

	// Clean Up Worktrees
	{
		const yard = repo(path.join(code, "yard"), "https://github.com/acme/yard.git");
		git(yard, "update-ref", "refs/remotes/origin/main", "HEAD");
		const at = (name) => path.join(code, "yard.worktrees", name);
		const make = (name, commit = true) => {
			git(yard, "worktree", "add", "-q", "-b", name, at(name));
			if (commit) git(at(name), "commit", "-q", "--allow-empty", "-m", name);
			return git(at(name), "rev-parse", "HEAD");
		};
		const has = (name) => [fs.existsSync(at(name)), !!git(yard, "branch", "--list", name)];
		const merges = (number, headRefName, headRefOid, state = "MERGED") => ({ number, headRefName, headRefOid, state, author: { login: "alice" }, url: `https://github.com/acme/yard/pull/${number}` });
		const merged = make("merged");
		const moved = make("moved");
		git(at("moved"), "commit", "-q", "--allow-empty", "-m", "later");
		const dirty = make("dirty");
		write(path.join(at("dirty"), "notes.txt"), "draft");
		const busy = make("busy");
		const idle = make("idle");
		const locked = make("locked");
		git(yard, "worktree", "lock", at("locked"));
		const closed = make("closed");
		make("fresh", false);
		const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
		git(yard, "worktree", "add", "-q", "-b", "squashed", at("squashed"));
		process.env.GIT_COMMITTER_DATE = old.toISOString();
		git(at("squashed"), "commit", "-q", "--allow-empty", "-m", "squashed");
		delete process.env.GIT_COMMITTER_DATE;
		fs.utimesSync(git(at("squashed"), "rev-parse", "--path-format=absolute", "--git-path", "index"), old, old);
		git(yard, "worktree", "add", "-q", "--detach", at("loose"));
		git(at("loose"), "commit", "-q", "--allow-empty", "-m", "loose");
		ghList = [merges(1, "merged", merged), merges(2, "moved", moved), merges(3, "dirty", dirty), merges(4, "busy", busy), merges(5, "idle", idle), merges(6, "locked", locked), merges(7, "closed", closed, "CLOSED")];
		lsofAnswer = `p1\ncnode\nfcwd\nn${at("busy")}/src\np2\nczsh\nfcwd\nn${at("idle")}\n`;
		cleanAnswer = () => ({ code: 0, out: `would remove 1\n  ${at("squashed")} (squashed) - 4K - squash merged into origin/main\nkept 0\nwould free 4K\n` });
		const begin = async (folder = yard, globalState = {}) => {
			const { fake, context, state } = await start({ folder, globalState });
			fake.commandResults["betterTerminal.shellsIn"] = (dir) => (dir === at("idle") ? { idle: 1, running: 0 } : { idle: 0, running: 0 });
			fake.ended = [];
			fake.commandResults["betterTerminal.closeShellsIn"] = (dir) => (fake.ended.push(dir), { ended: [], skipped: [] });
			await fake.run("openProject.cleanUpWorktrees");
			return { fake, context, state, page: openCleanUp(fake.panels[0]) };
		};
		// The page's script on the panel's HTML, the messages going both ways
		const openCleanUp = (panel) => {
			const page = openPage(panel.webview.html, { inline: "", script: path.join(__dirname, "..", "media", "clean-up.js") });
			const byId = (id) => page.doc.getElementById(id);
			byId("filter").value = "";
			const post = panel.webview.postMessage;
			panel.webview.postMessage = (msg) => (page.send(msg), post(msg));
			const pump = () => Promise.all(page.posted.splice(0).map((msg) => panel.receive(msg)));
			const rows = () => byId("list").children;
			const name = (row) => row.querySelector(".label").title;
			const row = (label) => rows().find((r) => name(r) === label);
			const ticked = () => rows().filter((r) => r.getAttribute("aria-selected") === "true").map(name);
			return {
				panel,
				byId,
				rows,
				row,
				ticked,
				labels: () => rows().map(name),
				reason: (label) => row(label).querySelector(".reason").textContent,
				click: (label, shiftKey = false) => page.fire(row(label), "click", { shiftKey }),
				press_: (node, extra = {}) => (page.fire(node, "click", extra), pump()),
				press: (id) => (page.fire(byId(id), "click"), pump()),
				key: (key, extra = {}, target = byId("list")) => (page.fire(target, "keydown", { key, ...extra }), pump()),
				type: (text) => ((byId("filter").value = text), page.fire(byId("filter"), "input")),
				only(...labels) {
					for (const label of this.labels()) if (ticked().includes(label) !== labels.includes(label)) this.click(label);
				},
				menu: (key) => (page.fire(byId(key + "Filter"), "click"), byId(key + "Choices").children.map((el) => [el.querySelector(".name").textContent, Number(el.querySelector(".count").textContent), !el.disabled])),
				choose: (key, words) => page.fire(byId(key + "Choices").children.find((el) => el.querySelector(".name").textContent === words), "click"),
				focused: () => page.doc.activeElement,
				scroll: page.scroll,
				scrolled: page.scrolled,
				pump,
				clickOn: (id) => page.fire(byId(id), "click"),
				whole: () => until(() => rows().length && !byId("merged").disabled),
				start: pump,
			};
		};

		{
			cleanCalls.length = 0;
			ghWait = 300;
			const { fake, page } = await begin();
			await page.start();
			check("the page shows the rows before they're checked, none ticked", [page.rows().length, page.ticked(), page.reason("merged"), page.byId("remove").disabled], [10, [], "Checking…", true]);
			page.click("closed");
			page.click("merged");
			page.click("merged");
			await page.whole();
			ghWait = 0;
			check("the ones that lose nothing are ticked, except where you ticked or unticked while it was checking", page.ticked().sort(), ["closed", "idle", "squashed"]);
			check("the button says how many", page.byId("remove").textContent, "Remove 3 worktrees");
			check("each row ends with why it's safe, or a mark and why not", Object.fromEntries(page.labels().map((l) => [l, page.reason(l)]).sort()), {
				busy: "⚠ Check first: used by node",
				closed: "⚠ Check first: not merged",
				dirty: "⚠ Check first: uncommitted changes",
				fresh: "⚠ Check first: used in the last 24 hours",
				idle: "✓ Safe: pull request merged",
				locked: "⚠ Check first: locked",
				loose: "⚠ Check first: not merged",
				merged: "✓ Safe: pull request merged",
				moved: "⚠ Check first: commits after the merge",
				squashed: "✓ Safe: merged into origin/main",
			});
			check("git worktrees-clean only says what it would remove", cleanCalls.map((c) => c.args), [["--dry-run"]]);
			await page.press("clear");
			check("Clear unticks every row", [page.ticked(), page.byId("remove").disabled], [[], true]);
			await page.press("merged");
			check("Select merged ticks the safe ones", page.ticked().sort(), ["idle", "merged", "squashed"]);

			await fake.run("openProject.cleanUpWorktrees");
			check("asked for again, the page already open comes forward", [fake.panels.length, page.panel.revealed], [1, 1]);

			const picking = fake.run("openProject.pickWorktree");
			await until(() => fake.quickPicks.length);
			const qp = fake.quickPicks[0];
			await until(() => qp.items.some((i) => /PR #7/.test(i.description)));
			const listed = qp.items.filter((i) => i.dir && i.dir !== yard);
			check("the rows are the worktree picker's, in its order, words and icon", page.rows().map((r) => [r.dataset.dir, r.querySelector(".label").textContent, r.querySelector(".description").textContent]), listed.map((i) => [i.dir, i.label, i.description]));
			qp.hide();
			await picking;

			await page.key("Escape");
			check("Escape closes the page, removing and asking nothing", [page.panel.disposed, has("merged"), fake.messages], [true, [true, true], []]);
		}
		{
			const { page } = await begin();
			await page.start();
			await page.whole();
			const all = page.labels();
			const at3 = (from, to) => all.slice(from, to + 1);
			await page.press("clear");
			page.click(all[1]);
			page.click(all[4], true);
			check("Shift+click ticks every row from the last one clicked", page.ticked(), at3(1, 4));
			page.click(all[2]);
			page.click(all[4], true);
			check("and unticks them when the row clicked was ticked", page.ticked(), [all[1]]);
			page.click(all[7], true);
			check("from wherever the last click was, up or down", page.ticked(), [all[1], ...at3(4, 7)]);
			page.click(all[5], true);
			check("backwards too", page.ticked(), [all[1], all[4]]);

			await page.press("clear");
			page.click(all[3]);
			await page.key("ArrowDown", { shiftKey: true });
			await page.key("ArrowDown", { shiftKey: true });
			check("Shift+Down ticks each row it passes", page.ticked(), at3(3, 5));
			await page.key("ArrowDown");
			await page.key(" ");
			check("Down and Space tick one", page.ticked(), at3(3, 6));
			await page.key("ArrowUp");
			await page.key("ArrowUp");
			await page.key(" ", { shiftKey: true });
			check("Shift+Space sets the range to that row", page.ticked(), [all[3]]);
			await page.key("a", { metaKey: true });
			check("Cmd+A ticks every row", page.ticked(), all);

			await page.press("clear");
			const shown = all.filter((l) => ["dirty", "busy", "closed"].includes(l));
			page.click(shown[0]);
			await page.key("ArrowDown");
			page.type("not-there");
			check("a filter nothing matches says so", [page.rows().length, page.byId("message").textContent, page.byId("remove").textContent], [0, "No worktrees match.", "Remove 1 worktree (1 not shown)"]);
			page.type("ALICE");
			const some = page.labels();
			check("the filter matches a row's other words, whatever their case", [some.includes("closed"), some.includes("fresh")], [true, false]);
			page.click(some[0]);
			page.click(some.at(-1), true);
			page.type("");
			check("a range covers only the rows shown", page.ticked().every((l) => some.includes(l)), true);
			page.type("busy");
			await page.key("Escape", {}, page.byId("filter"));
			check("Escape in the filter clears it first", [page.labels().length, page.panel.disposed], [all.length, false]);
		}
		{
			const { page } = await begin(at("merged"));
			await page.start();
			await page.whole();
			check("with one author there is no author filter", [page.byId("authorPick").hidden, page.byId("clearFilters").hidden], [true, true]);
			check("the window's own worktree and the main checkout aren't listed", page.labels().filter((l) => ["merged", "yard"].includes(l)), []);
		}
		{
			const { fake, page } = await begin();
			await page.start();
			await page.whole();
			const part = (label, cls) => page.row(label).querySelector(cls);
			const windows = () => opened(fake).splice(0).map(([file, options]) => [file, options, fs.existsSync(file) && JSON.parse(fs.readFileSync(file, "utf8")).folders]);
			const clickOn = (label, cls, extra = {}) => page.press_(part(label, cls), extra);
			const inHere = (name) => [[workspaceFile(at(name), "yard"), { forceReuseWindow: true }, [{ path: at(name) }]]];
			const forget = () => fake.executed.splice(0);
			await page.press("clear");
			page.click("busy");
			const ticks = page.ticked();
			await clickOn("closed", ".open");
			check("a row's button opens its worktree in this window, as the worktree picker does", windows(), inHere("closed"));
			check("labelled, as it's only an icon", [part("closed", ".open").getAttribute("aria-label"), part("closed", ".open").title], ["Open worktree closed", "Open worktree (⌘Enter)"]);
			forget();
			await clickOn("idle", ".label", { metaKey: true });
			check("so does Cmd+click on the row", windows(), inHere("idle"));
			forget();
			await page.key("Enter", { metaKey: true });
			check("and Cmd+Enter, on the row the keys are on", windows(), inHere("busy"));
			forget();
			await clickOn("closed", ".pr");
			check("its pull request is a link that opens it", [part("closed", ".pr").textContent, part("closed", ".pr").getAttribute("role"), fake.opened.map(String)], ["PR #7 closed by alice", "link", ["https://github.com/acme/yard/pull/7"]]);
			check("a row with none has no link", [part("fresh", ".pr"), part("loose", ".pr")], [null, null]);
			check("none of them ticks a row, asks, or closes the page", [page.ticked(), windows(), fake.messages, page.panel.disposed], [ticks, [], [], false]);
			const all = page.labels();
			const range = all.slice(Math.min(all.indexOf("busy"), all.indexOf("merged")), Math.max(all.indexOf("busy"), all.indexOf("merged")) + 1);
			page.click("merged", true);
			check("and Shift+click still goes from the last row clicked", page.ticked(), range);

			await page.key("Enter", {}, part("busy", ".pr"));
			check("Enter on a row's link doesn't remove the ticked ones", fake.messages, []);
			await page.panel.receive({ type: "open", dir: other });
			await page.panel.receive({ type: "openPullRequest", dir: other });
			check("a folder that isn't listed opens nothing", [windows(), fake.opened.length], [[], 1]);

			page.only("merged");
			const quiet = lsofAnswer;
			lsofAnswer += `p3\ncnode\nfcwd\nn${at("merged")}\n`;
			fake.answers.push("Remove");
			await page.press("remove");
			lsofAnswer = quiet;
			check("one a program started in once it was opened is kept", [has("merged")[0], fake.messages.at(-1).text], [true, "Nothing to clean. Kept merged (node started in it since it was checked)."]);

			git(yard, "worktree", "add", "-q", "--detach", at("vanished"));
			const again = await (page.panel.dispose(), begin());
			await again.page.start();
			await again.page.whole();
			fs.rmSync(at("vanished"), { recursive: true });
			await again.page.press_(again.page.row("vanished").querySelector(".open"));
			check("a folder that is gone says so and opens no window", [opened(again.fake), again.fake.messages.map((m) => m.text)], [[], ['Couldn\'t open worktree "vanished": its folder is gone.']]);
			git(yard, "worktree", "prune");
			again.page.panel.dispose();
		}
		{
			// What the page showed comes back once the window has been elsewhere
			const copy = (value) => JSON.parse(JSON.stringify(value));
			const first = await begin();
			await first.page.start();
			await first.page.whole();
			first.page.only("merged", "dirty", "closed", "moved");
			first.page.menu("safety");
			first.page.choose("safety", "Check first");
			first.page.type("alice");
			first.page.scroll(120);
			await first.page.press_(first.page.row("dirty").querySelector(".open"));
			const kept = copy(first.state);
			const ticks = (state) => state.cleanUpPage[yard].ticks.map((t) => path.basename(t.dir)).sort();
			check("the page's ticks are saved before its worktree opens", [opened(first.fake).length, ticks(kept)], [1, ["closed", "dirty", "merged", "moved"]]);
			// The window closing its pages as it goes doesn't forget them
			first.page.panel.dispose();
			first.context.subscriptions.forEach((s) => s.dispose && s.dispose());
			await sleep(1200);
			check("a window that goes keeps them", ticks(first.state), ["closed", "dirty", "merged", "moved"]);

			git(at("moved"), "commit", "-q", "--allow-empty", "-m", "since it was ticked");
			const onDirty = await begin(at("dirty"), copy(kept));
			await onDirty.page.start();
			check("on the worktree opened, the others' ticks come back at once, but not one with a new commit", [onDirty.page.labels().length > 0, onDirty.page.ticked().sort(), onDirty.page.labels().includes("dirty")], [true, ["closed", "merged"], false]);
			await onDirty.page.whole();
			check("and the filters, the text and the scroll once it's checked", [onDirty.page.labels().sort().join(), onDirty.page.byId("safetyFilter").textContent, onDirty.page.byId("filter").value, onDirty.page.scrolled(), onDirty.page.byId("remove").textContent], ["busy,closed,locked,moved", "Safety: Check first", "alice", 120, "Remove 2 worktrees (1 not shown)"]);
			onDirty.page.click("busy");
			await onDirty.page.pump();
			check("the tick of the worktree the window is on is kept", ticks(onDirty.state), ["busy", "closed", "dirty", "merged"]);

			const back = await begin(yard, copy(onDirty.state));
			await back.page.start();
			await back.page.whole();
			back.page.clickOn("clearFilters");
			check("and is back once the window moves on, with no other ticked", back.page.ticked().sort(), ["busy", "closed", "dirty", "merged"]);

			git(yard, "worktree", "add", "-q", "--detach", at("spare"));
			back.page.panel.dispose();
			await back.fake.run("openProject.cleanUpWorktrees");
			const anew = openCleanUp(back.fake.panels[1]);
			await anew.start();
			await anew.whole();
			check("closing the page forgets them", [anew.ticked().sort(), anew.byId("filter").value, anew.scrolled()], [["idle", "merged", "squashed"], "", 0]);
			anew.only("spare");
			back.fake.answers.push("Remove");
			const removed = anew.press("remove");
			await until(() => !fs.existsSync(at("spare")) && !anew.labels().includes("spare"));
			await removed;
			await anew.pump();
			check("a removal forgets the ticks", [back.state.cleanUpPage[yard].ticks], [[]]);
			anew.panel.dispose();
			await until(() => !back.state.cleanUpPage[yard]);
			check("and closing it for good, the rest", back.state.cleanUpPage, {});
		}
		{
			const before = ghList;
			ghList = [...before, { ...merges(8, "fresh", "0", "OPEN"), isDraft: true, author: { login: "bob" } }, merges(9, "extra", make("extra"))];
			ghWait = 300;
			const { fake, page } = await begin();
			await page.start();
			const disabled = () => ["pr", "safety", "used", "author"].map((key) => page.byId(key + "Filter").disabled);
			check("the filters wait while the worktrees are checked", [disabled(), page.byId("authorPick").hidden], [[true, true, true, true], true]);
			await page.whole();
			ghWait = 0;
			check("and can be used once they are, the author's with more than one", [disabled(), page.byId("authorPick").hidden, page.byId("clearFilters").hidden], [[false, false, false, false], false, true]);
			const every = page.labels();
			const sorted = () => page.labels().sort();
			check("the pull request filter counts each state, one with none dimmed", page.menu("pr"), [["Merged", 7, true], ["Closed", 1, true], ["Open", 0, false], ["Draft", 1, true], ["No pull request", 2, true]]);
			page.choose("pr", "Closed");
			page.choose("pr", "No pull request");
			check("several choices show the rows of any", [sorted(), page.byId("prFilter").textContent, page.byId("clearFilters").hidden, page.byId("prChoices").hidden], [["closed", "loose", "squashed"], "Pull request: 2", false, false]);
			check("the other filters count only those rows", page.menu("safety"), [["Safe", 1, true], ["Check first", 2, true], ["Uncommitted changes", 0, false], ["Locked", 0, false], ["In use", 0, false], ["Not merged", 2, true], ["Commits after the merge", 0, false], ["Used in the last 24 hours", 0, false], ["Pull request open", 0, false]]);
			check("opening one menu closes the other", [page.byId("prChoices").hidden, page.byId("safetyChoices").hidden, page.byId("prFilter").getAttribute("aria-expanded"), page.byId("safetyFilter").getAttribute("aria-expanded")], [true, false, "false", "true"]);
			page.choose("safety", "Not merged");
			check("two filters show the rows of both, with the text filter", [sorted(), (page.type("loose"), page.labels())], [["closed", "loose"], ["loose"]]);
			page.clickOn("clearFilters");
			check("Clear filters shows every row again", [page.labels(), page.byId("filter").value, page.byId("prFilter").textContent, page.byId("clearFilters").hidden], [every, "", "Pull request", true]);

			page.menu("safety");
			page.choose("safety", "Check first");
			check("Check first shows every one that isn't safe", sorted(), ["busy", "closed", "dirty", "fresh", "locked", "loose", "moved"]);
			page.choose("safety", "Check first");
			page.choose("safety", "In use");
			page.choose("safety", "Locked");
			check("or only those of the reasons picked", sorted(), ["busy", "locked"]);
			await page.press("clear");
			page.click("busy");
			await page.key("a", { metaKey: true });
			page.clickOn("clearFilters");
			check("Cmd+A ticks only the rows shown", page.ticked().sort(), ["busy", "locked"]);

			check("the last used filter counts the rows older than each", page.menu("used"), [["Any time", 11, true], ["Over 1 day", 1, true], ["Over 1 week", 0, false], ["Over 1 month", 0, false]]);
			page.choose("used", "Over 1 day");
			check("and takes one choice, closing", [page.labels(), page.byId("usedFilter").textContent, page.byId("usedChoices").hidden], [["squashed"], "Last used: Over 1 day", true]);
			await page.press("merged");
			check("Select merged leaves the ticks on hidden rows", [page.ticked(), page.byId("remove").textContent], [["squashed"], "Remove 3 worktrees (2 not shown)"]);
			page.clickOn("clearFilters");
			check("and ticks none of them", page.ticked().sort(), ["busy", "locked", "squashed"]);

			check("the author filter lists the pull requests' authors", page.menu("author"), [["alice", 8, true], ["bob", 1, true]]);
			page.choose("author", "bob");
			check("and shows theirs", page.labels(), ["fresh"]);
			page.clickOn("clearFilters");

			page.byId("safetyFilter").focus();
			await page.key("ArrowDown", {}, page.byId("safetyFilter"));
			check("Down on a filter opens its menu", [page.byId("safetyChoices").hidden, page.focused().dataset.value], [false, "safe"]);
			await page.key("ArrowDown", {}, page.focused());
			check("Down in it goes to the next choice, not the next worktree", page.focused().dataset.value, "check");
			page.choose("safety", "Check first");
			check("which keeps the focus once picked", [page.focused().dataset.value, page.focused().getAttribute("aria-checked")], ["check", "true"]);
			await page.key("Escape", {}, page.focused());
			check("Escape closes only the menu", [page.byId("safetyChoices").hidden, page.focused().id, page.panel.disposed], [true, "safetyFilter", false]);
			page.clickOn("clearFilters");

			await page.press("clear");
			page.menu("pr");
			page.choose("pr", "Merged");
			page.menu("safety");
			page.choose("safety", "Safe");
			const safe = page.labels();
			page.click(safe[0]);
			page.click(safe.at(-1), true);
			check("a range covers only the rows the filters show", [page.ticked(), page.byId("remove").textContent], [safe, `Remove ${safe.length} worktrees`]);
			page.only("extra");
			fake.answers.push("Remove");
			await page.press("remove");
			await page.whole();
			check("the filters stay on after a removal", [has("extra"), page.labels(), page.byId("prFilter").textContent, page.byId("safetyFilter").textContent], [[false, false], safe.filter((l) => l !== "extra"), "Pull request: Merged", "Safety: Safe"]);
			page.menu("pr");
			page.choose("pr", "Merged");
			page.choose("pr", "Draft");
			check("filters nothing matches say so", [page.rows().length, page.byId("message").textContent, page.byId("merged").disabled], [0, "No worktrees match.", true]);
			page.panel.dispose();
			const again = await begin();
			await again.page.start();
			await again.page.whole();
			check("and a new page has none on", again.page.labels(), every.filter((l) => l !== "extra"));
			ghList = before;
		}
		{
			const { fake } = await start({ folder: yard });
			const picking = fake.run("openProject.pickWorktree");
			await until(() => fake.quickPicks.length);
			check("the worktree picker has a button for it", fake.quickPicks[0].buttons.map((b) => b.tooltip), ["Clean Up Worktrees…"]);
			fake.quickPicks[0].triggerTitleButton();
			await picking;
			check("which opens it", fake.panels.map((p) => p.title), ["Clean Up Worktrees"]);
			const html = fake.panels[0].webview.html;
			const nonce = (html.match(/nonce-([0-9a-f]+)/) || [])[1];
			check("the page runs no script but its own", [/default-src 'none'/.test(html), /unsafe/.test(html), [...html.matchAll(/<script nonce="([^"]*)"/g)].every((m) => m[1] === nonce)], [true, false, true]);
		}
		{
			const { fake, page } = await begin();
			await page.start();
			await page.whole();
			page.only("merged", "dirty");
			fake.answers.push(undefined);
			await page.key("Enter");
			check("saying no to the question removes nothing", [has("merged"), has("dirty"), fake.messages.length, page.ticked().sort()], [[true, true], [true, true], 1, ["dirty", "merged"]]);
		}
		{
			const { fake, page } = await begin();
			await page.start();
			await page.whole();
			page.only("merged", "idle", "squashed", "moved");
			fake.answers.push(() => {
				write(path.join(at("merged"), "new.txt"), "just written");
				git(at("squashed"), "commit", "-q", "--allow-empty", "-m", "just committed");
				return "Remove";
			});
			await page.press("remove");
			const [question, report] = fake.messages;
			check("one question names how many, and the branches lost", [question.text, question.options.detail], ["Remove 4 worktrees and their branches?", "These branches are deleted without being merged: moved.\nThis can't be undone."]);
			check("one that changed after it was checked is kept, and the rest are removed with their branches", [has("merged"), has("squashed"), has("idle"), has("moved")], [[true, true], [true, true], [false, false], [false, false]]);
			check("which the report says", [report.text.includes("merged (its files changed since it was checked)"), report.text.includes("squashed (its commits changed since it was checked)"), /^Removed .*\. Kept /.test(report.text)], [true, true, true]);
			check("Better Terminal's shells in the removed ones end", fake.ended.sort(), [at("idle"), at("moved")]);
			check("the page stays open without the removed ones, nothing ticked", [page.panel.disposed, page.labels().includes("idle"), page.labels().includes("merged"), page.ticked()], [false, false, true, []]);
			await until(() => /uncommitted/.test(page.reason("merged")));
			check("and checks the rest again", page.reason("merged"), "⚠ Check first: uncommitted changes");
		}
		{
			const { fake, page } = await begin();
			await page.start();
			await page.whole();
			page.only("dirty", "busy", "locked", "loose", "fresh");
			fake.answers.push("Remove");
			await page.key("Enter");
			check("the question says what each unsafe one loses", fake.messages[0].options.detail, "Uncommitted files are deleted in: dirty.\nCommits that may be on no branch are lost in: loose.\nLocked: locked.\nUsed by a program: busy (node).\nThis can't be undone.");
			check("and they're removed once confirmed", ["dirty", "busy", "locked", "loose", "fresh"].map((n) => fs.existsSync(at(n))), [false, false, false, false, false]);
			check("the main checkout is untouched", git(yard, "branch", "--show-current"), "main");
		}
		{
			const { fake, page } = await begin();
			await page.start();
			await page.whole();
			page.only("merged", "closed", "squashed");
			fake.answers.push(() => {
				git(yard, "worktree", "remove", "--force", at("closed"));
				return "Remove";
			});
			await page.press("remove");
			check("one that can't be removed doesn't stop the rest", [has("squashed")[0], fake.messages.at(-1).text], [false, "Removed squashed, merged. Kept closed (already removed)."]);
			check("the page closes once none is left", page.panel.disposed, true);
		}
		ghList = [];
		lsofAnswer = undefined;
	}

	// The worktree picker's remove button asks only when something would be lost,
	// and Clean Up Worktrees agrees on what is merged
	{
		const barn = repo(path.join(code, "barn"), "https://github.com/acme/barn.git");
		const at = (name) => path.join(code, "barn.worktrees", name);
		const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
		const commit = (name) => {
			process.env.GIT_COMMITTER_DATE = old.toISOString();
			git(at(name), "commit", "-q", "--allow-empty", "-m", `${name} work`);
			delete process.env.GIT_COMMITTER_DATE;
			return git(at(name), "rev-parse", "HEAD");
		};
		const unused = (name) => fs.utimesSync(git(at(name), "rev-parse", "--path-format=absolute", "--git-path", "index"), old, old);
		const make = (name) => {
			git(barn, "worktree", "add", "-q", "-b", name, at(name));
			const sha = commit(name);
			unused(name);
			return sha;
		};
		const has = (name) => [fs.existsSync(at(name)), !!git(barn, "branch", "--list", name)];
		const gone = [false, false];
		const pr = (number, headRefName, headRefOid, state) => ({ number, headRefName, headRefOid, state });

		// Its pull request has a commit this copy doesn't
		const behind = make("behind");
		const ahead = commit("behind");
		git(at("behind"), "reset", "-q", "--hard", behind);
		unused("behind");
		const landed = make("landed");
		make("squashed");
		make("draft");
		const closed = make("closed");
		const later = make("later");
		commit("later");
		const wip = make("wip");
		const used = make("used");
		make("plain");
		const opened = make("opened");
		git(barn, "update-ref", "refs/remotes/origin/main", landed);
		git(barn, "worktree", "add", "-q", "-b", "fresh", at("fresh"), landed);
		write(path.join(at("wip"), "notes.txt"), "draft");
		ghList = [pr(1, "behind", ahead, "MERGED"), pr(2, "closed", closed, "CLOSED"), pr(3, "later", later, "MERGED"), pr(4, "wip", wip, "MERGED"), pr(5, "used", used, "MERGED"), pr(6, "opened", opened, "OPEN")];
		lsofAnswer = `p1\ncnode\nfcwd\nn${at("used")}\n`;
		cleanAnswer = () => ({ code: 0, out: `would remove 1\n  ${at("squashed")} (squashed) - 4K - squash merged into origin/main\nkept 0\nwould free 4K\n` });

		const { fake } = await start({ folder: barn });
		await fake.run("openProject.cleanUpWorktrees");
		const rowsOf = [];
		const post = fake.panels[0].webview.postMessage;
		fake.panels[0].webview.postMessage = (msg) => (rowsOf.push(msg), post(msg));
		await until(() => rowsOf.some((m) => m.checked));
		const why = (name) => rowsOf.find((m) => m.checked).rows.find((r) => r.dir === at(name));
		check(
			"the clean-up list counts one behind its merged pull request's last commit as merged",
			[why("behind"), why("landed"), why("squashed"), why("later"), why("fresh")].map((r) => [r.safe, r.why]),
			[
				[true, "pull request merged"],
				[true, "merged into origin/main"],
				[true, "merged into origin/main"],
				[false, "commits after the merge"],
				[false, "used in the last 24 hours"],
			],
		);

		const picking = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[0] && fake.quickPicks[0].items.some((i) => i.dir === at("behind")));
		const qp = fake.quickPicks[0];
		const remove = async (name, ...answers) => {
			fake.messages.length = 0;
			cleanCalls.length = 0;
			fake.answers.push(...answers);
			await qp.triggerButton(qp.items.find((i) => i.dir === at(name)));
			return fake.messages.map((m) => [m.text, m.options.detail]);
		};
		const asks = (name, reason) => [[`Remove worktree "${name}" and its branch "${name}"?`, `${reason} This can't be undone.`]];

		check("one behind its merged pull request's last commit goes without asking, its branch too", [await remove("behind"), has("behind"), cleanCalls.length], [[], gone, 0]);
		check("so does one whose commits are on origin's default branch", [await remove("landed"), has("landed")], [[], gone]);
		check("and one git worktrees-clean finds squash merged", [await remove("squashed"), has("squashed"), cleanCalls.map((c) => c.args)], [[], gone, [["--dry-run", at("squashed")]]]);
		check("one whose pull request was closed says so", [await remove("closed", undefined), has("closed")], [asks("closed", "Its pull request was closed without being merged."), [true, true]]);
		check("one with commits after the merge says so", [await remove("later", undefined), has("later")], [asks("later", "It has commits after the merge."), [true, true]]);
		check("one with an open pull request says so", await remove("opened", undefined), asks("opened", "Its pull request is open."));
		check("one that was never merged says so", await remove("plain", undefined), asks("plain", "It isn't merged."));
		check("a new one with no commits of its own says when it was used", [await remove("fresh", undefined), has("fresh")], [asks("fresh", "It was used in the last 24 hours."), [true, true]]);
		check("and asks once", [(await remove("fresh", "Remove")).length, has("fresh")], [1, gone]);
		check("a merged one a program uses still asks", await remove("used", undefined), [['Remove worktree "used" while node uses it?', "This can't be undone."]]);
		check("a merged one with uncommitted files still asks", [(await remove("wip", undefined)).map((m) => m[0]), has("wip")], [['Remove worktree "wip" and its uncommitted files?'], [true, true]]);
		unused("draft");
		ghList.push(pr(7, "draft", git(at("draft"), "rev-parse", "HEAD"), "MERGED"));
		qp.hide();
		await picking;

		// gh hasn't answered when the button is pressed
		ghWait = 200;
		const again = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[1] && fake.quickPicks[1].items.some((i) => i.dir === at("draft")));
		fake.messages.length = 0;
		await fake.quickPicks[1].triggerButton(fake.quickPicks[1].items.find((i) => i.dir === at("draft")));
		check("pressed before gh answers, it waits for the answer", [fake.messages.length, has("draft")], [0, gone]);
		fake.quickPicks[1].hide();
		await again;
		ghWait = 0;
		ghList = [];
		lsofAnswer = undefined;
	}

	// VS Code's storage for folders that are gone
	{
		const script = path.join(home, ".scripts", "vscode-storage-prune");
		check("no window under test or development deletes any storage", pruneCalls, []);
		// The delay before a window's first run, held until it's run here
		const held = [];
		const setTimeoutReal = global.setTimeout;
		const installed = async () => {
			global.setTimeout = (fn, ms, ...args) => (ms === 60000 ? held.push(fn) : setTimeoutReal(fn, ms, ...args));
			try {
				return await start({ folder: shopWorktree, extensionMode: 1 });
			} finally {
				global.setTimeout = setTimeoutReal;
			}
		};
		const { fake } = await installed();
		check("an installed one waits a minute after it opens", [held.length, pruneCalls], [1, []]);
		held.forEach((fn) => fn());
		await settle();
		check("then deletes it, unless it was done in the last day", pruneCalls.splice(0), [[script, "--apply", "--daily"]]);

		const tree = (name) => path.join(code, "shop.worktrees", name);
		for (const name of ["stale-a", "stale-b", "stale-c"]) git(shop, "worktree", "add", "-q", "-b", name, tree(name));
		const picking = fake.run("openProject.pickWorktree");
		await until(() => fake.quickPicks[0] && fake.quickPicks[0].items.some((i) => i.dir === tree("stale-a")));
		const qp = fake.quickPicks[0];
		const press = (name) => qp.triggerButton(qp.items.find((i) => i.dir === tree(name)));
		fake.answers.push(undefined);
		await press("stale-a");
		await settle();
		check("a worktree kept deletes none", pruneCalls, []);
		fake.messages.length = 0;
		pruneError = new Error("failed");
		const logged = [];
		const error = console.error;
		console.error = (...args) => logged.push(args.join(" "));
		fake.answers.push("Remove");
		await press("stale-a");
		await until(() => logged.length);
		console.error = error;
		pruneError = null;
		check("the trash button does, after removing one", [fs.existsSync(tree("stale-a")), pruneCalls.splice(0)], [false, [[script, "--apply"]]]);
		check("a failure is only logged", [logged, fake.messages.length], [["vscode-storage-prune failed: it broke"], 1]);
		qp.hide();
		await picking;

		cleanAnswer = () => ({ code: 0, out: `removed 1\n  ${tree("stale-b")} (stale-b)\nkept 0\n` });
		await fake.run("openProject.cleanMergedWorktrees");
		await settle();
		check("Clean Up Merged Worktrees does too", pruneCalls.splice(0), [[script, "--apply"]]);
		cleanAnswer = () => ({ code: 0, out: "removed 0\nkept 0\n" });
		await fake.run("openProject.cleanMergedWorktrees");
		await settle();
		check("but not when it removed none", pruneCalls, []);

		cleanAnswer = () => undefined;
		await fake.run("openProject.cleanUpWorktrees");
		fake.answers.push("Remove");
		await fake.panels[0].receive({ type: "remove", dirs: [tree("stale-b"), tree("stale-c")] });
		await until(() => pruneCalls.length);
		check("and the Clean Up Worktrees page, once for all it removed", [fs.existsSync(tree("stale-b")), fs.existsSync(tree("stale-c")), pruneCalls], [false, false, [[script, "--apply"]]]);
	}

	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
