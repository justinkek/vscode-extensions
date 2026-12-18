// A file as you viewed it with what main has changed since put in, for the
// old side of its diff, so only the pull request's own changes show. Merged
// by line, then by word where lines clash, and where words clash too, line by
// line against the pull request's head. Every byte is read as one Latin-1
// character, so a file in any encoding comes back as it was. Done in a thread
// of its own, as a big file takes a second or more.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Worker, parentPort, workerData } = require("worker_threads");
const { pairLines } = require("../better-git/map-line");

// The biggest side of a diff the Files view can read, so a bigger file has
// no diff to merge for
const MAX_BYTES = 64 * 1024 * 1024;
// How many files are merged at once
const AT_ONCE = 4;
// Put at each copy's end, so a last line with no line end isn't given one
const END = "\x01end\n";

// Words with the spaces after them, marks, spaces and line ends, which
// joined give the text back
const wordsOf = (text) => text.match(/[\w\x80-\xff]+[ \t]*|\r?\n|[ \t]+|[^\w\s\x80-\xff][ \t]*|\s/g) || [];
const linesOf = (text) => text.match(/[^\n]*\n|[^\n]+/g) || [];

// git with its output as bytes; code is how it exited, or -1 when it didn't
function runGit(dir, args, env) {
	return new Promise((resolve) =>
		require("child_process").execFile("git", ["-C", dir, ...args], { encoding: "buffer", maxBuffer: 4 * MAX_BYTES, env: env && { ...process.env, ...env } }, (err, out) =>
			resolve({ code: !err ? 0 : typeof err.code === "number" ? err.code : -1, out: Buffer.isBuffer(out) ? out : Buffer.from(out || "") }),
		),
	);
}

// What git keeps at each of these paths of a commit: { path: { mode, blob } };
// nothing when git can't say
async function entriesAt(dir, ref, paths) {
	const found = new Map();
	for (let i = 0; i < paths.length; i += 500) {
		const { code, out } = await runGit(dir, ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", ref, "--", ...paths.slice(i, i + 500)]);
		if (code) return undefined;
		for (const entry of out.toString().split("\0").filter(Boolean)) {
			const tab = entry.indexOf("\t");
			const [mode, , blob] = entry.slice(0, tab).split(" ");
			found.set(entry.slice(tab + 1), { mode, blob });
		}
	}
	return found;
}

// The path a file at the pull request's head has in each copy, undefined
// where it isn't there. `moves` gives the files moved between two copies,
// { from, to } as maps each way; `at` gives what's at each copy's paths.
function pathsOf(file, moves, at) {
	const there = (copy, name) => (name !== undefined && at[copy].has(name) ? name : undefined);
	const back = (move, copy, name) => name && (there(copy, moves[move].from.get(name)) || there(copy, name));
	const on = (move, copy, name) => name && (there(copy, moves[move].to.get(name)) || there(copy, name));
	let viewed = back("viewedToHead", "viewed", file);
	let main = back("mainToHead", "main", file);
	const base = back("baseToViewed", "base", viewed) || back("baseToMain", "base", main);
	// A copy changed too much for git to see it moved, followed from the base
	main = main || on("baseToMain", "main", base);
	viewed = viewed || on("baseToViewed", "viewed", base);
	return { viewed, base, main, head: there("head", file) };
}

const startsWith = (words, part) => part.every((word, i) => words[i] === word);
const endsWith = (words, part) => part.length <= words.length && startsWith(words.slice(words.length - part.length), part);

// The words one side put in somewhere among base's, and nothing else
// changed; nothing when it did more than that
function putIn(words, base) {
	const added = words.length - base.length;
	if (added <= 0) return undefined;
	let i = 0;
	while (i < base.length && words[i] === base[i]) i++;
	return endsWith(words, base.slice(i)) ? words.slice(i, i + added) : undefined;
}

// A place where git says the two sides clash, though one side only put words
// in next to the ones the other changed, or among ones it took out: both
// sides' changes. Nothing when they truly clash.
function bothSides(viewed, base, main) {
	if (!base.length) return undefined;
	for (const [one, other] of [
		[viewed, main],
		[main, viewed],
	]) {
		// Both put words in at the same place, so which comes first isn't known
		const after = startsWith(one, base) && !startsWith(other, base);
		const before = endsWith(one, base) && !endsWith(other, base);
		if (after) return [...other, ...one.slice(base.length)];
		if (before) return [...one.slice(0, one.length - base.length), ...other];
		const added = !other.length && putIn(one, base);
		if (added) return added;
	}
	return undefined;
}

// Merged text compared with the pull request's head: a line only the head
// has that main brought in is put in, and one the head lacks that main took
// out is left out, so neither shows as the pull request's change
function byLine({ merged, base, main, head }) {
	const [a, b, m, h] = [merged, base, main, head].map(linesOf);
	const kept = pairLines(a, h);
	const fromMain = pairLines(m, h);
	const inBase = pairLines(b, m);
	const stillInMain = new Set(inBase.filter(Boolean));
	const baseLine = pairLines(b, a);
	const broughtIn = (j) => fromMain[j] && !inBase[fromMain[j] - 1];
	const takenOut = (i) => baseLine[i] && !stillInMain.has(baseLine[i]);
	const lines = [];
	let i = 0;
	// The lines between two kept ones: the merged ones first, then main's
	let brought = [];
	const upTo = (end) => {
		for (; i < end; i++) if (!takenOut(i)) lines.push(a[i]);
		lines.push(...brought);
		brought = [];
	};
	for (let j = 0; j < h.length; j++) {
		if (kept[j]) {
			upTo(kept[j] - 1);
			lines.push(a[i++]);
		} else if (broughtIn(j)) brought.push(h[j]);
	}
	upTo(a.length);
	return lines.join("");
}

// Texts merged by `git merge-file`, as pieces in order: a string both sides
// agree on, or a place they clash, [viewed, base, main]; nothing when it fails
async function pieces(dir, folder, texts) {
	let size = 60;
	while (texts.some((text) => ["<", "|", "=", ">"].some((mark) => text.includes(mark.repeat(size))))) size *= 2;
	const files = ["viewed", "base", "main"].map((name) => path.join(folder, name));
	await Promise.all(files.map((file, i) => fs.promises.writeFile(file, texts[i], "latin1")));
	// git exits with how many places clash, and 128 or more when it failed
	const { code, out } = await runGit(dir, ["merge-file", "-p", "-q", "--diff3", `--marker-size=${size}`, "-L", "", "-L", "", "-L", "", ...files]);
	if (code < 0 || code > 127) return undefined;
	const text = out.toString("latin1");
	if (!code) return [text];
	const found = [];
	const marker = new RegExp(`^([<|=>])\\1{${size - 1}}[^\\n]*\\n`, "gm");
	let from = 0;
	let sides;
	for (let match = marker.exec(text); match; match = marker.exec(text)) {
		const part = text.slice(from, match.index);
		from = marker.lastIndex;
		if (match[1] === "<") {
			found.push(part);
			sides = [];
			continue;
		}
		sides.push(part);
		if (match[1] === ">") found.push(sides);
	}
	found.push(text.slice(from));
	return found;
}

// The places that clash merged by word, in one run of git: for each, { text,
// clashes }, where a clash keeps the viewed words
async function byWord(dir, folder, places) {
	const kept = places.map(([viewed]) => ({ text: viewed, clashes: true }));
	if (!places.length) return kept;
	// One word a line, quoted, with a line of its own after each place
	const quoted = [0, 1, 2].map((side) => places.map((sides, i) => [...wordsOf(sides[side]).map((word) => JSON.stringify(word)), `place ${i}\n`].join("\n")).join(""));
	const found = await pieces(dir, folder, quoted);
	if (!found) return kept;
	const linesIn = (text) => text.split("\n").filter(Boolean);
	const wordsIn = (text) => linesIn(text).map((word) => JSON.parse(word));
	const merged = [];
	let words = [];
	let clashes = false;
	for (const piece of found) {
		if (typeof piece === "string") {
			for (const line of linesIn(piece)) {
				if (line[0] === '"') {
					words.push(JSON.parse(line));
					continue;
				}
				merged.push({ text: words.join(""), clashes });
				words = [];
				clashes = false;
			}
			continue;
		}
		// A clash that runs from one place into the next can't be told apart
		if (piece.some((text) => linesIn(text).some((line) => line[0] !== '"'))) return kept;
		const sides = piece.map(wordsIn);
		const both = bothSides(...sides);
		if (!both) clashes = true;
		for (const word of both || sides[0]) words.push(word);
	}
	return merged.length === places.length ? merged : kept;
}

// Whole texts merged: { text, clashes }, or nothing when git can't
async function mergeTexts(dir, folder, { viewed, base, main, head }) {
	// Both sides added it: the lines they share stand for a base
	let shared = base;
	if (shared === undefined) {
		const lines = linesOf(viewed);
		shared = pairLines(linesOf(main), lines)
			.map((pair, i) => (pair ? lines[i] : ""))
			.join("");
	}
	const found = await pieces(
		dir,
		folder,
		[viewed, shared, main].map((text) => text + END),
	);
	if (!found) return undefined;
	const places = await byWord(dir, folder, found.filter((piece) => typeof piece !== "string"));
	const clashes = places.some((place) => place.clashes);
	const text = found.map((piece) => (typeof piece === "string" ? piece : places.shift().text)).join("");
	if (!text.endsWith(END)) return undefined;
	const whole = text.slice(0, -END.length);
	return { text: clashes ? byLine({ merged: whole, base: shared, main, head }) : whole, clashes };
}

// One file's copies, as blobs, merged: { blob, clashes }, or nothing when a
// copy is binary or too big. A copy that isn't there is left out; only base
// and head may be.
async function mergeOne(dir, blobs) {
	const texts = {};
	for (const [name, blob] of Object.entries(blobs)) {
		if (!blob) continue;
		if (Number((await runGit(dir, ["cat-file", "-s", blob])).out.toString()) > MAX_BYTES) return undefined;
		const { code, out } = await runGit(dir, ["cat-file", "blob", blob]);
		if (code || out.includes(0)) return undefined;
		texts[name] = out.toString("latin1");
	}
	const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), "viewed-copy-"));
	try {
		const merged = await mergeTexts(dir, folder, { head: "", ...texts });
		if (!merged) return undefined;
		const copy = path.join(folder, "copy");
		await fs.promises.writeFile(copy, merged.text, "latin1");
		const { code, out } = await runGit(dir, ["hash-object", "-w", "--no-filters", copy]);
		return code ? undefined : { blob: out.toString().trim(), clashes: merged.clashes };
	} finally {
		await fs.promises.rm(folder, { recursive: true, force: true });
	}
}

// Every file's copies merged, in order
async function mergeAll(dir, files) {
	const merged = files.map(() => undefined);
	let next = 0;
	const some = async () => {
		while (next < files.length) {
			const i = next++;
			merged[i] = await mergeOne(dir, files[i]).catch(() => undefined);
		}
	};
	await Promise.all(Array.from({ length: AT_ONCE }, some));
	return merged;
}

// mergeAll in a thread of its own, or here when one can't be started
function mergeCopies(dir, files) {
	if (!files.length) return Promise.resolve([]);
	return new Promise((resolve, reject) => {
		const thread = new Worker(__filename, { workerData: { mergeCopies: { dir, files } } });
		thread.once("message", resolve);
		thread.once("error", reject);
		thread.once("exit", () => reject(new Error("the merge stopped")));
	}).catch(() => mergeAll(dir, files));
}

// A git tree of just these files, [[path, { mode, blob }]], for a diff to
// read from. Its index is a file of its own, so the worktree's is left as it
// is.
async function treeOf(dir, files) {
	const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), "viewed-copy-"));
	try {
		const env = { GIT_INDEX_FILE: path.join(folder, "index") };
		for (const [file, { mode, blob }] of files) if ((await runGit(dir, ["update-index", "--add", "--cacheinfo", `${mode},${blob},${file}`], env)).code) return undefined;
		const tree = await runGit(dir, ["write-tree"], env);
		return tree.code ? undefined : tree.out.toString().trim();
	} finally {
		await fs.promises.rm(folder, { recursive: true, force: true });
	}
}

if (workerData && workerData.mergeCopies) mergeAll(workerData.mergeCopies.dir, workerData.mergeCopies.files).then((merged) => parentPort.postMessage(merged));

module.exports = { entriesAt, pathsOf, mergeCopies, treeOf };
