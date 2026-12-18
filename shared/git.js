// git for the extensions: one way to run it, and one reading of
// `git worktree list`. child_process is looked up on each run, so a test's
// stand-in for it reaches this file too.
const fs = require("fs");
const path = require("path");

// git -C dir <args>, resolving its output, trimmed unless trim is false. A
// failed run rejects with git's own message, or with quiet resolves "".
function git(dir, args, { quiet = false, trim = true, env, maxBuffer = 16 * 1024 * 1024 } = {}) {
	return new Promise((resolve, reject) =>
		require("child_process").execFile("git", ["-C", dir, ...args], { env: env && { ...process.env, ...env }, maxBuffer }, (err, out, stderr) => {
			if (!err) return resolve(trim ? String(out).trim() : String(out));
			if (quiet) return resolve("");
			reject(new Error(String(stderr || err.message).trim()));
		}),
	);
}

// A path as git lists it without -z: one with an accent, a quote or a tab is
// in quotes, its bytes as \303\251 and the like
const ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
function listedPath(text) {
	if (!/^".*"$/.test(text)) return text;
	const bytes = [];
	for (const [part] of text.slice(1, -1).matchAll(/\\[0-7]{3}|\\.|[^\\]+/g)) {
		if (part[0] !== "\\") bytes.push(...Buffer.from(part));
		else if (part.length === 4) bytes.push(parseInt(part.slice(1), 8));
		else bytes.push(ESCAPES[part[1]] || part.charCodeAt(1));
	}
	return Buffer.from(bytes).toString("utf8");
}

// Of the files between commits from and to adds, those something on disk is
// already in the way of. git refuses to go over an untracked file but goes
// over an ignored one without a word, as a local settings file can be.
async function wouldReplace(dir, from, to) {
	const changed = async (filter) => (await git(dir, ["diff", "--name-only", "--no-renames", `--diff-filter=${filter}`, "-z", from, to], { quiet: true, trim: false })).split("\0").filter(Boolean);
	const added = await changed("A");
	if (!added.length) return [];
	// What's there is git's own when these commits remove it: the file under
	// another case, as macOS finds it, a file where its folder goes, or a
	// folder of files where it goes
	const removed = new Set();
	for (const file of await changed("D")) for (let at = file.toLowerCase(); at !== "."; at = path.posix.dirname(at)) removed.add(at);
	const ours = (file) => {
		for (let at = file.toLowerCase(); at !== "."; at = path.posix.dirname(at)) {
			if (!removed.has(at)) continue;
			try {
				if (at === file.toLowerCase() || !fs.lstatSync(path.join(dir, at)).isDirectory()) return true;
			} catch {}
		}
		return false;
	};
	const taken = (file) => {
		try {
			fs.lstatSync(path.join(dir, file));
			return true;
		} catch (err) {
			// A file where one of its folders goes
			return err.code === "ENOTDIR";
		}
	};
	return added.filter((file) => taken(file) && !ours(file));
}

// Whether git -C dir <args> succeeded
const gitOk = (dir, args) =>
	git(dir, args).then(
		() => true,
		() => false,
	);

// `git worktree list --porcelain` read as [{ dir, branch }], branch undefined
// for a detached worktree
function parseWorktrees(out) {
	const list = [];
	for (const block of String(out).trim().split("\n\n")) {
		const dir = block.match(/^worktree (.+)$/m);
		const branch = block.match(/^branch refs\/heads\/(.+)$/m);
		if (dir) list.push({ dir: dir[1], branch: branch ? branch[1] : undefined });
	}
	return list;
}

// The worktrees of the repository at dir, or [] outside one
const worktrees = (dir) => git(dir, ["worktree", "list", "--porcelain"], { quiet: true }).then(parseWorktrees);

module.exports = { git, gitOk, listedPath, wouldReplace, parseWorktrees, worktrees };
