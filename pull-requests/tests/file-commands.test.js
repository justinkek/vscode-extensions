const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "file-commands.")));
Object.assign(process.env, { HOME: home, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com", GIT_CONFIG_NOSYSTEM: "1" });
const git = (dir, ...args) => childProcess.execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const write = (file, text = "") => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
	return file;
};
const shop = path.join(home, "code", "shop");
fs.mkdirSync(shop, { recursive: true });
git(shop, "init", "-q", "-b", "main");
git(shop, "commit", "-q", "--allow-empty", "-m", "first");
git(shop, "branch", "feature/login");
git(shop, "branch", "fix");
const shopWorktree = path.join(home, "code", "shop.worktrees", "fix");
git(shop, "worktree", "add", "-q", shopWorktree, "fix");
const plain = path.join(home, "notes");
fs.mkdirSync(plain);
const pr = "https://github.com/acme/shop/pull/7";

const osascriptCalls = [];
const realExecFile = childProcess.execFile;
childProcess.execFile = (file, args, options, done) => {
	if (file !== "osascript") return realExecFile(file, args, options, done);
	osascriptCalls.push(args);
	setImmediate(() => (typeof options === "function" ? options : done)(null, "", ""));
};

const extensions = path.join(__dirname, "..", "..");
const manifest = (name) => JSON.parse(fs.readFileSync(path.join(extensions, name, "package.json"), "utf8"));
const MOVED = ["copyPullRequestLink", "revealFileInOS", "revealFileInExplorer", "copyFile", "copyFilePath", "copyFileRelativePath", "copyFileName"].map((name) => `pullRequests.${name}`);

function start(folder) {
	const fake = fakeVscode({ folders: [folder] });
	for (const file of Object.keys(require.cache)) if (file.startsWith(path.join(__dirname, "..") + path.sep)) delete require.cache[file];
	const Module = require("module");
	const loader = Module._load;
	Module._load = (request, ...rest) => (request === "vscode" ? fake.vscode : loader(request, ...rest));
	try {
		fake.disposables = require("../file-commands").fileCommands();
	} finally {
		Module._load = loader;
	}
	return { fake };
}

(async () => {
	{
		const { fake } = start(plain);
		check("Pull Requests registers the copy and reveal commands of a file row", fake.registered(), MOVED);
		const own = new Set(manifest("pull-requests").contributes.commands.map((c) => c.command));
		check("and contributes each of them", MOVED.filter((id) => !own.has(id)), []);
		check("Open Project contributes none of them any more", manifest("open-project").contributes.commands.filter((c) => /PullRequestFile|PullRequestLink|copyFileName/.test(c.command)), []);
		const menus = manifest("pull-requests").contributes.menus;
		const on = (menu) => (menus[menu] || []).filter((m) => MOVED.includes(m.command)).map((m) => [m.command.split(".")[1], m.group, m.when || ""]);
		check(
			"their right-click entries on a file or folder row of the Files list keep their places",
			on("view/item/context"),
			[
				["revealFileInOS", "1_reveal@0", "view == pullRequests.files && viewItem =~ /^pullRequestFile:(?!DELETED)/"],
				["revealFileInExplorer", "1_reveal@1", "view == pullRequests.files && viewItem =~ /^pullRequestFile:(?!DELETED)/"],
				["copyFile", "2_copy@0", "view == pullRequests.files && viewItem =~ /^pullRequestFile:(?!DELETED)/ && isMac"],
				["copyFilePath", "2_copy@1", "view == pullRequests.files && viewItem =~ /^pullRequestFile:/"],
				["copyFileRelativePath", "2_copy@2", "view == pullRequests.files && viewItem =~ /^pullRequestFile:/"],
				["revealFileInOS", "1_reveal@0", "view == pullRequests.files && viewItem =~ /^pullRequestFolder:(HERE|DISK)$/"],
				["revealFileInExplorer", "1_reveal@1", "view == pullRequests.files && viewItem =~ /^pullRequestFolder:(HERE|DISK)$/"],
				["copyFilePath", "2_copy@1", "view == pullRequests.files && viewItem =~ /^pullRequestFolder:/"],
				["copyFileRelativePath", "2_copy@2", "view == pullRequests.files && viewItem =~ /^pullRequestFolder:/"],
				["copyFileName", "2_copy@3", "view == pullRequests.files && viewItem =~ /^pullRequestFile:/"],
			],
		);
		check("Copy File Name stays on an editor tab's and the Explorer's menus", [on("editor/title/context"), on("explorer/context")], [[["copyFileName", "1_cutcopypaste@21", ""]], [["copyFileName", "6_copypath@21", ""]]]);
		check(
			"and the ones only a file row can give stay out of the Command Palette",
			menus.commandPalette.filter((m) => MOVED.includes(m.command) && m.when === "false").map((m) => m.command.split(".")[1]),
			["copyPullRequestLink", "revealFileInOS", "revealFileInExplorer", "copyFile", "copyFilePath", "copyFileRelativePath"],
		);
		check("each has the title it had", MOVED.map((id) => manifest("pull-requests").contributes.commands.find((c) => c.command === id).title), ["Copy Link", "Reveal in Finder", "Reveal in Explorer View", "Copy File", "Copy Path", "Copy Relative Path", "Copy File Name"]);
	}
	{
		const { fake } = await start(plain);
		await fake.run("pullRequests.copyPullRequestLink", { pullRequestModel: { html_url: pr } });
		check("Copy Pull Request Link copies it and says so", [fake.clipboardText, fake.status], [pr, ["Copied " + pr]]);
	}
	{
		write(path.join(shopWorktree, "docs", "a.md"), "# A\n");
		const row = (fileName, ref = "fix") => ({ changeModel: { fileName }, pullRequest: { number: 7, head: { ref } } });
		const { fake } = await start(shopWorktree);
		const revealed = () => fake.executed.filter((c) => c[0] === "revealFileInOS" || c[0] === "revealInExplorer").map((c) => [c[0], c[1].fsPath]);
		await fake.run("pullRequests.revealFileInOS", row("docs/a.md"));
		await fake.run("pullRequests.revealFileInExplorer", row("docs/a.md"));
		check(
			"a file row's file in this worktree is shown in Finder, or in the Explorer view",
			revealed(),
			[
				["revealFileInOS", fs.realpathSync(path.join(shopWorktree, "docs", "a.md"))],
				["revealInExplorer", fs.realpathSync(path.join(shopWorktree, "docs", "a.md"))],
			],
		);
		await fake.run("pullRequests.revealFileInOS", { kind: "folder", name: "docs", path: "docs" });
		await fake.run("pullRequests.copyFileRelativePath", { kind: "folder", name: "docs", path: "lib/docs" });
		check("a folder row's folder is shown in Finder, and its whole path copied", [revealed().at(-1), fake.clipboardText], [["revealFileInOS", fs.realpathSync(path.join(shopWorktree, "docs"))], "lib/docs"]);
		const shown = revealed().length;
		await fake.run("pullRequests.revealFileInOS", row("docs/gone.md"));
		await fake.run("pullRequests.revealFileInOS", row("docs/a.md", "feature/login"));
		await fake.run("pullRequests.revealFileInOS", {});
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
	{
		write(path.join(shopWorktree, "docs", "a.md"), "# A\n");
		const row = (fileName) => ({ changeModel: { fileName }, pullRequest: { number: 7, head: { ref: "fix" } } });
		const { fake } = await start(shopWorktree);
		osascriptCalls.length = 0;
		await fake.run("pullRequests.copyFile", row("docs/a.md"));
		await fake.run("pullRequests.copyFile", row("docs/gone.md"));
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
		await fake.run("pullRequests.copyFile", fake.vscode.Uri.file(path.join(root, "docs", "a.md")));
		check("a file given by its address, as Markdown Diff's page gives it, is copied the same way", osascriptCalls.map((args) => args.at(-1)), [path.join(root, "docs", "a.md")]);
		osascriptCalls.length = 0;
		fake.messages.length = 0;
		const platform = Object.getOwnPropertyDescriptor(process, "platform");
		Object.defineProperty(process, "platform", { value: "linux" });
		try {
			await fake.run("pullRequests.copyFile", row("docs/a.md"));
		} finally {
			Object.defineProperty(process, "platform", platform);
		}
		check(
			"off macOS it runs no osascript and says Copy Path is there instead",
			[osascriptCalls, fake.messages.map((m) => [m.level, m.text])],
			[[], [["error", "Copy File copies a file as Finder does, which only works on macOS. Copy Path copies where it is."]]],
		);
		const menu = manifest("pull-requests").contributes.menus["view/item/context"].find((m) => m.command === "pullRequests.copyFile");
		check("and its menu item shows only on macOS", /&& isMac$/.test(menu.when), true);
		fs.rmSync(path.join(shopWorktree, "docs"), { recursive: true, force: true });
	}
	{
		write(path.join(shopWorktree, "docs", "a.md"), "# A\n");
		const row = (fileName, ref = "fix") => ({ changeModel: { fileName }, pullRequest: { number: 7, head: { ref } } });
		const { fake } = await start(shopWorktree);
		const copied = [];
		for (const [command, name] of [
			["pullRequests.copyFilePath", "docs/a.md"],
			["pullRequests.copyFileRelativePath", "docs/a.md"],
			["pullRequests.copyFilePath", "docs/gone.md"],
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
		await fake.run("pullRequests.copyFilePath", row("docs/a.md", "feature/login"));
		check(
			"a pull request checked out elsewhere says so and copies nothing",
			[fake.clipboardText, fake.messages.map((m) => m.text)],
			[path.join(root, "docs", "gone.md"), ["docs/a.md is on pull request #7's branch feature/login, which isn't checked out in this window."]],
		);
		fs.rmSync(path.join(shopWorktree, "docs"), { recursive: true, force: true });
	}
	{
		const { fake } = await start(plain);
		const copied = [];
		for (const target of [
			{ changeModel: { fileName: "docs/gone.md" } },
			{ scheme: "file", path: "/repo/src/shape_sizes.groovy" },
			{ scheme: "review", path: "/src/checkout.ts" },
			{ scheme: "untitled", path: "Untitled-1" },
		]) {
			await fake.run("pullRequests.copyFileName", target);
			copied.push(fake.clipboardText);
		}
		fake.vscode.window.activeTextEditor = { document: { uri: { scheme: "file", path: "/repo/README.md" } } };
		await fake.run("pullRequests.copyFileName");
		copied.push(fake.clipboardText);
		check(
			"Copy File Name copies only the name, whatever the file came from",
			[copied, fake.status.at(-1)],
			[["gone.md", "shape_sizes.groovy", "checkout.ts", "Untitled-1", "README.md"], "Copied README.md"],
		);
		fake.vscode.window.activeTextEditor = undefined;
		await fake.run("pullRequests.copyFileName");
		check("with no file it says so", fake.messages.map((m) => m.text), ["No file was selected."]);
	}

	await settle();
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
