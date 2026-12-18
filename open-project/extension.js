require("../shared/tool-path").addToolDirs();
const { execFile } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vscode = require("vscode");
const shared = require("../shared/git");
const { parseRemote } = require("../shared/github");
const { ago } = require("../shared/ago");
const { jobsOf, watchJobs } = require("../shared/background-jobs");
const { leftText } = require("./worktree-jobs");
const { pageHtml } = require("./clean-up-page");
const { ask, choose, CANT_UNDO } = require("../shared/confirm");
const { diskItem, pruneMessage } = require("./disk-item");
const { expandHome, tilde, setting, pathSetting } = require("./settings");

const CACHE_KEY = "projects";
const MAX_DEPTH = 7;
const SKIP = new Set(["Library", "node_modules"]);
const SEARCH_DELAY_MS = 300;
const REMOVE = { iconPath: new vscode.ThemeIcon("close"), tooltip: "Remove from list" };
// The worktree each project's window was last on, by the project's main checkout
const LAST_WORKTREE_KEY = "lastWorktrees";
const OPEN_MAIN = { iconPath: new vscode.ThemeIcon("home"), tooltip: "Open the main checkout" };

function isRepo(dir) {
	try {
		return fs.statSync(path.join(dir, ".git")).isDirectory();
	} catch {
		return false;
	}
}

function cached(context) {
	return context.globalState.get(CACHE_KEY, []);
}

async function addToCache(context, dir) {
	const rest = cached(context).filter((p) => p !== dir);
	await context.globalState.update(CACHE_KEY, [dir, ...rest]);
}

async function removeFromCache(context, dir) {
	await context.globalState.update(
		CACHE_KEY,
		cached(context).filter((p) => p !== dir),
	);
}

// Every repository under `roots`, found in the background and kept for a
// minute, so each key typed filters what's found instead of walking the
// folders again. Hidden folders, Library and node_modules are skipped, and a
// repository's own folders are not searched. Worktrees are skipped because
// their `.git` is a file. `onFound` runs as each one is found, and once more
// when the walk ends
const SCAN_FRESH_MS = 60000;
let scan;
function scanRepos(roots) {
	const key = JSON.stringify(roots);
	if (scan && scan.key === key && (!scan.done || Date.now() - scan.at < SCAN_FRESH_MS)) return scan;
	const s = { key, at: Date.now(), dirs: [], done: false, watchers: new Set(), stopped: false };
	scan = s;
	const tell = () => s.watchers.forEach((w) => w());
	const walk = async (dir, depth) => {
		if (s.stopped) return;
		if (isRepo(dir)) {
			s.dirs.push(dir);
			tell();
			return;
		}
		if (depth >= MAX_DEPTH) return;
		let entries;
		try {
			entries = await fs.promises.readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			if (!e.isDirectory() || e.name.startsWith(".") || SKIP.has(e.name)) continue;
			await walk(path.join(dir, e.name), depth + 1);
		}
	};
	(async () => {
		for (const root of roots) await walk(expandHome(root), 0);
		if (s.stopped) return;
		s.done = true;
		s.at = Date.now();
		tell();
	})();
	return s;
}

// Stops watching a walk; one nobody watches before it ends is dropped
function unwatch(s, watcher) {
	s.watchers.delete(watcher);
	if (s.done || s.watchers.size) return;
	s.stopped = true;
	if (scan === s) scan = undefined;
}

const named = (dirs, text) => dirs.filter((d) => path.basename(d).toLowerCase().includes(text));

// The worktree a project opens on: the one its window was last on, while that
// folder is still there, else its main checkout
// Projects are kept by their real paths, as git gives them, so one opened
// through a symbolic link is the same project
function realPath(dir) {
	try {
		return fs.realpathSync(dir);
	} catch {
		return dir;
	}
}

function lastWorktree(context, dir) {
	const saved = context.globalState.get(LAST_WORKTREE_KEY, {});
	const last = saved[dir] || saved[realPath(dir)];
	return last && fs.existsSync(last) && realPath(last) !== realPath(dir) ? last : dir;
}

async function rememberWorktree(context, dir) {
	const common = await git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
	if (!common) return;
	// A folder inside a checkout isn't one of its worktrees
	if (realPath(dir) !== realPath(await git(dir, "rev-parse", "--show-toplevel"))) return;
	const main = realPath(path.dirname(common));
	const saved = context.globalState.get(LAST_WORKTREE_KEY, {});
	if (saved[main] !== dir) await context.globalState.update(LAST_WORKTREE_KEY, { ...saved, [main]: dir });
}

// The branch a main checkout is on, read from its .git/HEAD so the list asks
// git nothing: its short commit when it's on none, undefined outside git
function checkoutBranch(dir) {
	let head;
	try {
		head = fs.readFileSync(path.join(dir, ".git", "HEAD"), "utf8").trim();
	} catch {
		return undefined;
	}
	const ref = head.match(/^ref: refs\/heads\/(.+)$/);
	if (ref) return ref[1];
	return /^[0-9a-f]{7,}$/.test(head) ? head.slice(0, 7) : undefined;
}

// The project open in this window, or the one whose worktree it is, has a ✓
// as Open Worktree marks its current worktree; the blank icon keeps the
// others' names lined up with it. A project last on a linked worktree names
// it, with a button that opens the main checkout instead; one on its main
// checkout names the branch that checkout is on, and a folder outside git
// says nothing
function item(context, dir, removable, current) {
	const opens = lastWorktree(context, dir);
	return {
		label: path.basename(dir),
		dir,
		opens,
		description: opens !== dir ? `worktree ${path.basename(opens)}` : checkoutBranch(dir),
		iconPath: new vscode.ThemeIcon(current.has(dir) ? "check" : "blank"),
		buttons: [...(removable ? [REMOVE] : []), ...(opens === dir ? [] : [OPEN_MAIN])],
	};
}

function pick(context) {
	const qp = vscode.window.createQuickPick();
	const roots = vscode.workspace.getConfiguration("openProject").get("searchFolders", ["~"]);
	const home = os.homedir();
	const shown = roots.map((r) => (r.startsWith(home + path.sep) ? "~" + r.slice(home.length) : r));
	qp.placeholder = `Recent projects - type to search ${shown.join(", ")}`;
	let projects = cached(context);
	let results = [];
	let timer;
	let text = "";
	let walk;
	const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
	const current = new Set(folder ? [folder.uri.fsPath] : []);

	const render = () => {
		const known = new Set(projects);
		const extra = results.filter((d) => !known.has(d));
		qp.items = [
			...projects.map((d) => item(context, d, true, current)),
			...(extra.length
				? [
						{ label: "Search results", kind: vscode.QuickPickItemKind.Separator },
						...extra.map((d) => item(context, d, false, current)),
					]
				: []),
		];
	};
	// What's found so far that the text names, busy until the walk ends
	const show = () => {
		results = text ? named(walk.dirs, text) : [];
		qp.busy = !walk.done && !!text;
		render();
	};

	qp.onDidChangeValue((value) => {
		clearTimeout(timer);
		text = value.trim().toLowerCase();
		if (walk) return show();
		const matches = projects.some((d) => path.basename(d).toLowerCase().includes(text));
		if (!text || matches) {
			qp.busy = false;
			return;
		}
		// Busy from the first key, so the wait before the search shows too
		qp.busy = true;
		timer = setTimeout(() => {
			walk = scanRepos(roots);
			walk.watchers.add(show);
			show();
		}, SEARCH_DELAY_MS);
	});

	qp.onDidTriggerItemButton(async ({ item: it, button }) => {
		if (button === OPEN_MAIN) {
			qp.hide();
			await addToCache(context, it.dir);
			return openInWindow(it.dir);
		}
		await removeFromCache(context, it.dir);
		projects = cached(context);
		render();
	});

	qp.onDidAccept(async () => {
		const [it] = qp.selectedItems;
		if (!it) return;
		qp.hide();
		await addToCache(context, it.dir);
		// Still one of the project's worktrees, as git lists them
		const opens = it.opens || it.dir;
		const listed = opens !== it.dir && (await worktrees(it.dir)).some((wt) => wt.dir === opens);
		await openInWindow(listed ? opens : it.dir);
	});

	let hidden = false;
	qp.onDidHide(() => {
		hidden = true;
		clearTimeout(timer);
		if (walk) unwatch(walk, show);
		qp.dispose();
	});

	render();
	qp.show();
	// A worktree's main checkout, which git lists first, is the project
	if (folder)
		worktrees(folder.uri.fsPath).then((list) => {
			if (!list.length || current.has(list[0].dir)) return;
			current.add(list[0].dir);
			if (!hidden) render();
		});
}

const workspacesFolder = () => pathSetting(vscode, "worktreeWorkspacesFolder") || path.join(os.homedir(), ".local", "share", "vscode-worktrees");

// Opens `dir` in this window. A linked worktree opens through a workspace file
// named after its project, so the title bar (window.title's ${rootNameShort})
// reads "shop" rather than the worktree's folder name, which follows in
// ${activeRepositoryName}.
async function openInWindow(dir) {
	let target = vscode.Uri.file(dir);
	const common = await git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
	const main = common && path.dirname(common);
	if (main && main !== dir) {
		const file = path.join(workspacesFolder(), dir.replace(/\//g, "_"), `${path.basename(main)}.code-workspace`);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify({ folders: [{ path: dir }] }, null, "\t") + "\n");
		target = vscode.Uri.file(file);
	}
	await vscode.commands.executeCommand("vscode.openFolder", target, { forceReuseWindow: true });
}

// Worktrees of the repository at `dir`, as { dir, branch }, from `git worktree list`.
const worktrees = async (dir) => (await shared.worktrees(dir)).map((wt) => ({ dir: wt.dir, branch: wt.branch || "detached" }));

const git = (dir, ...args) => shared.git(dir, args, { quiet: true });

// A worktree's git folder: .git itself in the main one, the folder its .git
// file names in a linked one
function gitDirOf(dir) {
	const dotGit = path.join(dir, ".git");
	try {
		if (fs.statSync(dotGit).isDirectory()) return dotGit;
		const named = fs.readFileSync(dotGit, "utf8").match(/^gitdir: (.+)$/m);
		return named ? path.resolve(dir, named[1].trim()) : undefined;
	} catch {
		return undefined;
	}
}

// The worktrees of the repository at `dir` as { dir, branch, at }, `at` being
// when each was last worked in: its last commit, or its index changing
// (checkout, staging, a new worktree), whichever is later. Two git runs
// whatever the number of worktrees: one lists them with their commits, one
// dates those commits.
async function worktreesWithActivity(dir) {
	const out = await git(dir, "worktree", "list", "--porcelain");
	const blocks = out ? out.split("\n\n").filter((b) => /^worktree /m.test(b)) : [];
	const list = shared.parseWorktrees(out).map((wt, i) => {
		const head = (blocks[i] || "").match(/^HEAD ([0-9a-f]+)$/m);
		return { dir: wt.dir, branch: wt.branch || "detached", locked: /^locked\b/m.test(blocks[i] || ""), head: head && !/^0+$/.test(head[1]) ? head[1] : undefined };
	});
	const heads = [...new Set(list.map((w) => w.head).filter(Boolean))];
	const dated = new Map();
	if (heads.length)
		for (const line of (await git(dir, "log", "--no-walk=unsorted", "--format=%H %ct", ...heads)).split("\n")) {
			const [sha, time] = line.split(" ");
			if (sha) dated.set(sha, Number(time) * 1000 || 0);
		}
	return list.map((w) => {
		let indexed = 0;
		try {
			indexed = fs.statSync(path.join(gitDirOf(w.dir), "index")).mtimeMs;
		} catch {}
		return { ...w, at: Math.max(dated.get(w.head) || 0, indexed) };
	});
}


// The local branch a pull request is checked out on: its own branch when it
// comes from this repository, so pushing reaches it, and pr-<number>-from-<owner>
// when it comes from a fork, whose branch name, such as main, can match one of
// yours.
const localBranch = (pr) =>
	pr.isCrossRepository ? `pr-${pr.number}-from-${(pr.headRepositoryOwner && pr.headRepositoryOwner.login) || "fork"}` : pr.headRefName;

// Each branch's pull request in the repository at `dir`, from gh, as
// "PR #12 by alice", or "PR #12 merged by alice" when none is open: the open
// one, else the newest. Empty when gh fails. Also, as .open, every open pull
// request as { number, title, branch, author, url }.
function pullRequests(dir) {
	return new Promise((resolve) =>
		execFile(
			"gh",
			["pr", "list", "--state", "all", "--limit", "200", "--json", "number,title,url,headRefName,headRefOid,state,isDraft,author,isCrossRepository,headRepositoryOwner"],
			{ cwd: dir },
			(err, out) => {
				const prs = new Map();
				let list = [];
				try {
					list = err ? [] : JSON.parse(out);
				} catch {}
				// gh lists the newest first
				for (const pr of list) {
					const known = prs.get(localBranch(pr));
					if (known && (known.state === "OPEN" || pr.state !== "OPEN")) continue;
					prs.set(localBranch(pr), pr);
				}
				const labels = new Map();
				for (const [branch, pr] of prs)
					labels.set(
						branch,
						`PR #${pr.number}${pr.state === "OPEN" ? "" : ` ${pr.state.toLowerCase()}`}${pr.author ? ` by ${pr.author.login}` : ""}`,
					);
				// The last commit of each branch whose pull request was merged, which
				// squash merging hides from git
				labels.merged = new Map([...prs].filter(([, pr]) => pr.state === "MERGED").map(([branch, pr]) => [branch, pr.headRefOid]));
				// Each branch's pull request, as { state, author, url }
				labels.pulls = new Map([...prs].map(([branch, pr]) => [branch, { state: pr.state === "OPEN" && pr.isDraft ? "draft" : pr.state.toLowerCase(), author: pr.author && pr.author.login, url: pr.url }]));
				// and each whose newest was closed unmerged
				labels.closed = new Set([...prs].filter(([, pr]) => pr.state === "CLOSED").map(([branch]) => branch));
				labels.open = list
					.filter((pr) => pr.state === "OPEN")
					.map((pr) => ({ number: pr.number, title: pr.title || "", branch: localBranch(pr), author: pr.author && pr.author.login, url: pr.url }));
				resolve(labels);
			},
		),
	);
}
// Each open pull request's state in the repository at `dir`, from gh, by
// number: whether it's a draft, how its checks went and its review, as
// "draft, checks failing, changes requested". Asked apart from pullRequests,
// as checks make gh's answer several seconds slower. Empty when gh fails.
function pullRequestStatus(dir) {
	return new Promise((resolve) =>
		execFile(
			"gh",
			["pr", "list", "--state", "open", "--limit", "100", "--json", "number,isDraft,reviewDecision,statusCheckRollup"],
			{ cwd: dir },
			(err, out) => {
				const status = new Map();
				let list = [];
				try {
					list = err ? [] : JSON.parse(out);
				} catch {}
				const REVIEW = { APPROVED: "approved", CHANGES_REQUESTED: "changes requested", REVIEW_REQUIRED: "awaiting review" };
				for (const pr of list) {
					// A check run has a status and conclusion; a commit status a state
					const checks = pr.statusCheckRollup || [];
					const failed = checks.some(
						(c) => ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(c.conclusion) || ["FAILURE", "ERROR"].includes(c.state),
					);
					const running = checks.some((c) => (c.status && c.status !== "COMPLETED") || ["PENDING", "EXPECTED"].includes(c.state));
					const text = [
						pr.isDraft && "draft",
						checks.length && (failed ? "checks failing" : running ? "checks running" : "checks passed"),
						REVIEW[pr.reviewDecision],
					]
						.filter(Boolean)
						.join(", ");
					if (text) status.set(pr.number, text);
				}
				resolve(status);
			},
		),
	);
}

// The last answers per repository, so the picker shows them at once while gh
// is asked again
const knownPullRequests = new Map();
const knownStatus = new Map();

// The programs whose current folder is inside `dir`, such as a shell, Claude
// Code or a dev server, by name.
async function usedBy(dir) {
	return programsIn(await programFolders(), dir);
}

// Every program's current folder, as [{ name, dir }]
function programFolders() {
	return new Promise((resolve) =>
		execFile("lsof", ["-w", "-d", "cwd", "-F", "cn"], { maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
			const found = [];
			let name = "";
			for (const line of (out || "").split("\n")) {
				if (line[0] === "c") name = line.slice(1);
				if (line[0] === "n") found.push({ name, dir: line.slice(1) });
			}
			resolve(found);
		}),
	);
}

const within = (folders, dir) => folders.filter((f) => f.dir === dir || f.dir.startsWith(dir + "/"));
const programsIn = (folders, dir) => [...new Set(within(folders, dir).map((f) => f.name))];

// Deletes VS Code's storage for folders that are gone, with
// scripts/vscode-storage-prune, in the background. VS Code runs it since it
// can look into ~/Desktop and a launchd job can't. Only the extension as
// installed runs it, never one under test or development, which would work on
// your own storage.
const INSTALLED = 1; // vscode.ExtensionMode.Production
const DEVELOPMENT = 2; // vscode.ExtensionMode.Development
const PRUNE_AFTER_MS = 60 * 1000;
let mayPrune = false;
let pruned = Promise.resolve();
function pruneStorage(...args) {
	if (!mayPrune) return Promise.resolve({ skipped: true });
	const script = pathSetting(vscode, "storagePruneScript");
	if (!script) return Promise.resolve({ unset: true });
	pruned = pruned.then(
		() =>
			new Promise((resolve) =>
				execFile(script, ["--apply", ...args], { maxBuffer: 16 * 1024 * 1024 }, (err, out, stderr) => {
					if (err && err.code === "ENOENT") return resolve({ missing: script });
					if (err) console.error("vscode-storage-prune failed:", stderr || err.message);
					resolve({ err, out: out || "", stderr: stderr || "" });
				}),
			),
	);
	return pruned;
}
// Prune VS Code Storage, from the command palette or the disk space item:
// the same run, saying how many entries it deleted and the space they took
async function pruneStorageAsked(disk) {
	const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Pruning VS Code's storage…" }, () => pruneStorage());
	if (result.skipped) return vscode.window.showInformationMessage("Prune VS Code Storage only runs in the installed extension, so a window under development or test leaves your storage alone.");
	if (result.unset) return vscode.window.showInformationMessage("Prune VS Code Storage is off. Set openProject.storagePruneScript to a script that deletes the storage of folders that are gone, to turn it on.");
	if (result.missing) return vscode.window.showWarningMessage(`Prune VS Code Storage needs a script at ${tilde(result.missing)}, and there is none. Set openProject.storagePruneScript to where yours is.`);
	if (result.err) return vscode.window.showErrorMessage(`vscode-storage-prune failed: ${(result.stderr || result.err.message).trim()}`);
	disk.refresh();
	return vscode.window.showInformationMessage(pruneMessage(result.out));
}
// Runs a program in the background, resolving { err, out, stderr }
const runQuietly = (file, args) =>
	new Promise((resolve) => execFile(file, args, { maxBuffer: 16 * 1024 * 1024 }, (err, out, stderr) => resolve({ err, out: out || "", stderr: stderr || "" })));
function pruneStorageDaily(context) {
	mayPrune = context.extensionMode === INSTALLED;
	if (!mayPrune) return;
	const timer = setTimeout(() => pruneStorage("--daily"), PRUNE_AFTER_MS);
	context.subscriptions.push({ dispose: () => clearTimeout(timer) });
}

// Removes the worktree and its branch, at once when the branch's work is
// merged (mergeOf) and nothing is using the worktree; otherwise it asks, saying
// why. One with uncommitted or untracked files asks before removing it anyway,
// and a branch that isn't merged asks before it's deleted. Resolves true once
// the worktree is gone.
async function removeWorktree(repo, dir, prs) {
	const name = path.basename(dir);
	const trees = await worktreesWithActivity(repo);
	const wt = trees.find((w) => w.dir === dir);
	if (!wt) return false;
	const { branch } = wt;
	const main = trees[0].dir;
	const hasBranch = branch !== "detached";
	const [programs, target] = await Promise.all([usedBy(dir), defaultBranchOf(main)]);
	const merge = await mergeOf(main, wt, { prs, target, cleaned: async () => cleanedBy(await runClean(main, dir, true), wt) });
	const why = whyAsk(wt, merge, prs, target);
	const what = hasBranch ? `worktree "${name}" and its branch "${branch}"` : `worktree "${name}"`;
	if (programs.length || why) {
		const question = programs.length
			? `Remove worktree "${name}" while ${programs.join(", ")} ${programs.length === 1 ? "uses" : "use"} it?`
			: `Remove ${what}?`;
		if (!(await ask(vscode, question, "Remove", [why, CANT_UNDO].filter(Boolean).join(" ")))) return false;
	}
	if (!(await gitOk(repo, "worktree", "remove", dir))) {
		const force = await ask(vscode, `Remove worktree "${name}" and its uncommitted files?`, "Remove", `Its uncommitted and untracked files are deleted. ${CANT_UNDO}`);
		if (!force) return false;
		if (!(await gitOk(repo, "worktree", "remove", "--force", dir))) {
			vscode.window.showErrorMessage(`Couldn't remove worktree "${name}".`);
			return false;
		}
	}
	if (!hasBranch) return true;
	const unmoved = (await git(repo, "rev-parse", `refs/heads/${branch}`)) === wt.head;
	if (await gitOk(repo, "branch", merge.merged && unmoved ? "-D" : "-d", branch)) return true;
	if (await ask(vscode, `Delete branch "${branch}", which isn't merged?`, "Delete Branch", "Its commits are lost unless another branch has them.")) await gitOk(repo, "branch", "-D", branch);
	return true;
}

const gitOk = (dir, ...args) => shared.gitOk(dir, args);

// git worktrees-clean, a separate tool from Homebrew. VS Code started from the
// Dock may not have Homebrew's folders on its PATH, so they're added.
const CLEAN_TOOL = "git-worktrees-clean";
const cleanMissingMessage = () => {
	const hint = String(setting(vscode, "worktreesCleanInstallHint") || "").trim();
	return hint ? `git worktrees-clean isn't installed. Install it with: ${hint}` : "git worktrees-clean isn't installed.";
};
const cleanEnv = () => ({ ...process.env, PATH: [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(":") });

// Runs the tool from the main checkout, for one worktree or (with no path)
// every one, resolving { code, removed, kept } from its "removed N" and
// "kept N" lists, a kept line reading "<path> (<branch>) - <reason>", or
// { missing } when the tool isn't installed, or { code, error }. A dry run
// removes nothing: its removed are those it would remove, each with a reason.
function runClean(main, dir, dryRun = false) {
	return new Promise((resolve) => {
		execFile(CLEAN_TOOL, [...(dryRun ? ["--dry-run"] : []), ...(dir ? [dir] : [])], { cwd: main, env: cleanEnv() }, (err, out, stderr) => {
			if (err && err.code === "ENOENT") return resolve({ missing: true });
			const code = err ? err.code : 0;
			if (code !== 0 && code !== 1) return resolve({ code, error: (stderr || out || "").trim() });
			const removed = [];
			const kept = [];
			let into;
			for (const line of out.split("\n")) {
				if (/^(would remove|removed) \d+/.test(line)) into = removed;
				else if (/^kept \d+/.test(line)) into = kept;
				else if (into && line.trim()) {
					// A folder's name can hold " - " or brackets; only a kept line, or one
					// in a dry run, has a reason
					const text = line.trim();
					const m = into === kept || dryRun ? text.match(/^(.+?) \(([^()]*)\) - (.+)$/) || text.match(/^(.+?)()(?: - (.+))?$/) : text.match(/^(.+) \(([^()]*)\)$/) || [text, text];
					into.push({ dir: m[1], branch: m[2] || undefined, reason: m[3] });
				}
			}
			resolve({ code, removed, kept });
		});
	});
}

// This window's repository as { main, top }, its main checkout and the one the
// window has open; undefined, after saying why, when it has none
async function repositoryHere() {
	const here = (vscode.workspace.workspaceFolders || []).find((f) => f.uri.scheme === "file");
	if (!here) return void vscode.window.showErrorMessage("Open a folder in a git repository to clean up its worktrees.");
	const common = await git(here.uri.fsPath, "rev-parse", "--path-format=absolute", "--git-common-dir");
	if (!common) return void vscode.window.showErrorMessage(`${path.basename(here.uri.fsPath)} isn't in a git repository.`);
	const main = path.dirname(common);
	const top = await git(here.uri.fsPath, "rev-parse", "--show-toplevel");
	return { main, top };
}

// Clean Up Merged Worktrees: removes the worktrees, and their branches, whose
// work has reached origin's default branch, through git worktrees-clean. The
// tool removes a merged worktree even when it's the one this window has open,
// so when the window is in a linked worktree, every other one is cleaned one
// at a time and this one is kept. Better Terminal's shells in a removed
// worktree end too, except any running a command, which its button ends.
async function cleanMergedWorktrees() {
	const repository = await repositoryHere();
	if (!repository) return;
	const { main, top } = repository;
	const inLinked = top && top !== main;
	const result = await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: "Cleaning up merged worktrees…" },
		async () => {
			if (!inLinked) return runClean(main);
			const all = { code: 0, removed: [], kept: [{ dir: top, reason: "open in this window" }] };
			for (const wt of (await worktrees(main)).slice(1)) {
				if (wt.dir === top) continue;
				const one = await runClean(main, wt.dir);
				if (one.missing || one.error !== undefined) return one;
				all.removed.push(...one.removed);
				all.kept.push(...one.kept);
			}
			return all;
		},
	);
	if (result.missing) return vscode.window.showErrorMessage(cleanMissingMessage());
	if (result.error !== undefined) return vscode.window.showErrorMessage(`git worktrees-clean failed: ${result.error || `exit code ${result.code}`}`);
	await removeMergedPullRequestWorktrees(main, result);
	await reportCleaned(result);
}

// Ends Better Terminal's shells in the removed worktrees, and says which were
// removed, and which were kept and why
async function reportCleaned(result) {
	if (result.removed.length) pruneStorage();
	const name = (w) => path.basename(w.dir);
	const parts = [];
	if (result.removed.length) parts.push(`Removed ${result.removed.map((w) => (w.note ? `${name(w)} (${w.note})` : name(w))).join(", ")}.`);
	if (result.kept.length) parts.push(`Kept ${result.kept.map((w) => (w.reason ? `${name(w)} (${w.reason})` : name(w))).join(", ")}.`);
	if (!result.removed.length) parts.unshift("Nothing to clean.");
	const shells = await closeShellsIn(result.removed.map((w) => w.dir));
	const count = (n) => (n === 1 ? "1 shell" : `${n} shells`);
	if (shells.ended.length) parts.push(`Ended ${count(shells.ended.length)} in ${result.removed.length === 1 ? "it" : "them"}.`);
	if (!shells.skipped.length) return vscode.window.showInformationMessage(parts.join(" "));
	const running = shells.skipped.map((s) => `${s.command || s.name} (${path.basename(s.dir)})`);
	parts.push(`Left ${count(shells.skipped.length)} running a command: ${running.join(", ")}.`);
	const end = shells.skipped.length === 1 ? "End It" : "End Them";
	const choice = await vscode.window.showInformationMessage(parts.join(" "), end);
	if (choice !== end) return;
	const forced = await closeShellsIn([...new Set(shells.skipped.map((s) => s.dir))], true);
	vscode.window.showInformationMessage(`Ended ${count(forced.ended.length)}.`);
}

// A merged pull request's worktree, which git worktrees-clean keeps as it has
// no branch, is removed too while it is still at the pull request's last
// commit and has no changes or untracked files
async function removeMergedPullRequestWorktrees(main, result) {
	for (const wt of [...result.kept]) {
		const number = (path.basename(wt.dir).match(MERGED_FOLDER) || [])[1];
		if (!number || wt.reason !== "no branch checked out") continue;
		const head = await git(wt.dir, "rev-parse", "HEAD");
		if (!head || head !== (await git(main, "rev-parse", "--verify", "--quiet", mergedRef(number)))) continue;
		if (await git(wt.dir, "status", "--porcelain")) continue;
		if (!(await gitOk(main, "worktree", "remove", wt.dir))) continue;
		result.kept.splice(result.kept.indexOf(wt), 1);
		result.removed.push({ dir: wt.dir });
	}
}

// Ends Better Terminal's shells in each of dirs, through its
// betterTerminal.closeShellsIn command, with the folder each was in; none
// when Better Terminal isn't installed
async function closeShellsIn(dirs, force = false) {
	const all = { ended: [], skipped: [] };
	for (const dir of dirs) {
		let result;
		try {
			result = await vscode.commands.executeCommand("betterTerminal.closeShellsIn", dir, { force });
		} catch {}
		if (!result) continue;
		all.ended.push(...result.ended.map((s) => ({ ...s, dir })));
		all.skipped.push(...result.skipped.map((s) => ({ ...s, dir })));
	}
	return all;
}

const SHELL_NAME = /^-?(zsh|bash|fish|sh)$/;
const CHECKS_AT_ONCE = 8;
const DAY_MS = 24 * 60 * 60 * 1000;

async function eachOf(list, atOnce, run) {
	const left = [...list];
	await Promise.all(
		Array.from({ length: Math.min(atOnce, left.length) }, async () => {
			while (left.length) await run(left.shift());
		}),
	);
}

// What removing a worktree would lose or end: its uncommitted files as git
// lists them (undefined when git can't), and the programs in it other than
// Better Terminal's idle shells
async function worktreeUse(dir, folders) {
	const changes = fs.existsSync(dir) ? await shared.git(dir, ["--no-optional-locks", "status", "--porcelain"]).catch(() => undefined) : "";
	let programs = programsIn(folders, dir);
	if (programs.length && programs.every((name) => SHELL_NAME.test(name))) {
		const shells = await (async () => vscode.commands.executeCommand("betterTerminal.shellsIn", dir))().catch(() => undefined);
		if (shells && !shells.running && shells.idle >= within(folders, dir).length) programs = [];
	}
	return { changes, programs };
}

// Whether git worktrees-clean would remove this worktree
const cleanedBy = (clean, wt) => (clean.removed || []).some((w) => w.dir === wt.dir && w.branch === wt.branch);

// Where a worktree's commits are kept, as { merged, byPullRequest, later,
// prHead, fresh }: merged when its pull request was merged with them, or they
// are on the default branch, by git or by what `cleaned` resolves; later when
// it has commits after its pull request's merge. fresh is one with no commits
// of its own, used in the last day, which may be about to get its first.
async function mergeOf(main, wt, { prs, target, cleaned }) {
	const onBranch = wt.branch !== "detached";
	const isIn = async (commit, tip) => !!commit && !!tip && gitOk(main, "merge-base", "--is-ancestor", commit, tip);
	const number = (path.basename(wt.dir).match(MERGED_FOLDER) || [])[1];
	const prHead = onBranch ? prs.merged.get(wt.branch) : number && (await git(main, "rev-parse", "--verify", "--quiet", mergedRef(number)));
	const atHead = !!prHead && prHead === wt.head;
	const byPullRequest = atHead || (onBranch && (await isIn(wt.head, prHead)));
	const onDefault = await isIn(wt.head, target);
	const merged = byPullRequest || onDefault || (await cleaned());
	return {
		merged,
		byPullRequest,
		prHead,
		later: !merged && onBranch && (await isIn(prHead, wt.head)),
		fresh: merged && !atHead && (onDefault || !target) && Date.now() - wt.at < DAY_MS,
	};
}

const isDefaultBranch = (wt, target) => wt.branch !== "detached" && `origin/${wt.branch}` === target;
const isOpen = (wt, prs) => wt.branch !== "detached" && prs.open.some((pr) => pr.branch === wt.branch);

// Why removing a worktree and its branch needs a question, in a sentence, or
// "" when its work is merged
function whyAsk(wt, merge, prs, target) {
	if (isDefaultBranch(wt, target)) return "It's the default branch.";
	if (isOpen(wt, prs)) return "Its pull request is open.";
	if (merge.later) return "It has commits after the merge.";
	if (!merge.merged && merge.prHead) return "It isn't at its merged pull request's last commit.";
	if (!merge.merged && prs.closed.has(wt.branch)) return "Its pull request was closed without being merged.";
	if (!merge.merged) return "It isn't merged.";
	return merge.fresh ? "It was used in the last 24 hours." : "";
}

// Whether a worktree is safe to remove and why, as { safe, why, reasons,
// merged }, reasons naming each one against it for the page's filter, and
// merged being whether its commits are kept elsewhere
async function worktreeVerdict(main, wt, use, { prs, clean, target }) {
	const merge = await mergeOf(main, wt, { prs, target, cleaned: () => cleanedBy(clean, wt) });
	const isDefault = isDefaultBranch(wt, target);
	const against = [
		use.changes === undefined && ["unreadable", "its files can't be read"],
		use.changes && ["changes", "uncommitted changes"],
		wt.locked && ["locked", "locked"],
		use.programs.length && ["used", `used by ${use.programs.join(", ")}`],
		isDefault && ["default", "the default branch"],
		isOpen(wt, prs) && ["open", "its pull request is open"],
		!merge.merged && (merge.later ? ["later", "commits after the merge"] : ["unmerged", merge.prHead ? "not at the merged pull request's last commit" : "not merged"]),
		merge.fresh && ["recent", "used in the last 24 hours"],
	].filter(Boolean);
	const why = against.map(([, text]) => text).join(", ");
	return { safe: !against.length, reasons: against.map(([reason]) => reason), why: why || (merge.byPullRequest ? "pull request merged" : `merged into ${target || "the default branch"}`), merged: merge.merged, isDefault };
}

const defaultBranchOf = async (main) => (await git(main, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")) || (await git(main, "rev-parse", "--abbrev-ref", "--verify", "--quiet", "origin/main"));

// VS Code's icon font in its install, or undefined when it isn't there
function codiconFont() {
	const file = path.join(vscode.env.appRoot || "", "out", "media", "codicon.ttf");
	return fs.existsSync(file) ? vscode.Uri.file(file) : undefined;
}

// Clean Up Worktrees: a page listing every other worktree, in the Open
// Worktree picker's order and words, to tick and remove in one go. It ticks
// the ones that lose nothing once they've been checked, except any you ticked
// or unticked by then, and stays open while any is left.
let cleanUpPanel;
// What the page last showed, by main checkout, as { ticks, query, filters,
// scroll, chosen }, for when it's opened again after the window opened a
// worktree from it. Closing the page forgets it, a moment later: a window
// that reloads closes its pages too, and is gone by then.
const CLEAN_UP_KEY = "cleanUpPage";
const FORGET_AFTER_MS = 1000;
let forget = () => {};
function rememberPage(context, main, state) {
	const { [main]: _, ...others } = context.globalState.get(CLEAN_UP_KEY, {});
	return context.globalState.update(CLEAN_UP_KEY, state ? { ...others, [main]: state } : others);
}

async function cleanUpWorktrees(context) {
	const repository = await repositoryHere();
	if (!repository) return;
	const { main, top } = repository;
	const others = async () =>
		(await worktreesWithActivity(main))
			.slice(1)
			.filter((w) => w.dir !== top)
			.sort(byActivity);
	let rows = await others();
	if (cleanUpPanel) return cleanUpPanel.reveal();
	if (!rows.length) return vscode.window.showInformationMessage("There are no other worktrees to clean up.");
	await forget();
	const restore = context.globalState.get(CLEAN_UP_KEY, {})[main];
	const before = (restore && restore.ticks) || [];
	// The worktree this window is on isn't listed, so its tick is kept for later
	let carried = before.filter((tick) => tick.dir === top);
	const same = (tick) => rows.some((wt) => wt.dir === tick.dir && wt.branch === tick.branch && wt.head === tick.head);
	const restored = restore && { ...restore, ticks: before.filter(same).map((tick) => tick.dir) };
	let saving = Promise.resolve();
	const save = (state) => {
		const ticks = rows.filter((wt) => state.ticks.includes(wt.dir)).map(({ dir, branch, head }) => ({ dir, branch, head }));
		saving = rememberPage(context, main, { ...state, ticks: [...carried, ...ticks] });
	};
	const media = path.join(__dirname, "media");
	const font = codiconFont();
	const panel = vscode.window.createWebviewPanel("openProject.cleanUp", "Clean Up Worktrees", vscode.ViewColumn.Active, {
		enableScripts: true,
		retainContextWhenHidden: true,
		localResourceRoots: [vscode.Uri.file(media), ...(font ? [vscode.Uri.file(path.dirname(font.fsPath))] : [])],
	});
	cleanUpPanel = panel;
	const { webview } = panel;
	let open = true;
	let checked = false;
	let check;
	const send = (extra) => {
		if (!open) return;
		const known = { prs: knownPullRequests.get(main), status: knownStatus.get(main) };
		const row = (wt) => {
			const short = rowText(wt, shortName, known);
			const full = rowText(wt, (text) => text, known);
			const verdict = wt.verdict && { why: wt.verdict.why, safe: wt.verdict.safe, reasons: wt.verdict.reasons };
			const onBranch = wt.branch !== "detached";
			const pull = (onBranch && known.prs && known.prs.pulls.get(wt.branch)) || {};
			const pr = onBranch ? pull.state : MERGED_FOLDER.test(path.basename(wt.dir)) ? "merged" : undefined;
			return { dir: wt.dir, label: short.label, description: short.description, fullLabel: full.label, fullDescription: full.description, at: wt.at, pr, author: pull.author, prText: pull.url && known.prs.get(wt.branch), ...verdict };
		};
		Promise.resolve(webview.postMessage({ type: "rows", checked, rows: rows.map(row), restore: restored, ...extra })).catch(() => {});
	};
	const survey = () => {
		checked = false;
		check = (async () => {
			const [prs, status, clean, folders] = await Promise.all([pullRequests(main), pullRequestStatus(main), runClean(main, undefined, true), programFolders()]);
			knownPullRequests.set(main, prs);
			knownStatus.set(main, status);
			const target = await defaultBranchOf(main);
			await eachOf(rows, CHECKS_AT_ONCE, async (wt) => {
				wt.use = await worktreeUse(wt.dir, folders);
				wt.verdict = await worktreeVerdict(main, wt, wt.use, { prs, clean, target });
			});
			checked = true;
			send();
		})();
		check.catch(() => {});
	};
	const remove = async (picked) => {
		try {
			await (checked ? check : vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Checking the worktrees…" }, () => check));
		} catch (err) {
			return void vscode.window.showErrorMessage(`Couldn't check the worktrees: ${err.message}`);
		}
		const result = await removeTicked(
			main,
			rows.filter((wt) => picked.includes(wt.dir)),
		);
		if (!result) return;
		const verdicts = new Map(rows.map((wt) => [wt.dir, wt.verdict]));
		rows = (await others()).map((wt) => ({ ...wt, verdict: verdicts.get(wt.dir) }));
		if (open && !rows.length) panel.dispose();
		else if (open) survey();
		if (result.removed.length) carried = [];
		send({ untick: result.removed.length > 0 });
		return result;
	};
	panel.onDidDispose(() => {
		open = false;
		if (cleanUpPanel === panel) cleanUpPanel = undefined;
		const now = () => {
			clearTimeout(timer);
			forget = () => {};
			return rememberPage(context, main);
		};
		const timer = setTimeout(now, FORGET_AFTER_MS);
		forget = now;
		context.subscriptions.push({ dispose: () => clearTimeout(timer) });
	});
	// The page names a row, never a folder or link of its own
	const openRow = async (dir) => {
		const wt = rows.find((w) => w.dir === dir);
		if (!wt) return;
		if (!fs.existsSync(dir)) return void vscode.window.showErrorMessage(`Couldn't open worktree "${path.basename(dir)}": its folder is gone.`);
		await saving;
		await openInWindow(dir);
	};
	const openRowPullRequest = async (dir) => {
		const wt = rows.find((w) => w.dir === dir);
		const prs = knownPullRequests.get(main);
		const pull = wt && wt.branch !== "detached" && prs && prs.pulls.get(wt.branch);
		if (pull && /^https:/i.test(pull.url || "")) await vscode.env.openExternal(vscode.Uri.parse(pull.url));
	};
	let removing = false;
	webview.onDidReceiveMessage(async (msg) => {
		if (msg.type === "ready") return send();
		if (msg.type === "close") return panel.dispose();
		if (msg.type === "state") return open && save(msg.state);
		if (msg.type === "open") return openRow(msg.dir);
		if (msg.type === "openPullRequest") return openRowPullRequest(msg.dir);
		if (msg.type !== "remove" || removing || !Array.isArray(msg.dirs)) return;
		removing = true;
		const result = await remove(msg.dirs).finally(() => (removing = false));
		if (result) await reportCleaned(result);
	});
	const address = (name) => webview.asWebviewUri(vscode.Uri.file(path.join(media, name))).toString();
	webview.html = pageHtml({
		cspSource: webview.cspSource,
		nonce: crypto.randomBytes(16).toString("hex"),
		script: address("clean-up.js"),
		style: address("clean-up.css"),
		font: font && webview.asWebviewUri(font).toString(),
	});
	survey();
}

// Asks, then removes each of these worktrees. Resolves { removed, kept }, or
// nothing when there were none or you said no.
async function removeTicked(main, chosen) {
	if (!chosen.length) return;
	const one = chosen.length === 1;
	const count = one ? `worktree "${path.basename(chosen[0].dir)}"` : `${chosen.length} worktrees`;
	if (!(await ask(vscode, `Remove ${count} and ${one ? "its branch" : "their branches"}?`, "Remove", whatIsLost(chosen)))) return;
	const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Removing ${count}…` }, async (progress) => {
		const all = { removed: [], kept: [] };
		for (const wt of chosen) {
			progress.report({ message: path.basename(wt.dir), increment: 100 / chosen.length });
			const { kept, note } = await removeChecked(main, wt).catch((err) => ({ kept: err.message }));
			if (kept) all.kept.push({ dir: wt.dir, reason: kept });
			else all.removed.push({ dir: wt.dir, note });
		}
		return all;
	});
	return result;
}

function whatIsLost(chosen) {
	const names = (list) => list.map((wt) => path.basename(wt.dir)).join(", ");
	const unmerged = chosen.filter((wt) => !wt.verdict.merged && !wt.verdict.isDefault);
	const lines = [
		["Uncommitted files are deleted in", names(chosen.filter((wt) => wt.use.changes))],
		["Git can't read the files in", names(chosen.filter((wt) => wt.use.changes === undefined))],
		["These branches are deleted without being merged", unmerged.filter((wt) => wt.branch !== "detached").map((wt) => wt.branch).join(", ")],
		["Commits that may be on no branch are lost in", names(unmerged.filter((wt) => wt.branch === "detached"))],
		["Locked", names(chosen.filter((wt) => wt.locked))],
		["Used by a program", chosen.filter((wt) => wt.use.programs.length).map((wt) => `${path.basename(wt.dir)} (${wt.use.programs.join(", ")})`).join(", ")],
	];
	return [...lines.filter(([, what]) => what).map(([label, what]) => `${label}: ${what}.`), CANT_UNDO].join("\n");
}

// Removes a worktree that is still as it was checked, with its branch.
// Resolves { kept } with why it stays, or { note } with what stays of it.
async function removeChecked(main, wt) {
	const now = (await worktreesWithActivity(main)).find((w) => w.dir === wt.dir);
	if (!now) return { kept: "already removed" };
	if (now.branch !== wt.branch || now.head !== wt.head) return { kept: "its commits changed since it was checked" };
	if (now.locked && !wt.locked) return { kept: "locked since it was checked" };
	const use = await worktreeUse(wt.dir, await programFolders());
	if (use.changes !== wt.use.changes && use.changes !== "") return { kept: "its files changed since it was checked" };
	const started = use.programs.filter((name) => !wt.use.programs.includes(name));
	if (started.length) return { kept: `${started.join(", ")} started in it since it was checked` };
	const force = now.locked ? ["--force", "--force"] : use.changes === "" ? [] : ["--force"];
	await shared.git(main, ["worktree", "remove", ...force, wt.dir]);
	if (wt.branch === "detached" || wt.verdict.isDefault) return {};
	const still = (await git(main, "rev-parse", "--verify", "--quiet", `refs/heads/${wt.branch}`)) === wt.head;
	if (!still || !(await gitOk(main, "branch", "-D", wt.branch))) return { note: `its branch ${wt.branch} stays` };
	return {};
}

// Worktree and branch names longer than this lose their end in the picker
const SHORT_NAME = 20;
const shorten = (text) => text.slice(0, SHORT_NAME - 1) + "…";
const shortName = (text) => (text.length <= SHORT_NAME ? text : shorten(text));

const byActivity = (a, b) => b.at - a.at;

// A worktree's row, in the picker and on the Clean Up Worktrees page, with
// its names as `name` writes them
function rowText(w, name, { prs, status }) {
	const pr = prs && prs.open.find((p) => p.branch === w.branch);
	return {
		label: name(path.basename(w.dir)),
		description: [name(w.branch), prs && prs.get(w.branch), pr && status && status.get(pr.number), w.at ? ago(w.at) : "no activity"].filter(Boolean).join(" · "),
	};
}

const CLEAN_UP = { iconPath: new vscode.ThemeIcon("checklist"), tooltip: "Clean Up Worktrees…" };
const REMOVE_WORKTREE = { iconPath: new vscode.ThemeIcon("trash"), tooltip: "Remove worktree" };

// The current worktree first, then the main one (git lists it first), then the
// most recently active. Each shows its branch's pull request once gh answers.
// The others have a button that removes them. Below them, each open pull
// request whose branch no worktree has, which opens as the Chrome extension's
// Open in VS Code button does: in a new worktree.
async function pickWorktree(context, current) {
	const list = await worktreesWithActivity(current);
	const rank = (w, i) => (w.dir === current ? 0 : i === 0 ? 1 : 2);
	let sorted = list
		.map((w, i) => ({ ...w, rank: rank(w, i) }))
		.sort((a, b) => a.rank - b.rank || byActivity(a, b));
	const repo = list.length ? list[0].dir : current;
	const qp = vscode.window.createQuickPick();
	qp.placeholder = "Open worktree";
	qp.buttons = [CLEAN_UP];
	// Typing also matches the branch, pull request number and author
	qp.matchOnDescription = true;
	qp.onDidChangeValue(() => draw());
	// Long names are shortened at the end, and shown whole while you type,
	// since typing only matches what's shown
	let shownPrs;
	let status = knownStatus.get(repo) || new Map();
	const draw = (prs = shownPrs) => {
		shownPrs = prs;
		const name = qp.value ? (text) => text : shortName;
		const active = qp.activeItems && qp.activeItems[0];
		const checkedOut = new Set(sorted.map((w) => w.branch));
		const others = ((prs && prs.open) || []).filter((pr) => !checkedOut.has(pr.branch) && pr.url);
		qp.items = [
			...sorted.map((w) => ({
				...rowText(w, name, { prs, status }),
				iconPath: new vscode.ThemeIcon(w.dir === current ? "check" : "worktree"),
				buttons: w.dir === current || w.rank === 1 ? [] : [REMOVE_WORKTREE],
				dir: w.dir,
			})),
			...(others.length ? [{ label: "Pull requests with no worktree", kind: vscode.QuickPickItemKind.Separator }] : []),
			...others.map((pr) => ({
				label: name(`#${pr.number} ${pr.title}`),
				description: [`PR #${pr.number}`, name(pr.branch), pr.author && `by ${pr.author}`, status.get(pr.number)].filter(Boolean).join(" · "),
				iconPath: new vscode.ThemeIcon("git-pull-request"),
				url: pr.url,
			})),
		];
		// Redrawing keeps the row you were on
		if (active) qp.activeItems = qp.items.filter((i) => (i.dir || i.url) === (active.dir || active.url));
	};
	draw(knownPullRequests.get(repo));
	let open = true;
	const answered = pullRequests(repo).then((prs) => {
		knownPullRequests.set(repo, prs);
		if (open) draw(prs);
		return prs;
	});
	pullRequestStatus(repo).then((answer) => {
		knownStatus.set(repo, answer);
		status = answer;
		if (open) draw();
	});
	// The confirmation hides the picker, so it's shown again after
	let removing = false;
	qp.onDidTriggerItemButton(async ({ item }) => {
		removing = true;
		qp.busy = true;
		if (await removeWorktree(repo, item.dir, await answered)) {
			pruneStorage();
			sorted = sorted.filter((w) => w.dir !== item.dir);
			draw(knownPullRequests.get(repo));
		}
		removing = false;
		if (!open) return;
		qp.busy = false;
		qp.show();
	});
	const it = await new Promise((resolve) => {
		qp.onDidAccept(() => resolve(qp.selectedItems[0]));
		qp.onDidTriggerButton(() => resolve({ cleanUp: true }));
		qp.onDidHide(() => !removing && resolve(undefined));
		qp.show();
	});
	open = false;
	qp.dispose();
	if (it && it.cleanUp) return cleanUpWorktrees(context);
	if (it && it.url) return openPullRequest(context, it.url);
	if (!it || it.dir === current) return;
	await openInWindow(it.dir);
}

// Closes every tab showing the file, whichever tab is active by then.
function closeTabs(uri) {
	const tabs = vscode.window.tabGroups.all
		.flatMap((g) => g.tabs)
		.filter((t) => t.input && t.input.uri && t.input.uri.fsPath === uri.fsPath);
	return vscode.window.tabGroups.close(tabs);
}

// File that a "Reopen in That Worktree" answer should open once the window has
// switched worktree.
const PENDING_KEY = "pendingFile";

// Asks, before going on, when an editor shows a file from a worktree other than
// the one this window has open, or from another git project: open it there (the
// window switches and opens the file), open it here, or cancel (the tab
// closes). Files outside any git project open without asking.
async function worktreeGuard(context, current) {
	const pending = context.globalState.get(PENDING_KEY);
	if (pending) {
		await context.globalState.update(PENDING_KEY, undefined);
		if (pending.startsWith(current + path.sep)) await vscode.window.showTextDocument(vscode.Uri.file(pending));
	}
	const dirs = (await worktrees(current)).map((w) => w.dir);
	// A linked worktree can sit inside the main one, so the longest match wins.
	const owner = (file) =>
		dirs.filter((d) => file === d || file.startsWith(d + path.sep)).sort((a, b) => b.length - a.length)[0];
	const kept = new Set();
	const check = async (editor) => {
		const uri = editor && editor.document.uri;
		if (!uri || uri.scheme !== "file" || kept.has(uri.fsPath)) return;
		let dir = owner(uri.fsPath);
		let kind = "worktree";
		let name = dir && path.basename(dir);
		if (!dir) {
			const fileDir = path.dirname(uri.fsPath);
			dir = await git(fileDir, "rev-parse", "--show-toplevel");
			kind = "project";
			// A linked worktree goes by its project's name.
			const main = path.dirname(await git(fileDir, "rev-parse", "--path-format=absolute", "--git-common-dir"));
			name = path.basename(main);
		}
		if (!dir || dir === current) return;
		const there = `Open in That ${kind === "project" ? "Project" : "Worktree"}`;
		const here = "Open Here";
		// A modal message adds its own Cancel, which answers undefined.
		const answer = await choose(vscode, `Open ${path.basename(uri.fsPath)} in ${kind} "${name}"?`, `It belongs to that ${kind}, and this window is on "${path.basename(current)}".`, there, here);
		if (answer === here) return kept.add(uri.fsPath);
		if (answer !== there) return closeTabs(uri);
		await context.globalState.update(PENDING_KEY, uri.fsPath);
		if (kind === "project") await addToCache(context, dir);
		await closeTabs(uri);
		await openInWindow(dir);
	};
	context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(check));
	check(vscode.window.activeTextEditor);
}

function worktreeButton(context) {
	const folder = (vscode.workspace.workspaceFolders || [])[0];
	const current = folder && folder.uri.scheme === "file" && fs.existsSync(path.join(folder.uri.fsPath, ".git")) ? folder.uri.fsPath : undefined;
	context.subscriptions.push(
		vscode.commands.registerCommand("openProject.pickWorktree", () =>
			current ? pickWorktree(context, current) : vscode.window.showInformationMessage("This window's folder isn't a git repository, so it has no worktrees."),
		),
	);
	if (!current) return;
	const item = vscode.window.createStatusBarItem("openProject.worktree", vscode.StatusBarAlignment.Left, 10001);
	item.name = "Worktree";
	item.text = `$(worktree) ${path.basename(current)}`;
	item.tooltip = "Open another worktree of this repository";
	item.command = "openProject.pickWorktree";
	item.show();
	context.subscriptions.push(item);
	worktreeGuard(context, current);
}

// Pull request that a folder switch should open once the new folder's window
// has started, as { url, dir }.
const PENDING_PR_KEY = "pendingPullRequest";
// Where Pull Requests fetches a merged pull request's commits, by its number,
// and the folder its worktree at that last commit is made in
const mergedRef = (number) => `refs/pull-requests/merged/${number}`;
const MERGED_FOLDER = /^pr-(\d+)-merged$/;

// The pull request's overview page; a window arriving on its worktree has
// already shown the This Pull Request side bar, first thing in activate().
async function showPullRequest(url) {
	const number = Number((url.match(/\/pull\/(\d+)/) || [])[1]);
	if (number) await vscode.commands.executeCommand("pullRequests.openOverview", { number });
}

// The main checkout of each known project whose GitHub remote is owner/repo.
async function clonesOf(context, owner, repo) {
	const wanted = `${owner}/${repo}`.toLowerCase();
	const folders = (vscode.workspace.workspaceFolders || [])
		.filter((f) => f.uri.scheme === "file")
		.map((f) => f.uri.fsPath);
	const mains = new Set();
	for (const dir of [...folders, ...cached(context)]) {
		const remote = parseRemote(await git(dir, "remote", "get-url", "origin"));
		if (!remote || `${remote.owner}/${remote.repo}`.toLowerCase() !== wanted) continue;
		mains.add(path.dirname(await git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir")));
	}
	return [...mains];
}

// A pull request's worktree made or updated where the window closing can't
// stop it. Two windows opening the same one share the work
const worktreeJob = (context, job, params, number) =>
	jobsOf(context).run({ module: require.resolve("./worktree-jobs"), job, params, label: `Opening #${number} in its worktree`, lane: `worktree:${params.main}:${number}`, repo: params.main, join: true });

// Opens a GitHub pull request link from the browser: finds your clone of the
// repository and the worktree that has the pull request's branch checked out,
// creating one in <repo>.worktrees/ if none has, switches this window to it if
// needed, then shows the pull request's changes.
// A notification shows from the start, as finding the clone, asking gh for
// the branch and making the worktree take seconds before the window reloads.
// With `merged`, a merged pull request opens at its last commit instead, in a
// worktree with no branch, pr-<number>-merged, as its branch may be gone.
async function openPullRequest(context, url, merged = false) {
	const m = url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
	if (!m) return vscode.window.showErrorMessage(`Not a GitHub pull request link: ${url}`);
	return vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: `Opening #${m[3]} in its worktree` },
		(progress) => openPullRequestFrom(context, m, progress, merged),
	);
}

async function openPullRequestFrom(context, m, progress, merged) {
	const [link, owner, repo, number] = m;
	const mains = await clonesOf(context, owner, repo);
	if (!mains.length)
		return vscode.window.showErrorMessage(
			`No clone of ${owner}/${repo} found. Open it once with Open Project, then try again.`,
		);
	const pr = merged
		? undefined
		: await new Promise((resolve) =>
				execFile(
					"gh",
					["pr", "view", number, "--repo", `${owner}/${repo}`, "--json", "number,headRefName,isCrossRepository,headRepositoryOwner"],
					(err, out) => {
						try {
							resolve(err ? undefined : JSON.parse(out));
						} catch {
							resolve(undefined);
						}
					},
				),
			);
	const branch = pr && pr.headRefName ? localBranch(pr) : "";
	if (!branch && !merged)
		return vscode.window.showErrorMessage(`Could not read the branch of ${owner}/${repo}#${number} with gh.`);
	// With more than one clone of the repository, you pick which.
	let main = mains[0];
	if (mains.length > 1) {
		const it = await vscode.window.showQuickPick(
			mains.map((d) => ({ label: path.basename(d), description: d, dir: d })),
			{ placeHolder: `Open ${owner}/${repo}#${number} from` },
		);
		if (!it) return;
		main = it.dir;
	}
	if (merged) return openMergedPullRequest(context, main, m, progress);
	if (pr.isCrossRepository) return openForkPullRequest(context, main, m, branch, progress);
	const onBranch = (await worktrees(main)).find((w) => w.branch === branch);
	let dir = onBranch && onBranch.dir;
	if (!dir) {
		dir = path.join(`${main}.worktrees`, branch.replace(/\//g, "-"));
		progress.report({ message: `creating a worktree for ${branch}` });
	}
	// The GitHub Pull Requests extension finds a branch's pull request only
	// through its tracking branch, so a branch without one gets origin's
	if (!onBranch || !(await git(dir, "rev-parse", "--abbrev-ref", `${branch}@{upstream}`))) {
		try {
			await worktreeJob(context, "openBranch", { main, dir, branch, make: !onBranch }, number);
		} catch (err) {
			return vscode.window.showErrorMessage(`Could not create the worktree: ${err.message}`);
		}
	}
	return openWorktreeWindow(context, { dir, branch, link, number }, progress);
}

// A fork's pull request, fetched by its number into pr-<number>-from-<owner>,
// in that branch's worktree, made when none has it. Opening it again brings
// the branch up to the pull request's last commit: forward when it only moves
// forward, and onto the rewritten history when the branch still stands where
// it was last brought (branch.<name>.github-pr-head). A branch with commits of
// your own is never moved, and a warning says it is left on the old commits.
// The GitHub Pull Requests extension finds its pull request through
// branch.<name>.github-pr-owner-number, as its own checkout sets it.
async function openForkPullRequest(context, main, [link, owner, repo, number], branch, progress) {
	const onBranch = (await worktrees(main)).find((w) => w.branch === branch);
	let dir = onBranch && onBranch.dir;
	progress.report({ message: dir ? `updating ${branch}` : `creating a worktree for ${branch}` });
	let left;
	try {
		({ dir, left } = await worktreeJob(context, "openFork", { main, branch, owner, repo, number }, number));
	} catch (err) {
		return vscode.window.showErrorMessage(`Could not create the worktree: ${err.message}`);
	}
	if (left) vscode.window.showWarningMessage(leftText({ branch, number, left }));
	return openWorktreeWindow(context, { dir, branch, link, number }, progress);
}

// A merged pull request's worktree at its last commit, fetched by its number
// when this clone lacks it, made with no branch, then opened
async function openMergedPullRequest(context, main, [link, , , number], progress) {
	const dir = path.join(`${main}.worktrees`, `pr-${number}-merged`);
	if (!(await worktrees(main)).some((w) => w.dir === dir)) {
		progress.report({ message: `creating a worktree for #${number} as it was merged` });
		try {
			await worktreeJob(context, "openMerged", { main, dir, number, ref: mergedRef(number) }, number);
		} catch (err) {
			return vscode.window.showErrorMessage(`Could not create the worktree: ${err.message}`);
		}
	}
	return openWorktreeWindow(context, { dir, branch: "HEAD", link, number, merged: true }, progress);
}

// The worktree opened in this window, which reloads into it, unless it's
// already this window's folder
async function openWorktreeWindow(context, { dir, branch, link, number, merged }, progress) {
	const folder = (vscode.workspace.workspaceFolders || [])[0];
	const current = folder && folder.uri.fsPath;
	if (dir === current && merged) return vscode.commands.executeCommand("pullRequests.showMerged", { number: Number(number) });
	if (dir === current) return showPullRequest(link);
	await context.globalState.update(PENDING_PR_KEY, { url: link, dir });
	// The Pull Requests extension saves what the new window's first frame
	// draws; without it the window opens all the same
	progress.report({ message: "saving its files for the new window" });
	await (async () => vscode.commands.executeCommand("pullRequests.prepareWindow", { dir, branch, url: link, number: Number(number), merged }))().catch(() => {});
	// Layout Modes replays the last side bar view as a window opens; it's told
	// to replay This Pull Request, so the two don't race in the new window
	await (async () => vscode.commands.executeCommand("layoutModes.rememberView", "workbench.view.extension.thisPullRequest", dir))().catch(() => {});
	progress.report({ message: "reloading the window" });
	await openInWindow(dir);
}

// The link of the pull request a GitHub Pull Requests tree item stands for
function pullRequestLink(item) {
	const model = (item && item.pullRequestModel) || item || {};
	return model.html_url || (model.item && model.item.html_url);
}

// The file on disk a GitHub Pull Requests file row stands for, in the folder
// of this window that holds it, or the reason there is none; a deleted file's
// path still comes back when it may be gone
async function pullRequestFile(item, mayBeGone) {
	// A row of This Pull Request's Files, { kind: "file", file: { path } } or
	// { kind: "folder", path }, is always this window's branch's
	const name = (item && item.changeModel && item.changeModel.fileName) || (item && item.kind === "file" && item.file.path) || (item && item.kind === "folder" && item.path);
	if (!name) return { error: "No pull request file was selected." };
	const pr = item.pullRequest || {};
	const head = pr.head && pr.head.ref;
	for (const folder of vscode.workspace.workspaceFolders || []) {
		if (folder.uri.scheme !== "file") continue;
		const root = await git(folder.uri.fsPath, "rev-parse", "--show-toplevel");
		if (!root) continue;
		const file = path.join(root, name);
		const branch = await git(root, "branch", "--show-current");
		if (head && branch && branch !== head)
			return { error: `${name} is on pull request #${pr.number}'s branch ${head}, which isn't checked out in this window.` };
		if (!mayBeGone && !fs.existsSync(file))
			return { error: `${name} isn't in this worktree, as the pull request deletes it.` };
		return { file, root };
	}
	return { error: `${name} isn't in any folder open in this window.` };
}

// A pull request file row's file, shown in Finder or the Explorer view
async function revealPullRequestFile(item, command) {
	const { file, error } = await pullRequestFile(item);
	if (error) return vscode.window.showErrorMessage(error);
	await vscode.commands.executeCommand(command, vscode.Uri.file(file));
}

// A pull request file row's path, absolute or from its worktree's top,
// copied
async function copyPullRequestFilePath(item, relative) {
	const { file, root, error } = await pullRequestFile(item, true);
	if (error) return vscode.window.showErrorMessage(error);
	const copied = relative ? path.relative(root, file) : file;
	await vscode.env.clipboard.writeText(copied);
	vscode.window.setStatusBarMessage("Copied " + copied, 3000);
}

// A pull request file row's file itself, or a file on disk given by its
// address, copied as Finder's Copy does, so it pastes as a file into Finder or
// Slack
async function copyPullRequestFile(item) {
	const { file, error } = item && item.scheme === "file" ? { file: item.fsPath } : await pullRequestFile(item);
	if (error) return vscode.window.showErrorMessage(error);
	if (process.platform !== "darwin") return vscode.window.showErrorMessage("Copy File copies a file as Finder does, which only works on macOS. Copy Path copies where it is.");
	const script = ["-e", "on run argv", "-e", "set the clipboard to (POSIX file (item 1 of argv))", "-e", "end run"];
	const failed = await new Promise((resolve) => execFile("osascript", [...script, file], (err) => resolve(err)));
	if (failed) return vscode.window.showErrorMessage(`Couldn't copy ${path.basename(file)}: ${failed.message}`);
	vscode.window.setStatusBarMessage("Copied " + path.basename(file), 3000);
}

// The name of a file, from a pull request file row, the file a menu was
// opened on, or the active editor's, copied
async function copyFileName(target) {
	const editor = vscode.window.activeTextEditor;
	const uri = target && typeof target.path === "string" ? target : editor && editor.document.uri;
	const fromRow = target && ((target.changeModel && target.changeModel.fileName) || (target.kind === "file" && target.file.path));
	const name = path.posix.basename(fromRow || (uri && uri.path) || "");
	if (!name) return vscode.window.showErrorMessage("No file was selected.");
	await vscode.env.clipboard.writeText(name);
	vscode.window.setStatusBarMessage("Copied " + name, 3000);
}

const workspaceStorageOf = (context) =>
	context.globalStorageUri && context.globalStorageUri.fsPath ? path.join(path.dirname(path.dirname(context.globalStorageUri.fsPath)), "workspaceStorage") : path.join(os.homedir(), "Library", "Application Support", "Code", "User", "workspaceStorage");

async function activate(context) {
	pruneStorageDaily(context);
	// A window opened on a pull request's worktree shows the This Pull Request
	// side bar before anything else here runs, so the Explorer VS Code starts
	// a new folder with shows as briefly as can be
	const pending = context.globalState.get(PENDING_PR_KEY);
	const here = (vscode.workspace.workspaceFolders || [])[0];
	const arrived = pending && here && here.uri.fsPath === pending.dir;
	if (arrived) vscode.commands.executeCommand("workbench.view.extension.thisPullRequest");
	context.subscriptions.push(
		vscode.commands.registerCommand("openProject.pick", () => pick(context)),
		vscode.commands.registerCommand("openProject.cleanMergedWorktrees", () => cleanMergedWorktrees()),
		vscode.commands.registerCommand("openProject.cleanUpWorktrees", () => cleanUpWorktrees(context)),
	);
	// vscode://justinkek.open-project/pr?url=<pull request link>, from the
	// "Open in VS Code" button the Chrome extension adds to pull request pages
	context.subscriptions.push(
		vscode.window.registerUriHandler({
			handleUri(uri) {
				const url = new URLSearchParams(uri.query).get("url");
				if (uri.path === "/pr" && url) openPullRequest(context, url);
			},
		}),
	);
	// The same, from a pull request's right-click menu in the GitHub Pull
	// Requests extension's list, which passes its tree item
	context.subscriptions.push(
		vscode.commands.registerCommand("openProject.openPullRequest", (item) => {
			const url = pullRequestLink(item);
			if (!url) return vscode.window.showErrorMessage("No pull request was selected.");
			return openPullRequest(context, url, !!(item && item.merged));
		}),
		// Its link, copied, from the same menu
		vscode.commands.registerCommand("openProject.copyPullRequestLink", async (item) => {
			const url = pullRequestLink(item);
			if (!url) return vscode.window.showErrorMessage("No pull request was selected.");
			await vscode.env.clipboard.writeText(url);
			vscode.window.setStatusBarMessage("Copied " + url, 3000);
		}),
		// A file row's file, from its right-click menu
		vscode.commands.registerCommand("openProject.revealPullRequestFileInOS", (item) =>
			revealPullRequestFile(item, "revealFileInOS"),
		),
		vscode.commands.registerCommand("openProject.revealPullRequestFileInExplorer", (item) =>
			revealPullRequestFile(item, "revealInExplorer"),
		),
		vscode.commands.registerCommand("openProject.copyPullRequestFile", (item) => copyPullRequestFile(item)),
		vscode.commands.registerCommand("openProject.copyPullRequestFilePath", (item) => copyPullRequestFilePath(item, false)),
		vscode.commands.registerCommand("openProject.copyPullRequestFileRelativePath", (item) =>
			copyPullRequestFilePath(item, true),
		),
		vscode.commands.registerCommand("openProject.copyFileName", (target) => copyFileName(target)),
	);
	if (arrived) {
		await context.globalState.update(PENDING_PR_KEY, undefined);
		showPullRequest(pending.url);
	}
	worktreeButton(context);
	// Only a window that isn't under test looks at the disk
	const where = () => ({
		storage: workspaceStorageOf(context),
		repositories: pathSetting(vscode, "repositoriesFolder"),
		agentWorktrees: String(setting(vscode, "agentWorktreesFolder") || "").trim(),
		cachesFile: pathSetting(vscode, "clearableCachesFile"),
		diskUsage: pathSetting(vscode, "diskUsageScript"),
	});
	const disk = diskItem(vscode, { run: runQuietly, fs, home: os.homedir(), live: context.extensionMode === INSTALLED || context.extensionMode === DEVELOPMENT, prune: () => pruneStorageAsked(disk), where });
	context.subscriptions.push(
		disk,
		vscode.commands.registerCommand("openProject.pruneStorage", () => pruneStorageAsked(disk)),
		vscode.commands.registerCommand("openProject.diskSpace", () => disk.show()),
		vscode.commands.registerCommand("openProject.clearCaches", () => disk.clearCaches()),
	);
	watchJobs(vscode, context, jobsOf(context));
	for (const folder of vscode.workspace.workspaceFolders || []) {
		if (folder.uri.scheme === "file" && isRepo(folder.uri.fsPath)) await addToCache(context, folder.uri.fsPath);
	}
	if (here && here.uri.scheme === "file") await rememberWorktree(context, here.uri.fsPath);
}

module.exports = { activate };
