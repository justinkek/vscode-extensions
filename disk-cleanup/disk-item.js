// The status bar's disk space, beside GitHub's limits: the space free on the
// disk, and how much VS Code's workspaceStorage and the Claude worktree
// folders under ~/Desktop/Repositories take. Worked out with df and du in the
// background, a while after the window opens, then every 30 minutes and on
// each click. A click also lists what scripts/disk-usage finds and offers
// Prune VS Code Storage.
const path = require("path");
const { at } = require("../shared/ago");
const { ask, CANT_UNDO } = require("../shared/confirm");

const FIRST_MS = 30 * 1000;
const EVERY_MS = 30 * 60 * 1000;
// Yellow below this much free, red below the second
const LOW_KB = 20 * 1024 * 1024;
const VERY_LOW_KB = 5 * 1024 * 1024;

const PRUNE_LABEL = "$(trash) Prune VS Code Storage";

const SHIPPED_CACHES = require("./settings").SHIPPED_CACHES;

function human(kb) {
	if (kb >= 1048576) return `${(kb / 1048576).toFixed(1)}G`;
	if (kb >= 1024) return `${(kb / 1024).toFixed(1)}M`;
	return `${Math.round(kb)}K`;
}

// Each Claude worktree folder under the repositories folder
async function worktreeFolders(fs, { repositories: root, agentWorktrees }) {
	if (!root || !agentWorktrees) return [];
	let names;
	try {
		names = await fs.promises.readdir(root);
	} catch {
		return [];
	}
	const found = [];
	for (const name of names) {
		const dir = path.join(root, name, agentWorktrees);
		try {
			if ((await fs.promises.stat(dir)).isDirectory()) found.push(dir);
		} catch {}
	}
	return found;
}

// The caches Clear Caches may clear that are there, as { name, dirs,
// command, skipWhileRunning } with only the dirs there, spelled out
async function readCaches(fs, file) {
	try {
		const caches = JSON.parse(await fs.promises.readFile(file, "utf8"));
		return Array.isArray(caches) ? caches : undefined;
	} catch (err) {
		return err.code === "ENOENT" ? undefined : [];
	}
}

async function presentCaches(fs, home, { cachesFile }) {
	const caches = (cachesFile && (await readCaches(fs, cachesFile))) || SHIPPED_CACHES;
	const found = [];
	for (const cache of caches.filter((c) => c && Array.isArray(c.paths) && (c.command || c.delete))) {
		const dirs = [];
		for (const dir of cache.paths.map((p) => path.join(home, p))) {
			try {
				if ((await fs.promises.stat(dir)).isDirectory()) dirs.push(dir);
			} catch {}
		}
		if (dirs.length) found.push({ name: cache.name, dirs, command: cache.command, skipWhileRunning: cache.skipWhileRunning });
	}
	return found;
}

// What du says each folder takes, by folder
function duSizes(out) {
	const sizes = new Map();
	for (const line of (out || "").split("\n")) {
		const tab = line.indexOf("\t");
		if (tab > 0) sizes.set(line.slice(tab + 1), Number(line.slice(0, tab)));
	}
	return sizes;
}
const cacheSize = (sizes, cache) => cache.dirs.reduce((sum, dir) => sum + (sizes.get(dir) || 0), 0);

// The sizes: { free, storage, worktrees, repositories, caches, at } in KiB,
// caches as [{ name, dir, size }]. du still prints what it could size when it
// can't read some of it
async function measure({ run, fs, home, where }) {
	const places = where();
	const storage = places.storage;
	const trees = await worktreeFolders(fs, places);
	const caches = await presentCaches(fs, home, places);
	const [df, du] = await Promise.all([run("df", ["-k", home]), run("du", ["-s", "-k", "-x", storage, ...trees, ...caches.flatMap((c) => c.dirs)])]);
	const free = Number(((df.out || "").split("\n")[1] || "").trim().split(/\s+/)[3]);
	const sizes = duSizes(du.out);
	return {
		free: Number.isFinite(free) ? free : undefined,
		storage: sizes.get(storage),
		worktrees: trees.reduce((sum, dir) => sum + (sizes.get(dir) || 0), 0),
		repositories: trees.length,
		caches: caches.map((cache) => ({ ...cache, size: cacheSize(sizes, cache) })),
		at: Date.now(),
	};
}

function diskText(sizes, worktreesShown) {
	if (!sizes) return { text: "$(database) Disk –", tooltip: "Disk space: not worked out yet. Click to work it out now.", state: "ok" };
	const { free, storage = 0, worktrees, repositories, caches = [] } = sizes;
	const known = free !== undefined;
	return {
		text: `$(database) ${known ? `${human(free)} free` : "–"} · ${human(storage + worktrees)}`,
		tooltip: [
			"Disk space",
			`Free on the disk: ${known ? human(free) : "not known"}`,
			`VS Code workspaceStorage: ${human(storage)}`,
			`Claude worktrees: ${human(worktrees)} in ${repositories} ${repositories === 1 ? "repository" : "repositories"} (${worktreesShown})`,
			...(caches.length ? ["Clearable caches:", ...[...caches].sort((a, b) => b.size - a.size).map((c) => `  ${c.name}: ${human(c.size)}`)] : []),
			`Worked out at ${at(sizes.at)}. Click for what fills the disk.`,
		].join("\n"),
		state: !known ? "ok" : free < VERY_LOW_KB ? "very low" : free < LOW_KB ? "low" : "ok",
	};
}

// disk-usage's summary as quick pick rows: its headings as separators, each
// size and folder as a row, and its first line as the title
function summaryRows(vscode, out) {
	const lines = (out || "").split("\n").filter((line) => line.trim());
	const rows = [];
	for (const line of lines.slice(1)) {
		const row = line.match(/^\s+(\S+)\s\s(.+)$/);
		if (row) rows.push({ label: row[2], description: row[1] });
		else rows.push({ label: line.trim().replace(/:$/, ""), kind: vscode.QuickPickItemKind.Separator });
	}
	return { title: lines[0], rows };
}

// The item; `run(file, args)` resolves { err, out, stderr }, `live` says
// whether it may look at the disk at all, which no window under test does
function diskItem(vscode, { run, fs, home, live, prune, where }) {
	const shownTrees = () => {
		const { repositories, agentWorktrees } = where();
		const tilde = (p) => (p === home ? "~" : p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p);
		return repositories && agentWorktrees ? `${tilde(repositories)}/*/${agentWorktrees}` : "none set";
	};
	const item = live ? vscode.window.createStatusBarItem("diskCleanup.diskSpace", vscode.StatusBarAlignment.Right, 98) : undefined;
	let sizes;
	let measuring;
	const draw = () => {
		if (!item) return;
		const { text, tooltip, state } = diskText(sizes, shownTrees());
		item.text = text;
		item.tooltip = tooltip;
		item.backgroundColor = state === "very low" ? new vscode.ThemeColor("statusBarItem.errorBackground") : state === "low" ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
	};
	const refresh = () =>
		(measuring =
			measuring ||
			measure({ run, fs, home, where })
				.then((answer) => ((sizes = answer), draw()))
				.catch(() => {})
				.finally(() => (measuring = undefined)));
	const timers = [];
	if (live) {
		item.name = "Disk Space";
		item.command = "diskCleanup.diskSpace";
		draw();
		item.show();
		timers.push(setTimeout(refresh, FIRST_MS), setInterval(refresh, EVERY_MS));
		timers.forEach((timer) => timer.unref && timer.unref());
	}
	let summary;
	const show = async () => {
		if (!live) return vscode.window.showInformationMessage("Disk Space only looks at the disk in a window that isn't under test.");
		refresh();
		const qp = vscode.window.createQuickPick();
		const prunes = { label: PRUNE_LABEL, description: "Delete workspaceStorage entries of folders that are gone" };
		qp.title = "Disk space";
		qp.placeholder = "Working out what fills the disk…";
		qp.items = [prunes];
		qp.busy = true;
		qp.show();
		let open = true;
		const script = where().diskUsage;
		summary = summary || (script ? run(script, []) : Promise.resolve({ unset: true })).finally(() => (summary = undefined));
		summary.then(({ err, out, stderr, unset }) => {
			if (!open) return;
			qp.busy = false;
			if (unset) {
				qp.placeholder = "Set diskCleanup.diskUsageScript to a script that prints what fills the disk, to list it here";
				return;
			}
			if (err && err.code === "ENOENT" && !out) {
				qp.placeholder = `There is no disk-usage script at ${script}. Set diskCleanup.diskUsageScript to one, to list what fills the disk here`;
				return;
			}
			if (err && !out) {
				qp.placeholder = `disk-usage failed: ${(stderr || err.message || "").trim()}`;
				return;
			}
			const { title, rows } = summaryRows(vscode, out);
			qp.title = title || qp.title;
			qp.placeholder = "Pick Prune VS Code Storage to clear storage of folders that are gone";
			qp.items = [prunes, ...rows];
		});
		const picked = await new Promise((resolve) => {
			qp.onDidAccept(() => resolve(qp.selectedItems[0]));
			qp.onDidHide(() => resolve(undefined));
		});
		open = false;
		qp.dispose();
		if (picked === prunes) await prune();
	};
	return { item, show, refresh, clearCaches: () => clearCaches(vscode, { run, fs, home, live, refresh, where }), sizes: () => sizes, dispose: () => (timers.forEach(clearTimeout), item && item.dispose()) };
}

// Clear Caches: each cache that's there with its size, to pick any of, then
// a modal question, then each one picked cleared by its own tool's command or
// deleted. One with a skipWhileRunning is left out while pgrep -f finds it
async function clearCaches(vscode, { run, fs, home, live, refresh, where }) {
	if (!live) return vscode.window.showInformationMessage("Clear Caches only runs in a window that isn't under test.");
	const caches = await presentCaches(fs, home, where());
	const patterns = [...new Set(caches.map((cache) => cache.skipWhileRunning).filter(Boolean))];
	const running = new Set();
	for (const pattern of patterns) {
		const found = await run("pgrep", ["-f", pattern]);
		if (!found.err && found.out.trim() !== "") running.add(pattern);
	}
	const offered = caches.filter((cache) => !running.has(cache.skipWhileRunning));
	const held = [...running].map((pattern) => ` Left out while a ${pattern} runs: ${caches.filter((cache) => cache.skipWhileRunning === pattern).map((cache) => cache.name).join(", ")}.`).join("");
	if (!offered.length) return vscode.window.showInformationMessage(`No cache to clear.${held}`);
	const du = await run("du", ["-s", "-k", "-x", ...offered.flatMap((c) => c.dirs)]);
	const sizes = duSizes(du.out);
	const tilde = (cache) => cache.dirs.map((dir) => `~/${path.relative(home, dir)}`).join(", ");
	const items = offered
		.map((cache) => ({ cache, size: cacheSize(sizes, cache) }))
		.sort((a, b) => b.size - a.size)
		.map(({ cache, size }) => ({ label: cache.name, description: human(size), detail: cache.command ? `${cache.command.join(" ")} (${tilde(cache)})` : `Deletes ${tilde(cache)}`, cache, size }));
	const picked = await vscode.window.showQuickPick(items, { canPickMany: true, title: "Clear Caches", placeHolder: `Pick the caches to clear.${held}` });
	if (!picked || !picked.length) return;
	const total = human(picked.reduce((sum, item) => sum + item.size, 0));
	const question = picked.length === 1 ? `Clear the ${picked[0].label} cache (${total})?` : `Clear ${picked.length} caches (${total})?`;
	if (!(await ask(vscode, question, "Clear", `${picked.map((item) => item.label).join(", ")}. ${CANT_UNDO}`))) return;
	const failed = [];
	await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Clearing caches…" }, async () => {
		for (const { cache } of picked) {
			if (cache.command) {
				const { err, stderr } = await run(cache.command[0], cache.command.slice(1));
				if (err) failed.push(`${cache.name} (${(stderr || err.message || "").trim().split("\n").pop()})`);
			} else {
				try {
					for (const dir of cache.dirs) await fs.promises.rm(dir, { recursive: true, force: true });
				} catch (err) {
					failed.push(`${cache.name} (${err.message})`);
				}
			}
		}
	});
	refresh();
	const cleared = picked.length - failed.length;
	if (failed.length) return vscode.window.showErrorMessage(`Cleared ${cleared} of ${picked.length} caches. Couldn't clear ${failed.join(", ")}.`);
	return vscode.window.showInformationMessage(`Cleared ${picked.map((item) => item.label).join(", ")}, about ${total}.`);
}

// What a vscode-storage-prune --apply run says it did, worded for a message
function pruneMessage(out) {
	if (/another run is deleting entries/.test(out)) return "Another prune of VS Code's storage is running, so this one did nothing.";
	const found = out.match(/(\d+) of (\d+) entries point at a folder that no longer exists \(([^)]+)\)/);
	const deleted = out.match(/Deleted (\d+)\./);
	if (!found || !deleted) return "Pruned VS Code's storage.";
	const [, stale, total, size] = found;
	const removed = Number(deleted[1]);
	if (!removed) return `Pruned VS Code's storage: none of its ${total} entries is for a folder that's gone.`;
	const entries = `${removed} ${removed === 1 ? "entry" : "entries"}`;
	return removed === Number(stale) ? `Pruned VS Code's storage: deleted ${entries} of ${total}, freeing ${size}.` : `Pruned VS Code's storage: deleted ${entries} of the ${stale} for folders that are gone (${size} in all).`;
}

module.exports = { diskItem, diskText, pruneMessage, human };
