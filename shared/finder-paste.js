// Files copied in Finder, pasted into a terminal as the paths of copies kept
// where a sandboxed agent may read them. Finder puts the files' locations and
// an icon picture on the clipboard, so without this the terminal program reads
// the icon.
const fsp = require("fs").promises;
const os = require("os");
const path = require("path");

const KEEP_DAYS = 7;
// The file under the paste folder that says which copy each pasted file has
const INDEX = "kept.json";

// What the clipboard holds, read with JavaScript for Automation:
// { files: [paths], image: whether it holds a picture }
const PROBE = `ObjC.import("AppKit");
const pb = $.NSPasteboard.generalPasteboard;
const urls = pb.readObjectsForClassesOptions($([$.NSURL]), $({ NSPasteboardURLReadingFileURLsOnlyKey: true }));
const files = [];
if (urls) for (let i = 0; i < urls.count; i++) files.push(urls.objectAtIndex(i).path.js);
const types = ObjC.deepUnwrap(pb.types) || [];
JSON.stringify({ files, image: types.some((t) => /png|tiff|jpeg/i.test(t)) });`;

function readClipboard(execFile) {
	return new Promise((resolve) => {
		execFile("osascript", ["-l", "JavaScript", "-e", PROBE], (err, out) => {
			if (err) return resolve({ files: [], image: false });
			try {
				const parsed = JSON.parse(String(out).trim());
				resolve({ files: Array.isArray(parsed.files) ? parsed.files : [], image: !!parsed.image });
			} catch {
				resolve({ files: [], image: false });
			}
		});
	});
}

function pasteRoot(home = os.homedir()) {
	return path.join(home, ".local", "state", "terminal-paste");
}

// Paste folders older than KEEP_DAYS, removed
async function removeOld(root, now) {
	let names = [];
	try {
		names = await fsp.readdir(root);
	} catch {
		return;
	}
	for (const name of names) {
		if (name === INDEX) continue;
		const dir = path.join(root, name);
		try {
			if (now - (await fsp.stat(dir)).mtimeMs > KEEP_DAYS * 86400000) await fsp.rm(dir, { recursive: true, force: true });
		} catch {}
	}
}

// What a file or folder holds, summed from its entries' sizes and times, so
// one pasted again unchanged reuses its copy: { files, bytes, newest }. A
// folder's own time moves when an entry is added, removed or renamed
async function summary(file) {
	const stat = await fsp.lstat(file);
	const sum = { files: 1, bytes: stat.isFile() ? stat.size : 0, newest: stat.mtimeMs };
	if (!stat.isDirectory()) return sum;
	for (const entry of await fsp.readdir(file)) {
		const inner = await summary(path.join(file, entry));
		sum.files += inner.files;
		sum.bytes += inner.bytes;
		sum.newest = Math.max(sum.newest, inner.newest);
	}
	return sum;
}

const sameSummary = (a, b) => !!a && !!b && a.files === b.files && a.bytes === b.bytes && a.newest === b.newest;

// The copies kept so far: { source path: { summary, target } }
async function readIndex(root) {
	try {
		return JSON.parse(await fsp.readFile(path.join(root, INDEX), "utf8")) || {};
	} catch {
		return {};
	}
}

async function writeIndex(root, index) {
	const file = path.join(root, INDEX);
	const temp = `${file}.${process.pid}.${Date.now()}`;
	await fsp.mkdir(root, { recursive: true });
	await fsp.writeFile(temp, JSON.stringify(index));
	await fsp.rename(temp, file);
}

const exists = (p) =>
	fsp.lstat(p).then(
		() => true,
		() => false,
	);

class Cancelled extends Error {
	constructor() {
		super("Cancelled");
		this.cancelled = true;
	}
}

// One file or folder copied a file at a time, so a cancel stops it between
// files and the bytes copied so far can be shown
async function copyTree(from, to, state) {
	if (state.cancelled) throw new Cancelled();
	const stat = await fsp.lstat(from);
	if (stat.isDirectory()) {
		await fsp.mkdir(to, { recursive: true });
		for (const entry of await fsp.readdir(from)) await copyTree(path.join(from, entry), path.join(to, entry), state);
	} else if (stat.isSymbolicLink()) await fsp.symlink(await fsp.readlink(from), to);
	else {
		await state.copyFile(from, to);
		state.copied += stat.size;
		state.report();
	}
}

// Each file copied into a new folder under the paste root, keeping its name;
// two files of one name go in numbered subfolders. A file pasted before and
// unchanged since reuses its copy. A copy still running after progressAfter
// ms shows its progress through withProgress, and a cancel there removes what
// was copied and rejects with err.cancelled. Returns the copies' paths
async function stage(files, { home, root = pasteRoot(home), now = Date.now(), withProgress, progressAfter = 500, copyFile = fsp.copyFile } = {}) {
	await removeOld(root, now);
	const index = await readIndex(root);
	const plan = [];
	for (const file of files) {
		const sum = await summary(file);
		const kept = index[file];
		const reuse = kept && sameSummary(kept.summary, sum) && (await exists(kept.target));
		plan.push({ file, sum, target: reuse ? kept.target : null });
	}
	const toCopy = plan.filter((p) => !p.target);
	let dir;
	if (toCopy.length) {
		const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
		dir = path.join(root, stamp);
		for (let n = 2; await exists(dir); n++) dir = path.join(root, `${stamp}-${n}`);
		const used = new Set();
		for (const p of toCopy) {
			const name = path.basename(p.file);
			let target = path.join(dir, name);
			for (let n = 2; used.has(target); n++) target = path.join(dir, String(n), name);
			used.add(target);
			p.copyTo = target;
		}
		const total = toCopy.reduce((sum, p) => sum + p.sum.bytes, 0);
		const state = { copied: 0, cancelled: false, copyFile, report() {} };
		const copying = (async () => {
			for (const p of toCopy) {
				await fsp.mkdir(path.dirname(p.copyTo), { recursive: true });
				await copyTree(p.file, p.copyTo, state);
			}
		})();
		const timer =
			withProgress &&
			setTimeout(() => {
				withProgress((progress, token) => {
					if (token) token.onCancellationRequested(() => (state.cancelled = true));
					let shown = 0;
					state.report = () => {
						const percent = total ? Math.floor((state.copied / total) * 100) : 0;
						if (percent <= shown) return;
						progress.report({ increment: percent - shown, message: `${percent}%` });
						shown = percent;
					};
					state.report();
					return copying.catch(() => {});
				});
			}, progressAfter);
		try {
			await copying;
		} catch (err) {
			await fsp.rm(dir, { recursive: true, force: true });
			throw err;
		} finally {
			clearTimeout(timer);
		}
		for (const p of toCopy) p.target = p.copyTo;
	}
	// A reused copy's folder is touched, so the week's clean-up counts from
	// its last paste
	const at = new Date(now);
	const touched = new Set([dir]);
	for (const p of plan) {
		index[p.file] = { summary: p.sum, target: p.target };
		const folder = path.join(root, path.relative(root, p.target).split(path.sep)[0]);
		if (touched.has(folder)) continue;
		touched.add(folder);
		await fsp.utimes(folder, at, at).catch(() => {});
	}
	for (const [source, kept] of Object.entries(index)) if (!(await exists(kept.target))) delete index[source];
	await writeIndex(root, index);
	return plan.map((p) => p.target);
}

// A path quoted for the shell when it has spaces or other special characters
function quotePath(p) {
	return /^[\w@%+=:,./-]+$/.test(p) ? p : "'" + p.replace(/'/g, "'\\''") + "'";
}

// The text a paste of these files types: the copies' quoted paths and a space
async function pastedPaths(files, options) {
	return (await stage(files, options)).map(quotePath).join(" ") + " ";
}

// What withProgress is given: a cancellable note while a long copy runs
function progressIn(vscode) {
	return (task) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Copying the pasted files", cancellable: true }, task);
}

module.exports = { readClipboard, stage, quotePath, pastedPaths, pasteRoot, summary, progressIn, KEEP_DAYS, PROBE };
