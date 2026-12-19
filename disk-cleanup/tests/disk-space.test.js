// Prune VS Code Storage and the disk space item, run against a stand-in for
// VS Code in a temporary folder that stands in for your home. df, du,
// disk-usage and vscode-storage-prune are answered by the test, so nothing
// looks at the real disk or deletes anything.
const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, until, checker } = require("../../test-support/fake-vscode");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "disk-space.")));
process.env.HOME = home;

const repositories = path.join(home, "Desktop", "Repositories");
const worktrees = (name) => path.join(repositories, name, ".claude", "worktrees");
fs.mkdirSync(worktrees("shop"), { recursive: true });
fs.mkdirSync(worktrees("site"), { recursive: true });
fs.mkdirSync(path.join(repositories, "notes"), { recursive: true });
const storage = path.join(home, "Library", "Application Support", "Code", "User", "workspaceStorage");
const cache = (dir) => path.join(home, dir);
const homebrew = cache("Library/Caches/Homebrew");
const npm = cache(".npm");
const gradle = cache(".gradle/caches");
const playwright = cache("Library/Caches/ms-playwright");
for (const dir of [homebrew, npm, gradle, playwright]) fs.mkdirSync(path.join(dir, "inside"), { recursive: true });
// The cache list scripts/disk-usage reads, reached through a folder of the
// home folder the settings name
const cacheList = path.join(home, ".scripts", "clearable-caches.json");
fs.mkdirSync(path.dirname(cacheList), { recursive: true });
const shipped = (name) => path.join(__dirname, "..", "scripts", name);
fs.symlinkSync(shipped("clearable-caches.json"), cacheList);
const prune = path.join(home, ".scripts", "vscode-storage-prune");
const diskUsage = path.join(home, ".scripts", "disk-usage");
const scriptsSettings = { "diskCleanup.clearableCachesFile": "~/.scripts/clearable-caches.json", "diskCleanup.diskUsageScript": "~/.scripts/disk-usage", "diskCleanup.storagePruneScript": "~/.scripts/vscode-storage-prune" };

// Each run, as [file, ...args]; what df says is free, in KiB; what the
// prune and disk-usage runs answer
const calls = [];
let freeKb = 50 * 1048576;
let pruneAnswer = { out: "" };
let usageAnswer = { out: "" };
// Whether a GradleDaemon runs, and what brew and npm answer
let gradleDaemon = false;
let toolAnswer = { out: "" };
// disk-usage held until the test lets it answer
let usageHeld = null;
const execFile = (file, args, options, done) => {
	if (typeof options === "function") done = options;
	calls.push([file, ...args]);
	const answer = ({ err = null, out = "", stderr = "" }) => setImmediate(() => done(err, out, stderr));
	if (file === "df") return answer({ out: `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s5 970000000 900000000 ${freeKb} 95% /System/Volumes/Data\n` });
	if (file === "du") {
		const size = { [storage]: 1048576, [worktrees("shop")]: 2 * 1048576, [worktrees("site")]: 512 * 1024, [homebrew]: 3 * 1048576, [npm]: 1024, [gradle]: 4 * 1048576, [playwright]: 900 * 1024 };
		return answer({ out: args.filter((a) => a in size).map((a) => `${size[a]}\t${a}\n`).join("") });
	}
	if (file === prune || (file === "bash" && args[0] === shipped("vscode-storage-prune"))) return answer(pruneAnswer);
	if (file === "bash" && args[0] === shipped("disk-usage")) return answer(usageAnswer);
	if (file === "pgrep") return answer(gradleDaemon ? { out: "4242\n" } : { err: Object.assign(new Error("exit 1"), { code: 1 }) });
	if (file === "brew" || file === "npm") return answer(toolAnswer);
	if (file === diskUsage) return usageHeld ? usageHeld.push(() => answer(usageAnswer)) : answer(usageAnswer);
	if (path.isAbsolute(file) && !fs.existsSync(file)) return answer({ err: Object.assign(new Error(`spawn ${file} ENOENT`), { code: "ENOENT" }) });
	throw new Error(`not stubbed: ${file} ${args.join(" ")}`);
};
const runs = (file) => calls.filter((c) => c[0] === file);

// Activates the extension, holding the disk item's timers so the test runs
// them: { first, every }
async function start(extensionMode, settings = scriptsSettings) {
	const fake = fakeVscode({ folders: [], settings });
	const context = Object.assign(fakeContext({ globalStorage: path.join(path.dirname(storage), "globalStorage", "justinkek.disk-cleanup") }), { extensionMode });
	const ext = load(path.join(__dirname, ".."), fake.vscode, { child_process: { ...childProcess, execFile } });
	const held = {};
	const [setTimeoutReal, setIntervalReal] = [global.setTimeout, global.setInterval];
	global.setTimeout = (fn, ms, ...args) => (ms === 30 * 1000 ? ((held.first = fn), { unref() {} }) : ms === 60 * 1000 ? ((held.daily = fn), { unref() {} }) : setTimeoutReal(fn, ms, ...args));
	global.setInterval = (fn, ms, ...args) => (ms === 30 * 60 * 1000 ? ((held.every = fn), { unref() {} }) : setIntervalReal(fn, ms, ...args));
	try {
		await ext.activate(context);
	} finally {
		global.setTimeout = setTimeoutReal;
		global.setInterval = setIntervalReal;
	}
	await settle();
	const item = fake.statusBarItems.find((i) => i.id === "diskCleanup.diskSpace");
	return { fake, context, held, item };
}

(async () => {
	// The command palette entry
	{
		const { commands } = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).contributes;
		check(
			"the palette shows every disk command under Storage Cleanup",
			["diskCleanup.pruneStorage", "diskCleanup.diskSpace", "diskCleanup.clearCaches"].map((id) => commands.find((c) => c.command === id)).map((c) => c && `${c.category}: ${c.title}`),
			["Storage Cleanup: Prune VS Code Storage", "Storage Cleanup: Disk Space", "Storage Cleanup: Clear Caches"],
		);
		check("the command palette lists Prune VS Code Storage", commands.find((c) => c.command === "diskCleanup.pruneStorage")?.title, "Prune VS Code Storage");
	}

	// Prune VS Code Storage
	{
		const { fake } = await start(1);
		pruneAnswer = { out: "== /x\n  12.5 MB  abc  /gone\n\n3 of 40 entries point at a folder that no longer exists (12.5 MB).\nDeleted 3.\n" };
		await fake.run("diskCleanup.pruneStorage");
		await settle();
		check("runs vscode-storage-prune --apply", runs(prune), [[prune, "--apply"]]);
		check("and says how many entries it deleted and the space they took", fake.messages.map((m) => m.text), ["Pruned VS Code's storage: deleted 3 entries of 40, freeing 12.5 MB."]);
		await until(() => runs("du").length);
		check("then works out the sizes again", runs("du").length, 1);
		fake.messages.length = 0;
		pruneAnswer = { out: "\n0 of 40 entries point at a folder that no longer exists (0 KB).\nDeleted 0.\n" };
		await fake.run("diskCleanup.pruneStorage");
		await settle();
		check("one that deletes none says so", fake.messages.map((m) => m.text), ["Pruned VS Code's storage: none of its 40 entries is for a folder that's gone."]);
		fake.messages.length = 0;
		pruneAnswer = { out: "vscode-storage-prune: another run is deleting entries, so this one did nothing\n" };
		await fake.run("diskCleanup.pruneStorage");
		await settle();
		check("one beaten to it by another run says so", fake.messages.map((m) => m.text), ["Another prune of VS Code's storage is running, so this one did nothing."]);
		fake.messages.length = 0;
		pruneAnswer = { err: new Error("exit 1"), stderr: "vscode-storage-prune: no workspaceStorage folder found\n" };
		const error = console.error;
		console.error = () => {};
		await fake.run("diskCleanup.pruneStorage");
		await settle();
		console.error = error;
		check("a failure shows why", fake.messages.map((m) => [m.level, m.text]), [["error", "vscode-storage-prune failed: vscode-storage-prune: no workspaceStorage folder found"]]);
		pruneAnswer = { out: "" };
	}
	{
		calls.length = 0;
		const { fake, item } = await start(3);
		await fake.run("diskCleanup.pruneStorage");
		await settle();
		check("a window under test deletes nothing and says why", [runs(prune), fake.messages.map((m) => m.text)], [[], ["Prune VS Code Storage only runs in the installed extension, so a window under development or test leaves your storage alone."]]);
		check("and shows no disk space item", item, undefined);
		fake.messages.length = 0;
		await fake.run("diskCleanup.diskSpace");
		await settle();
		check("nor looks at the disk when asked", [calls, fake.quickPicks.length], [[], 0]);
	}

	// The disk space item
	{
		calls.length = 0;
		const { fake, held, item } = await start(1);
		check("sits on the right beside GitHub's limits, which are at 99", [item.alignment, item.priority, item.visible, item.command], [2, 98, true, "diskCleanup.diskSpace"]);
		check("looks at nothing as the window opens", calls, []);
		held.first();
		await until(() => item.text !== "$(database) Disk –");
		check("then shows the space free, and what workspaceStorage and the worktrees take", item.text, "$(database) 50.0G free · 3.5G");
		check(
			"its tooltip breaks the sizes down",
			item.tooltip.split("\n").slice(0, 4),
			["Disk space", "Free on the disk: 50.0G", "VS Code workspaceStorage: 1.0G", "Claude worktrees: 2.5G in 2 repositories (~/Desktop/Repositories/*/.claude/worktrees)"],
		);
		check("sizes each worktree folder, workspaceStorage and each cache there in one du", runs("du").map((c) => c.slice(1).sort()), [["-k", "-s", "-x", storage, worktrees("shop"), worktrees("site"), homebrew, npm, gradle, playwright].sort()]);
		check(
			"its tooltip lists the clearable caches there, largest first",
			item.tooltip.split("\n").slice(4, 9),
			["Clearable caches:", "  Gradle caches: 4.0G", "  Homebrew: 3.0G", "  Playwright browsers: 900.0M", "  npm: 1.0M"],
		);
		check("with no background colour while there's room", item.backgroundColor, undefined);
		freeKb = 10 * 1048576;
		held.every();
		await until(() => item.text.includes("10.0G"));
		check("every 30 minutes it looks again, yellow when space runs low", [item.text, item.backgroundColor && item.backgroundColor.id], ["$(database) 10.0G free · 3.5G", "statusBarItem.warningBackground"]);
		freeKb = 2 * 1048576;
		held.every();
		await until(() => item.text.includes("2.0G"));
		check("and red when it's nearly gone", item.backgroundColor && item.backgroundColor.id, "statusBarItem.errorBackground");

		// A click
		calls.length = 0;
		usageHeld = [];
		usageAnswer = {
			out: "Disk usage under ~: 400.0G used, 2.0G free on the disk\n\nLargest folders (at least 1G, 3 levels deep):\n    120.0G  ~/Library\n     80.0G  ~/Library/Caches\n\nClearable (largest first):\n     80.0G  ~/Library/Caches\n      2.5G  Claude worktrees: 4 in 2 repos (~/Desktop/Repositories/*/.claude/worktrees)\n",
		};
		const showing = fake.run("diskCleanup.diskSpace");
		await until(() => fake.quickPicks.length);
		const qp = fake.quickPicks[0];
		await until(() => runs("du").length);
		check("a click works out the sizes again", runs("du").length, 1);
		check("and opens a picker offering Prune VS Code Storage while disk-usage runs", [qp.visible, qp.busy, qp.items.map((i) => i.label), runs(diskUsage)], [true, true, ["$(trash) Prune VS Code Storage"], [[diskUsage]]]);
		usageHeld.forEach((fn) => fn());
		usageHeld = null;
		await until(() => !qp.busy);
		check("then lists disk-usage's summary under its headings", [qp.title, qp.items.map((i) => [i.label, i.description, i.kind])], [
			"Disk usage under ~: 400.0G used, 2.0G free on the disk",
			[
				["$(trash) Prune VS Code Storage", "Delete workspaceStorage entries of folders that are gone", undefined],
				["Largest folders (at least 1G, 3 levels deep)", undefined, -1],
				["~/Library", "120.0G", undefined],
				["~/Library/Caches", "80.0G", undefined],
				["Clearable (largest first)", undefined, -1],
				["~/Library/Caches", "80.0G", undefined],
				["Claude worktrees: 4 in 2 repos (~/Desktop/Repositories/*/.claude/worktrees)", "2.5G", undefined],
			],
		]);
		pruneAnswer = { out: "\n1 of 9 entries point at a folder that no longer exists (4.0 MB).\nDeleted 1.\n" };
		await qp.accept(qp.items[0]);
		await showing;
		await settle();
		check("picking Prune VS Code Storage runs it and says what it freed", [runs(prune), fake.messages.map((m) => m.text)], [[[prune, "--apply"]], ["Pruned VS Code's storage: deleted 1 entry of 9, freeing 4.0 MB."]]);
	}

	// Clear Caches
	{
		const { commands } = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).contributes;
		check("the command palette lists Clear Caches", commands.find((c) => c.command === "diskCleanup.clearCaches")?.title, "Clear Caches");
		const { fake } = await start(1);
		calls.length = 0;
		gradleDaemon = true;
		fake.answers.push(undefined);
		await fake.run("diskCleanup.clearCaches");
		const [offer] = fake.messages.filter((m) => m.level === "quickPick");
		check(
			"lists each cache there with its size, largest first, leaving Gradle's out while a GradleDaemon runs",
			[offer.items.map((i) => [i.label, i.description, i.detail]), offer.options.canPickMany, offer.options.placeHolder],
			[
				[
					["Homebrew", "3.0G", "brew cleanup -s (~/Library/Caches/Homebrew)"],
					["Playwright browsers", "900.0M", "Deletes ~/Library/Caches/ms-playwright"],
					["npm", "1.0M", "npm cache clean --force (~/.npm)"],
				],
				true,
				"Pick the caches to clear. Left out while a GradleDaemon runs: Gradle caches.",
			],
		);
		check("asks nothing more when none is picked", [fake.messages.length, runs("brew"), fs.existsSync(playwright)], [1, [], true]);

		fake.messages.length = 0;
		fake.answers.push((items) => items.filter((i) => i.label !== "npm"), undefined);
		await fake.run("diskCleanup.clearCaches");
		const asked = fake.messages.find((m) => m.level === "warning");
		check("asks first, in a modal", [asked.text, asked.options && asked.options.modal], ["Clear 2 caches (3.9G)?", true]);
		check("and clears nothing when that's turned down", [runs("brew"), fs.existsSync(playwright)], [[], true]);

		fake.messages.length = 0;
		fake.answers.push((items) => items.filter((i) => i.label !== "npm"), "Clear");
		await fake.run("diskCleanup.clearCaches");
		await settle();
		check("clears Homebrew's with its own command", runs("brew"), [["brew", "cleanup", "-s"]]);
		check("deletes a cache with no command", [fs.existsSync(playwright), fs.existsSync(npm), fs.existsSync(gradle)], [false, true, true]);
		check("and says what it cleared", fake.messages.filter((m) => m.level === "info").map((m) => m.text), ["Cleared Homebrew, Playwright browsers, about 3.9G."]);

		fake.messages.length = 0;
		gradleDaemon = false;
		toolAnswer = { err: new Error("exit 1"), stderr: "npm ERR! something\n" };
		fake.answers.push((items) => items, "Clear");
		const measured = runs("df").length;
		await fake.run("diskCleanup.clearCaches");
		await settle();
		check("offers Gradle's once no daemon runs", fake.messages.find((m) => m.level === "quickPick").items.map((i) => i.label), ["Gradle caches", "Homebrew", "npm"]);
		check("and says which it couldn't clear", [fs.existsSync(gradle), fake.messages.filter((m) => m.level === "error").map((m) => m.text)], [false, ["Cleared 1 of 3 caches. Couldn't clear Homebrew (npm ERR! something), npm (npm ERR! something)."]]);
		toolAnswer = { out: "" };
		// The sizes worked out again after clearing, before the next window
		await until(() => runs("df").length > measured);
		check("then works out the sizes again", runs("df").length > measured, true);
		// Every refresh still under way ends before the next window starts
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	{
		const { fake } = await start(1);
		fs.renameSync(cacheList, `${cacheList}.away`);
		await fake.run("diskCleanup.clearCaches");
		fs.renameSync(`${cacheList}.away`, cacheList);
		check(
			"offers the caches of the list the extension comes with when the list disk-usage reads is missing",
			fake.messages.filter((m) => m.level === "quickPick").map((m) => m.items.map((i) => i.label)),
			[["Homebrew", "npm"]],
		);
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	{
		const own = path.join(home, "my-caches.json");
		fs.writeFileSync(own, JSON.stringify([{ name: "Only npm", paths: [".npm"], command: ["npm", "cache", "clean", "--force"] }]));
		const { fake } = await start(1, { ...scriptsSettings, "diskCleanup.clearableCachesFile": "~/my-caches.json" });
		await fake.run("diskCleanup.clearCaches");
		check("diskCleanup.clearableCachesFile names the list Clear Caches offers", fake.messages.filter((m) => m.level === "quickPick").map((m) => m.items.map((i) => i.label)), [["Only npm"]]);
		await new Promise((resolve) => setTimeout(resolve, 300));
	}

	// The settings that say where things are
	{
		const elsewhere = path.join(home, "Code");
		const trees = path.join(elsewhere, "shop", ".agents", "trees");
		fs.mkdirSync(trees, { recursive: true });
		calls.length = 0;
		const { held, item } = await start(1, { ...scriptsSettings, "diskCleanup.repositoriesFolder": "~/Code", "diskCleanup.agentWorktreesFolder": ".agents/trees" });
		held.first();
		await until(() => item.text !== "$(database) Disk –");
		check("diskCleanup.repositoriesFolder and agentWorktreesFolder say which worktree folders are sized", runs("du")[0].includes(trees) && !runs("du")[0].includes(worktrees("shop")), true);
		check("and the tooltip names them", item.tooltip.split("\n")[3], "Claude worktrees: 0K in 1 repository (~/Code/*/.agents/trees)");
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	{
		calls.length = 0;
		const { fake } = await start(1, { ...scriptsSettings, "diskCleanup.diskUsageScript": "~/nowhere/disk-usage" });
		const showing = fake.run("diskCleanup.diskSpace");
		await until(() => fake.quickPicks.length && !fake.quickPicks[0].busy);
		const qp = fake.quickPicks[0];
		check(
			"a disk-usage script that isn't there leaves the picker with Prune VS Code Storage and says how to set one",
			[qp.items.map((i) => i.label), qp.placeholder],
			[["$(trash) Prune VS Code Storage"], `There is no disk-usage script at ${path.join(home, "nowhere", "disk-usage")}. Set diskCleanup.diskUsageScript to one, to list what fills the disk here`],
		);
		qp.hide();
		await showing;
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	{
		calls.length = 0;
		const { fake } = await start(1, { ...scriptsSettings, "diskCleanup.diskUsageScript": "" });
		const showing = fake.run("diskCleanup.diskSpace");
		await until(() => fake.quickPicks.length && !fake.quickPicks[0].busy);
		const qp = fake.quickPicks[0];
		check("an empty one runs nothing and says how to set one", [runs(diskUsage), qp.placeholder], [[], "Set diskCleanup.diskUsageScript to a script that prints what fills the disk, to list it here"]);
		qp.hide();
		await showing;
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	{
		const { fake } = await start(1, { ...scriptsSettings, "diskCleanup.storagePruneScript": "~/nowhere/vscode-storage-prune" });
		await fake.run("diskCleanup.pruneStorage");
		await settle();
		check(
			"a prune script that isn't there says where it looked and which setting to change",
			fake.messages.map((m) => [m.level, m.text]),
			[["warning", "Prune VS Code Storage needs a script at ~/nowhere/vscode-storage-prune, and there is none. Set diskCleanup.storagePruneScript to where yours is."]],
		);
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	{
		calls.length = 0;
		const { fake } = await start(1, { ...scriptsSettings, "diskCleanup.storagePruneScript": "" });
		await fake.run("diskCleanup.pruneStorage");
		await settle();
		check(
			"an empty one runs nothing and says Prune VS Code Storage is off",
			[runs(prune), fake.messages.map((m) => m.text)],
			[[], ["Prune VS Code Storage is off. Set diskCleanup.storagePruneScript to a script that deletes the storage of folders that are gone, to turn it on."]],
		);
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	{
		calls.length = 0;
		const { fake } = await start(3);
		await fake.run("diskCleanup.clearCaches");
		check("a window under test clears nothing", [calls, fake.messages.map((m) => m.text)], [[], ["Clear Caches only runs in a window that isn't under test."]]);
	}

	{
		const manifest = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", name, "package.json"), "utf8")).contributes;
		const moved = ["pruneStorage", "diskSpace", "clearCaches"];
		const settings = ["repositoriesFolder", "agentWorktreesFolder", "clearableCachesFile", "diskUsageScript", "storagePruneScript"];
		check(
			"Open Project contributes none of the disk commands or their settings now",
			[manifest("open-project").commands.filter((c) => moved.includes(c.command.split(".")[1])), Object.keys(manifest("open-project").configuration.properties).filter((key) => settings.includes(key.split(".")[1]))],
			[[], []],
		);
		check("Disk Space and Cleanup contributes each setting under its own name", Object.keys(manifest("disk-cleanup").configuration.properties), settings.map((key) => `diskCleanup.${key}`));
		check("and keeps its quiet prune out of the command palette", manifest("disk-cleanup").menus.commandPalette, [{ command: "diskCleanup.pruneStorageQuietly", when: "false" }]);
		const { fake } = await start(3);
		check("it registers its commands on its own", fake.registered(), ["diskCleanup.pruneStorage", "diskCleanup.diskSpace", "diskCleanup.clearCaches", "diskCleanup.pruneStorageQuietly"]);
	}

	{
		calls.length = 0;
		const { fake } = await start(1, {});
		pruneAnswer = { out: "\n1 of 9 entries point at a folder that no longer exists (4.0 MB).\nDeleted 1.\n" };
		await fake.run("diskCleanup.pruneStorage");
		await settle();
		check("unset, Prune VS Code Storage runs the script that comes with the extension, through bash", [runs("bash"), fake.messages.map((m) => m.text)], [[["bash", shipped("vscode-storage-prune"), "--apply"]], ["Pruned VS Code's storage: deleted 1 entry of 9, freeing 4.0 MB."]]);
		pruneAnswer = { out: "" };
		calls.length = 0;
		usageAnswer = { out: "Disk usage under ~: 1.0G used, 9.0G free on the disk\n\nLargest folders:\n      1.0G  ~/Library\n" };
		const showing = fake.run("diskCleanup.diskSpace");
		await until(() => fake.quickPicks.length && !fake.quickPicks[0].busy);
		const qp = fake.quickPicks[0];
		check("and Disk Space lists what its own disk-usage finds", [runs("bash"), qp.title], [[["bash", shipped("disk-usage")]], "Disk usage under ~: 1.0G used, 9.0G free on the disk"]);
		usageAnswer = { out: "" };
		qp.hide();
		await showing;
		await new Promise((resolve) => setTimeout(resolve, 300));
	}

	{
		const { fake } = await start(1, { "openProject.storagePruneScript": "~/old/vscode-storage-prune" });
		await fake.run("diskCleanup.pruneStorage");
		await settle();
		check("openProject.storagePruneScript is still read while diskCleanup's is unset", fake.messages.map((m) => m.text), ["Prune VS Code Storage needs a script at ~/old/vscode-storage-prune, and there is none. Set diskCleanup.storagePruneScript to where yours is."]);
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	{
		calls.length = 0;
		const { fake } = await start(1, { "openProject.storagePruneScript": "~/old/vscode-storage-prune", "diskCleanup.storagePruneScript": "~/.scripts/vscode-storage-prune" });
		await fake.run("diskCleanup.pruneStorage");
		await settle();
		check("and diskCleanup's own wins once it is set", runs(prune), [[prune, "--apply"]]);
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	{
		calls.length = 0;
		const { fake } = await start(1, { "openProject.diskUsageScript": "" });
		const showing = fake.run("diskCleanup.diskSpace");
		await until(() => fake.quickPicks.length && !fake.quickPicks[0].busy);
		const qp = fake.quickPicks[0];
		check("an empty openProject.diskUsageScript still lists nothing", [runs("bash"), runs(diskUsage), qp.placeholder], [[], [], "Set diskCleanup.diskUsageScript to a script that prints what fills the disk, to list it here"]);
		qp.hide();
		await showing;
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	{
		const elsewhere = path.join(home, "Older");
		const trees = path.join(elsewhere, "shop", ".agents", "trees");
		fs.mkdirSync(trees, { recursive: true });
		calls.length = 0;
		const { held, item } = await start(1, { ...scriptsSettings, "openProject.repositoriesFolder": "~/Older", "openProject.agentWorktreesFolder": ".agents/trees" });
		held.first();
		await until(() => item.text !== "$(database) Disk –");
		check("and so are openProject.repositoriesFolder and agentWorktreesFolder", item.tooltip.split("\n")[3], "Claude worktrees: 0K in 1 repository (~/Older/*/.agents/trees)");
		await new Promise((resolve) => setTimeout(resolve, 300));
	}

	{
		calls.length = 0;
		const { held } = await start(1);
		check("an installed one waits a minute after it opens", [typeof held.daily, runs(prune)], ["function", []]);
		held.daily();
		await settle();
		check("then prunes VS Code's storage, unless it was done in the last day", runs(prune), [[prune, "--apply", "--daily"]]);
		calls.length = 0;
		const underTest = await start(3);
		check("a window under test never does", [underTest.held.daily, calls], [undefined, []]);
	}

	{
		calls.length = 0;
		const { fake } = await start(1);
		pruneAnswer = { out: "\n1 of 9 entries point at a folder that no longer exists (4.0 MB).\nDeleted 1.\n" };
		await fake.run("diskCleanup.pruneStorageQuietly");
		await settle();
		check("runs vscode-storage-prune --apply and says nothing", [runs(prune), fake.messages], [[[prune, "--apply"]], []]);
		pruneAnswer = { out: "" };
		calls.length = 0;
		const underTest = await start(3);
		await underTest.fake.run("diskCleanup.pruneStorageQuietly");
		await settle();
		check("and in a window under test runs nothing", [calls, underTest.fake.messages], [[], []]);
	}

	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
