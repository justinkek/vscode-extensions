// Find in Files in the references view's layout: a search box, the matches
// listed on top and a preview below, in VS Code's floating overlay. Searching runs the ripgrep that ships
// inside VS Code (the same one its own search uses), so results stream in
// without our opening or reading any file.
const { spawn, execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");
const { codicons } = require("./codicons");
const { pageFor } = require("./markdown-preview");
const { onlyText } = require("./clipboard-kinds");
const { TIP_CSS, TIP_SCRIPT } = require("../shared/tooltip");
const { isMarkdownFile } = require("../shared/markdown-file");
const { SEND_GUARD_SCRIPT, answerTo } = require("../shared/send-guard");

// Most matches listed at once; ripgrep stops there, and Show more lists the
// next CAP.
const CAP = 2000;

function rgPath() {
	const name = process.platform === "win32" ? "rg.exe" : "rg";
	const packages = [
		["ripgrep", "bin"],
		["ripgrep-universal", "bin", `${process.platform}-${process.arch}`],
	];
	for (const [pkg, ...inside] of packages) {
		for (const dir of ["node_modules", "node_modules.asar.unpacked"]) {
			const p = path.join(vscode.env.appRoot, dir, "@vscode", pkg, ...inside, name);
			if (fs.existsSync(p)) return p;
		}
	}
}

// Patterns VS Code itself leaves out of search: files.exclude and
// search.exclude entries set to true. .gitignore is read by ripgrep.
function excludes() {
	const globs = [];
	for (const key of ["files.exclude", "search.exclude"]) {
		const [section, name] = key.split(".");
		const map = vscode.workspace.getConfiguration(section).get(name) || {};
		for (const [glob, on] of Object.entries(map)) if (on === true) globs.push(glob);
	}
	return globs;
}

// ripgrep's arguments for a query: case, whole word and regular expression
// toggles, and comma-separated file patterns ("*.groovy, !*Spec.groovy").
// Files are read in path order, so a search cut at the cap always lists the
// same matches.
function rgArgs({ query, matchCase, wholeWord, regex, files }) {
	const args = ["--json", "--hidden", "--no-config", "--max-columns", "1000", "--sort", "path"];
	args.push(matchCase ? "--case-sensitive" : "--ignore-case");
	if (wholeWord) args.push("--word-regexp");
	if (!regex) args.push("--fixed-strings");
	// The last matching glob wins, so the excludes come after your patterns
	// and a pattern like "*.groovy" can't bring back an excluded folder.
	for (const glob of (files || "").split(",").map((g) => g.trim()).filter(Boolean)) args.push("--glob", glob);
	for (const glob of ["**/.git", ...excludes()]) args.push("--glob", `!${glob}`);
	args.push("--regexp", query, ".");
	return args;
}

// ripgrep's positions are bytes in the UTF-8 line; the editor counts UTF-16
// characters.
function charOffset(line, bytes) {
	return Buffer.from(line, "utf8").subarray(0, bytes).toString("utf8").length;
}

function charOffsets(line) {
	if (Buffer.byteLength(line, "utf8") === line.length) return (bytes) => bytes;
	const encoded = Buffer.from(line, "utf8");
	let byte = 0;
	let char = 0;
	return (bytes) => {
		if (bytes < byte) return charOffset(line, bytes);
		char += encoded.subarray(byte, bytes).toString("utf8").length;
		byte = bytes;
		return char;
	};
}

// Runs one search; resolves with up to limit matches as
// { path, line (0-based), text, start, end }, whether there were more, and
// next, the file of the first match left out. cancel() stops ripgrep early.
function runRg(folder, options, limit = CAP) {
	let child;
	const done = new Promise((resolve, reject) => {
		const rg = rgPath();
		if (!rg) return reject(new Error("VS Code's ripgrep was not found"));
		child = spawn(rg, rgArgs(options), { cwd: folder });
		const matches = [];
		let more = false;
		let next;
		let stderr = "";
		const take = (line) => {
			let msg;
			try {
				msg = JSON.parse(line);
			} catch {
				return;
			}
			if (msg.type !== "match" || !msg.data.lines.text) return;
			const text = msg.data.lines.text.replace(/\r?\n$/, "");
			const offset = charOffsets(text);
			for (const sub of msg.data.submatches) {
				if (matches.length >= limit) {
					more = true;
					next = msg.data.path.text.replace(/^\.\//, "");
					child.kill();
					return;
				}
				matches.push({
					path: msg.data.path.text.replace(/^\.\//, ""),
					line: msg.data.line_number - 1,
					text,
					start: offset(sub.start),
					end: offset(sub.end),
				});
			}
		};
		let rest = [];
		child.stdout.on("data", (chunk) => {
			if (more) return;
			let from = 0;
			let at;
			while ((at = chunk.indexOf(10, from)) !== -1) {
				const piece = chunk.subarray(from, at);
				take((rest.length ? Buffer.concat([...rest, piece]) : piece).toString("utf8"));
				rest = [];
				from = at + 1;
				if (more) return;
			}
			if (from < chunk.length) rest.push(chunk.subarray(from));
		});
		child.stderr.on("data", (chunk) => (stderr += chunk));
		child.on("error", reject);
		// ripgrep exits 1 when nothing matched, and 2 on a bad pattern.
		child.on("close", (code) => (code === 2 && !matches.length ? reject(new Error(stderr.trim())) : resolve({ matches, more, next })));
	});
	return { done, cancel: () => child && child.kill() };
}

// Most review comment rows listed for one search
const COMMENT_CAP = 200;

// Every folder's search at once, merged in the workspace's folder order: with
// more than one folder open each match's path starts with its folder's name,
// and uri says where it is. The CAP matches after the first `from`, whether
// there are more, and next, the file the list stops before. ripgrep can't
// start partway, so each folder is searched again from its start.
function runFolders(folders, options, from = 0) {
	const several = folders.length > 1;
	const label = (folder, file) => (several ? `${folderName(folder)}/${file}` : file);
	const runs = folders.map((folder) => ({ folder, run: runRg(folder.uri.fsPath, options, from + CAP) }));
	const done = Promise.all(
		runs.map(({ folder, run }) =>
			run.done.then(({ matches, more, next }) => ({
				folder,
				more,
				next,
				matches: matches.map((m) => ({ ...m, uri: vscode.Uri.joinPath(folder.uri, m.path), path: label(folder, m.path) })),
			})),
		),
	).then((all) => {
		// A folder cut short is followed by the file it stopped before; the
		// folders after it come later than anything it left out
		const list = [];
		for (const r of all) {
			list.push(...r.matches);
			if (r.more) {
				list.push({ next: label(r.folder, r.next) });
				break;
			}
		}
		const cut = list[from + CAP];
		return { matches: list.slice(from, from + CAP), more: !!cut, next: cut && (cut.next || cut.path) };
	});
	return { done, cancel: () => runs.forEach(({ run }) => run.cancel()) };
}
const folderName = (folder) => folder.name || path.basename(folder.uri.fsPath);

// The review comments on the folder's pull request, as Markdown Diff last
// loaded them; none when it isn't installed or hasn't loaded any
function pullRequestComments(folder) {
	return Promise.resolve(vscode.commands.executeCommand("reviewComments.commentsFor", folder)).then(
		(threads) => (Array.isArray(threads) ? threads : []),
		() => [],
	);
}

// A test for the search box's text with its case, whole word and regular
// expression toggles, giving the first match in a line as [start, end];
// undefined when the regular expression doesn't compile
// A character ripgrep's whole word counts as part of a word
const WORD_CHARS = "\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\p{Join_Control}";
const WORD = `[${WORD_CHARS}]`;

// ripgrep's regular expression syntax rewritten as JavaScript's, for what the
// two spell differently: (?i) and the other flags for the rest of a group,
// (?P<name>, \x{41}, \A, \z and [[:alpha:]]. (?x) and (?U) have no
// JavaScript form and are left to fail, so they match nothing
const POSIX = {
	alnum: "0-9A-Za-z",
	alpha: "A-Za-z",
	ascii: "\\x00-\\x7F",
	blank: " \\t",
	cntrl: "\\x00-\\x1F\\x7F",
	digit: "0-9",
	graph: "!-~",
	lower: "a-z",
	print: " -~",
	punct: "!-\\/:-@\\[-`{-~",
	space: "\\t\\n\\v\\f\\r ",
	upper: "A-Z",
	word: "\\w",
	xdigit: "0-9A-Fa-f",
};

// ripgrep's \w, \d and \b take letters and digits outside English, as
// JavaScript's don't, so "\bcaf\b" doesn't match "café"
const UNICODE_ESCAPE = {
	w: WORD,
	W: `[^${WORD_CHARS}]`,
	d: "\\p{Nd}",
	D: "\\P{Nd}",
	b: `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`,
	B: `(?:(?<=${WORD})(?=${WORD})|(?<!${WORD})(?!${WORD}))`,
};
const IN_CLASS_ESCAPE = { w: WORD_CHARS, d: "\\p{Nd}", D: "\\P{Nd}" };

function ripgrepToJs(pattern) {
	let out = "";
	// For each open group, the flag groups opened in it, reopened after a |
	const groups = [[]];
	const flagsHere = () => groups[groups.length - 1];
	const closeFlags = () => (out += ")".repeat(flagsHere().length));
	let i = 0;
	while (i < pattern.length) {
		const c = pattern[i];
		const rest = pattern.slice(i);
		const hex = /^\\x\{([0-9A-Fa-f]+)\}/.exec(rest);
		const flags = /^\(\?([a-zA-Z]*)(?:-([a-zA-Z]*))?\)/.exec(rest);
		if (hex) {
			out += `\\u{${hex[1]}}`;
			i += hex[0].length;
		} else if (c === "\\") {
			const next = pattern[i + 1];
			out += UNICODE_ESCAPE[next] || (next === "A" ? "^" : next === "z" ? "$" : pattern.slice(i, i + 2));
			i += 2;
		} else if (c === "[") {
			let j = i + 1;
			let body = "";
			if (pattern[j] === "^") body += pattern[j++];
			if (pattern[j] === "]") body += `\\${pattern[j++]}`;
			while (j < pattern.length && pattern[j] !== "]") {
				const posix = /^\[:([a-z]+):\]/.exec(pattern.slice(j));
				if (posix && POSIX[posix[1]]) {
					body += POSIX[posix[1]];
					j += posix[0].length;
				} else if (pattern[j] === "\\") {
					body += IN_CLASS_ESCAPE[pattern[j + 1]] || pattern.slice(j, j + 2);
					j += 2;
				} else if (pattern[j] === "[") {
					body += "\\[";
					j++;
				} else body += pattern[j++];
			}
			out += `[${body}]`;
			i = j + 1;
		} else if (rest.startsWith("(?P<")) {
			out += "(?<";
			groups.push([]);
			i += 4;
		} else if (flags) {
			const keep = (set) => (set || "").replace(/[^ims]/g, "");
			const on = keep(flags[1]);
			const off = keep(flags[2]);
			if (/[xU]/.test(flags[0])) out += flags[0];
			else if (on || off) {
				const opener = `(?${on}${off ? `-${off}` : ""}:`;
				out += opener;
				flagsHere().push(opener);
			}
			i += flags[0].length;
		} else if (c === "(") {
			out += c;
			groups.push([]);
			i++;
		} else if (c === ")") {
			closeFlags();
			if (groups.length > 1) groups.pop();
			else groups[0] = [];
			out += c;
			i++;
		} else if (c === "|") {
			closeFlags();
			out += c + flagsHere().join("");
			i++;
		} else {
			out += c;
			i++;
		}
	}
	while (groups.length) {
		closeFlags();
		groups.pop();
	}
	return out;
}

function matcher({ query, matchCase, wholeWord, regex }) {
	let source = regex ? ripgrepToJs(query) : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	if (wholeWord) source = `(?<!${WORD})(?:${source})(?!${WORD})`;
	let re;
	try {
		re = new RegExp(source, matchCase ? "u" : "iu");
	} catch {
		return;
	}
	return (text) => {
		const m = re.exec(text);
		return m && m[0] ? [m.index, m.index + m[0].length] : undefined;
	};
}

// One row per line of a comment that matches, or one for a comment whose
// author matches, by file and line: { path, line, author, text, from, to,
// outdated, resolved, open }, open being what reviewComments.openComment takes
function commentRows(threads, options) {
	const match = options.query && matcher(options);
	if (!match) return [];
	const rows = [];
	for (const t of threads) {
		const open = { root: t.root, path: t.path, line: t.line, side: t.side, commit: t.commit, outdated: t.outdated };
		for (const c of t.comments) {
			const lines = c.body
				.split(/\r?\n/)
				.map((l) => l.trim())
				.filter(Boolean);
			const row = (text, at, authorHit) => ({
				path: t.label || t.path,
				line: t.line,
				author: c.author,
				text,
				from: at[0],
				to: at[1],
				authorHit,
				outdated: t.outdated,
				resolved: t.resolved,
				open,
				thread: t,
			});
			let found = false;
			for (const text of lines) {
				const at = match(text);
				if (at) rows.push(row(text, at, false)), (found = true);
			}
			if (!found && match(c.author)) rows.push(row(lines[0] || "", [0, 0], true));
		}
	}
	rows.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
	return rows.slice(0, COMMENT_CAP);
}

const REMOVED_CAP = 500;
const OLD_SCHEME = "better-search-old";

function git(args, cwd) {
	return new Promise((resolve, reject) =>
		execFile("git", args, { cwd, maxBuffer: 512 * 1024 * 1024, encoding: "utf8" }, (err, out) => (err ? reject(err) : resolve(out))),
	);
}

async function baseCommit(folder) {
	const pr = await Promise.resolve(vscode.commands.executeCommand("reviewComments.pullRequestBase", folder)).catch(() => undefined);
	const refs = [];
	if (pr && pr.baseOid) refs.push(pr.baseOid);
	if (pr && pr.base) refs.push(`origin/${pr.base}`, pr.base);
	const remoteHead = await git(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"], folder).then(
		(out) => out.trim(),
		() => "",
	);
	if (remoteHead) refs.push(remoteHead);
	refs.push("origin/main", "origin/master", "main", "master");
	for (const ref of refs) {
		const oid = await git(["rev-parse", "--verify", "-q", `${ref}^{commit}`], folder).then(
			(out) => out.trim(),
			() => "",
		);
		if (oid) return (await git(["merge-base", "HEAD", oid], folder)).trim();
	}
}

const unquote = (p) => {
	if (!p.startsWith('"')) return p;
	try {
		return JSON.parse(p);
	} catch {
		return p.slice(1, -1);
	}
};

function parseRemoved(diff) {
	const lines = [];
	let file;
	let header = false;
	let submodule = false;
	let at = 0;
	for (const raw of diff.split("\n")) {
		if (raw.startsWith("diff --git ")) {
			file = undefined;
			header = true;
			submodule = false;
		} else if (header && / 160000$/.test(raw) && /^(index|deleted file mode|old mode) /.test(raw)) {
			submodule = true;
		} else if (header && raw.startsWith("--- ")) {
			const name = unquote(raw.slice(4).replace(/\t$/, ""));
			file = name === "/dev/null" || submodule ? undefined : name.replace(/^a\//, "");
		} else if (raw.startsWith("@@")) {
			header = false;
			const m = /^@@ -(\d+)/.exec(raw);
			at = m ? Number(m[1]) : 0;
		} else if (!header && file && raw.startsWith("-")) {
			lines.push({ path: file, line: at - 1, text: raw.slice(1).replace(/\r$/, "") });
			at++;
		}
	}
	return lines;
}

function globRegExp(glob) {
	let source = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*" && glob[i + 1] === "*") {
			i++;
			if (glob[i + 1] === "/") i++, (source += "(?:.*/)?");
			else source += ".*";
		} else if (c === "*") source += "[^/]*";
		else if (c === "?") source += "[^/]";
		else if (c === "{" && glob.indexOf("}", i) > i) {
			const end = glob.indexOf("}", i);
			source += `(?:${glob
				.slice(i + 1, end)
				.split(",")
				.map((part) => globRegExp(part).source.slice(1, -1))
				.join("|")})`;
			i = end;
		} else if (c === "[" && glob.indexOf("]", i + 1) > i) {
			const end = glob.indexOf("]", i + 1);
			const body = glob.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\");
			source += `[${body}]`;
			i = end;
		} else source += c.replace(/[.+^${}()|\\]/g, "\\$&");
	}
	return new RegExp(`^${source}$`);
}

function globTest(glob) {
	const pattern = glob.replace(/^\//, "").replace(/\/$/, "");
	const re = globRegExp(pattern);
	if (!pattern.includes("/")) return (file) => file.split("/").some((part) => re.test(part));
	return (file) => {
		const parts = file.split("/");
		return parts.some((_, i) => re.test(parts.slice(0, i + 1).join("/")));
	};
}

// A pattern that keeps files matches the file itself, as ripgrep's does: its
// name, or its whole path when the pattern has a folder in it. A folder that
// matches keeps none of its files, and one ending in / matches no file.
function fileGlobTest(glob) {
	if (glob.endsWith("/")) return () => false;
	const pattern = glob.replace(/^\//, "");
	const re = globRegExp(pattern);
	if (!pattern.includes("/")) return (file) => re.test(file.split("/").pop());
	return (file) => re.test(file);
}

function pathFilter(files, excluded = excludes()) {
	const globs = (files || "")
		.split(",")
		.map((g) => g.trim())
		.filter(Boolean);
	const keep = globs.filter((g) => !g.startsWith("!")).map(fileGlobTest);
	const drop = [...globs.filter((g) => g.startsWith("!")).map((g) => g.slice(1)), "**/.git", ...excluded].map(globTest);
	return (file) => (!keep.length || keep.some((t) => t(file))) && !drop.some((t) => t(file));
}

function removedMatches(lines, options, keep, cap = REMOVED_CAP) {
	const match = options.query && matcher(options);
	if (!match) return [];
	const found = [];
	for (const l of lines) {
		if (!keep(l.path)) continue;
		const at = match(l.text);
		if (!at) continue;
		found.push({ ...l, start: at[0], end: at[1] });
		if (found.length >= cap) break;
	}
	return found;
}

// A file whose diff Markdown Diff draws rendered: Markdown, and HTML unless
// markdownDiff.renderHtml is off
const rendersDiff = (file) => isMarkdownFile(file) || (/\.html?$/i.test(file) && vscode.workspace.getConfiguration("markdownDiff").get("renderHtml", true));

const readText = (uri) => Promise.resolve(vscode.workspace.fs.readFile(uri)).then((bytes) => new TextDecoder("utf-8").decode(bytes), () => "");

const oldUri = (folder, base, file) => vscode.Uri.from({ scheme: OLD_SCHEME, path: `/${file}`, query: JSON.stringify({ folder, base }) });

function oldText(uri) {
	const { folder, base } = JSON.parse(uri.query);
	return git(["show", `${base}:./${uri.path.slice(1)}`], folder).catch(() => "");
}

// What the diff against `base` depends on, read without diffing: HEAD, every
// tracked file git status lists as changed, and each one's size and times on
// disk. A file left out is the same as at HEAD, so the same as last time
const roots = new Map();

async function treeSignature(cwd, base) {
	const [head, status] = await Promise.all([
		git(["rev-parse", "-q", "--verify", "HEAD"], cwd).catch(() => ""),
		git(["-c", "core.quotePath=false", "status", "--porcelain=v2", "-z", "--untracked-files=no", "--ignore-submodules=none"], cwd),
	]);
	if (!roots.has(cwd)) roots.set(cwd, git(["rev-parse", "--show-toplevel"], cwd).then((out) => out.trim()));
	const root = await roots.get(cwd);
	const entries = status.split("\0");
	const paths = [];
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		const fields = { 1: 8, 2: 9, u: 10 }[entry[0]];
		if (!fields) continue;
		paths.push(entry.split(" ").slice(fields).join(" "));
		if (entry[0] === "2") i++;
	}
	const stats = await Promise.all(
		paths.map((p) =>
			fs.promises.lstat(path.join(root, p)).then(
				(s) => `${s.size}:${s.mtimeMs}:${s.ctimeMs}`,
				() => "-",
			),
		),
	);
	return JSON.stringify([base, head.trim(), status, stats]);
}

// Each folder's removed lines, kept until its signature changes, so typing in
// the search box diffs the branch once instead of on every keystroke
const removedKept = new Map();

async function removedLines(cwd, base) {
	const signature = await treeSignature(cwd, base);
	const kept = removedKept.get(cwd);
	if (kept && kept.signature === signature) return kept.lines;
	const lines = git(["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--relative", "-U0", "--src-prefix=a/", "--dst-prefix=b/", base, "--"], cwd).then(parseRemoved);
	removedKept.set(cwd, { signature, lines });
	lines.catch(() => removedKept.get(cwd) && removedKept.get(cwd).lines === lines && removedKept.delete(cwd));
	return lines;
}

function runRemoved(folders, options) {
	const several = folders.length > 1;
	const keep = pathFilter(options.files);
	return Promise.all(
		folders.map(async (folder) => {
			const cwd = folder.uri.fsPath;
			const base = await baseCommit(cwd).catch(() => undefined);
			if (!base) return [];
			return removedMatches(await removedLines(cwd, base), options, keep).map((m) => ({
				...m,
				file: m.path,
				path: several ? `${folderName(folder)}/${m.path}` : m.path,
				old: oldUri(cwd, base, m.path),
				uri: vscode.Uri.joinPath(folder.uri, m.path),
				base,
			}));
		}),
	).then((all) => all.flat().slice(0, REMOVED_CAP));
}

// The search view that is open, if any, so Replace can reveal its replace box
// instead of opening a second view.
let openSearch;

// The last search the view ran in this window: its boxes, its switches, and
// the row selected and how far the list was scrolled, so the view opened
// again starts from it
let lastSearch;

// A match's replacement text: the replace box as typed, or with $1-style
// groups filled in when the search is a regular expression. JavaScript's
// regular expressions stand in for ripgrep's, which agree on common patterns.
// The replace box written as JavaScript's replace takes it, read as VS Code's
// own search reads it: $0 is the whole match, and \n, \t and \\ a new line, a
// tab and a backslash
function jsReplacement(text) {
	let out = "";
	for (let i = 0; i < text.length; i++) {
		const pair = text.slice(i, i + 2);
		if (pair === "$$") out += "$$";
		else if (pair === "$0" && !/\d/.test(text[i + 2] || "")) out += "$&";
		else if (pair === "\\n") out += "\n";
		else if (pair === "\\t") out += "\t";
		else if (pair === "\\\\") out += "\\";
		else {
			out += text[i];
			continue;
		}
		i++;
	}
	return out;
}

// \u, \l, \U and \L straight before a $1-style group change the case of that
// group's text, as VS Code's own search does: \u and \l the one character at
// their place, \U and \L every character from their place on. Anywhere else
// they stay in the text as written.
const CASE_OPS = /([\s\S]*?)((?:\\[uUlL])+?|)(\$[0-9]+)/g;
const HELD_DOLLAR = "\u0000";

function withCaseOps(replacement, groups) {
	if (!/\\[uUlL]/.test(replacement)) return replacement;
	const held = replacement.replace(/\$\$/g, HELD_DOLLAR);
	let out = "";
	let end = 0;
	for (const [whole, before, ops, group] of held.matchAll(CASE_OPS)) {
		end += whole.length;
		const text = groups[parseInt(group.slice(1), 10)];
		if (!ops || !text) {
			out += whole;
			continue;
		}
		let cased = "";
		let at = 0;
		for (const op of ops.replace(/\\/g, "")) {
			if (at >= text.length) break;
			if (op === "U" || op === "L") {
				cased += op === "U" ? text.slice(at).toUpperCase() : text.slice(at).toLowerCase();
				at = text.length;
			} else {
				cased += op === "u" ? text[at].toUpperCase() : text[at].toLowerCase();
				at++;
			}
		}
		out += before + (cased + text.slice(at)).replace(/\$/g, "$$$$");
	}
	return (out + held.slice(end)).split(HELD_DOLLAR).join("$$");
}

// The match is found again in its own line where the line is known, so a
// pattern that looks past its match (\b, \B, a look behind or ahead) still
// holds; it falls back to the matched text alone where it isn't
function replacementFor(matchText, options, at) {
	if (typeof options.replace !== "string") return;
	if (!options.regex) return options.replace;
	try {
		const source = ripgrepToJs(options.query);
		const flags = options.matchCase ? "u" : "iu";
		if (at && typeof at.line === "string") {
			const sticky = new RegExp(source, `${flags}y`);
			sticky.lastIndex = at.start;
			const inLine = sticky.exec(at.line);
			if (inLine && inLine[0] === matchText) {
				sticky.lastIndex = at.start;
				const replaced = at.line.replace(sticky, withCaseOps(jsReplacement(options.replace), inLine));
				return replaced.slice(at.start, replaced.length - (at.line.length - at.start - matchText.length));
			}
		}
		const pattern = new RegExp(source, flags);
		const groups = pattern.exec(matchText) || [];
		return matchText.replace(pattern, withCaseOps(jsReplacement(options.replace), groups));
	} catch {
		return options.replace;
	}
}

const oneLine = (text) => {
	const line = String(text || "").replace(/\r?\n$/, "");
	return /[\r\n]/.test(line) ? "" : line;
};

// The selected text as Cmd+C copies it, the clipboard put back after. An
// inline diff draws its removed lines outside the editor's text, so text
// selected there reaches no extension any other way. Only text can be put
// back, so a clipboard holding a picture or files is left alone and nothing
// is copied.
async function copiedSelection() {
	if (!(await onlyText())) return "";
	const { clipboard } = vscode.env;
	const before = await clipboard.readText();
	const marker = `better-search-copy-${Date.now()}`;
	await clipboard.writeText(marker);
	try {
		await vscode.commands.executeCommand("editor.action.clipboardCopyAction");
		const copied = await clipboard.readText();
		return copied === marker ? "" : oneLine(copied);
	} finally {
		await clipboard.writeText(before);
	}
}

// The text a search starts from: one line selected in a text editor, in an
// inline diff's removed lines (copySelection, which the key passes while the
// focus is in a diff but not in its text) or on Markdown Diff's rendered
// page. With none selected, the word under the cursor, for a new search only.
// A click on a removed line moves no editor's cursor, so from there the
// cursor is still wherever it was on the other side, and its word isn't the
// one clicked: the box starts empty instead.
async function selectedText(origin, { copySelection = false, word = true } = {}) {
	const sel = origin && origin.selection;
	if (sel && !sel.isEmpty && sel.isSingleLine) return origin.document.getText(sel);
	if (copySelection) return copiedSelection().catch(() => "");
	if (!origin) return oneLine(await Promise.resolve(vscode.commands.executeCommand("markdownDiff.selectedText")).catch(() => ""));
	if (!word) return "";
	const at = origin.document.getWordRangeAtPosition(sel.active);
	return at ? origin.document.getText(at) : "";
}

async function search(h, { replace = false, copySelection = false } = {}) {
	const origin = vscode.window.activeTextEditor;
	if (openSearch) {
		// Text selected since replaces what it searches for; without any, it
		// keeps its search and results
		const text = await selectedText(origin, { copySelection, word: false });
		openSearch.reveal();
		if (text) openSearch.webview.postMessage({ type: "setQuery", query: text });
		openSearch.webview.postMessage({ type: replace ? "showReplace" : "focusQuery" });
		return;
	}
	const folders = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file");
	if (!folders.length) {
		vscode.window.showInformationMessage("Open a folder to search in.");
		return;
	}
	// Text selected replaces the last search's text and keeps its switches and
	// files; without any, the last search comes back as it was, with its row
	// and scroll; with no last search, the word under the cursor
	const selected = await selectedText(origin, { copySelection, word: false });
	const last = lastSearch;
	const query = selected || (last ? last.query : copySelection ? "" : await selectedText(origin));
	const restore = last ? { ...last, place: selected ? undefined : last.place } : undefined;

	const icons = h.loadIconTheme();
	const panel = await h.openView("Search", icons);
	const icon = icons && h.iconHtml(icons, panel.webview);
	panel.webview.html = searchHtml(h, query, icon, replace, codicons(panel.webview), restore);
	const view = h.previewer(panel, origin);
	openSearch = panel;
	const config = vscode.workspace.getConfiguration("betterSearch");

	let current;
	let run = 0;
	let shown = { matches: [], options: {}, more: false };
	// The rows of matches, each coloured as its file's language
	const rowsFor = async (matches, options) => {
		const rows = matches.map((m) => ({
			path: m.path,
			line: m.line + 1,
			...h.rowText(m.text, m.start, m.end),
			replacement: replacementFor(m.text.slice(m.start, m.end), options, { line: m.text, start: m.start }),
			test: h.isTest(m.path),
			languageId: h.languageOf(m.path),
		}));
		if ((config.get("codeColour") || "grammar") === "off") return rows;
		const byLanguage = new Map();
		for (const r of rows) {
			if (!byLanguage.has(r.languageId)) byLanguage.set(r.languageId, []);
			byLanguage.get(r.languageId).push(r);
		}
		for (const [languageId, list] of byLanguage) {
			const tokens = await h
				.colourLines(
					languageId,
					list.map((r) => r.text),
				)
				.catch(() => undefined);
			if (tokens) list.forEach((r, i) => (r.tokens = tokens[i]));
		}
		return rows;
	};
	const location = (m) => new vscode.Location(m.uri, new vscode.Range(m.line, m.start, m.line, m.end));
	// Show more: the next CAP matches, in the same order, under those listed.
	// A search started since drops it, and a second press while it loads does
	// nothing.
	let paging;
	const showMore = async () => {
		const id = run;
		if (!shown.more || paging === id) return;
		paging = id;
		const { options } = shown;
		const from = shown.matches.length;
		current = runFolders(folders, options, from);
		let result;
		try {
			result = await current.done;
		} catch (err) {
			if (id === run) {
				paging = undefined;
				panel.webview.postMessage({ type: "more", error: err.message });
			}
			return;
		}
		if (id !== run || view.leaving()) return;
		const rows = await rowsFor(result.matches, options);
		if (id !== run || view.leaving()) return;
		paging = undefined;
		const after = shown.matches[from - 1];
		shown = { matches: [...shown.matches, ...result.matches], options, more: result.more };
		view.setLocations(shown.matches.map(location));
		const html = h.rowsHtml(rows, icon, from, after && after.path);
		panel.webview.postMessage({ type: "more", html, added: rows.length, count: shown.matches.length, more: result.more, note: result.more ? moreHtml(h, shown.matches.length, result.next) : "" });
	};
	// listed is called once its results are sent, before the removed lines and
	// comments that follow them
	const find = async (options, listed = () => {}) => {
		const id = ++run;
		if (current) current.cancel();
		view.setLocations([]);
		shown = { matches: [], options, more: false };
		shownComments = [];
		shownRemoved = [];
		if (!options.query) {
			panel.webview.postMessage({ type: "results", html: "", count: 0 });
			return;
		}
		current = runFolders(folders, options);
		const removed = runRemoved(folders, options).catch(() => []);
		// Asked alongside ripgrep, and shown after the files, so it never holds them up
		const comments = Promise.all(
			folders.map((f) => pullRequestComments(f.uri.fsPath).then((threads) => (folders.length > 1 ? threads.map((t) => ({ ...t, label: `${folderName(f)}/${t.path}` })) : threads))),
		).then((all) => all.flat());
		let result;
		try {
			result = await current.done;
		} catch (err) {
			if (id === run) panel.webview.postMessage({ type: "results", html: emptyHtml(h, err.message, true), count: 0, error: err.message });
			return;
		}
		if (id !== run || view.leaving()) return;
		const { matches, more, next } = result;
		const rows = await rowsFor(matches, options);
		if (id !== run || view.leaving()) return;
		shown = { matches, options, more };
		view.setLocations(matches.map(location));
		const html = rows.length ? h.rowsHtml(rows, icon) + (more ? moreHtml(h, matches.length, next) : "") : emptyHtml(h, noMatches(options));
		panel.webview.postMessage({ type: "results", html, count: rows.length, more });
		listed();
		const gone = await removed;
		if (id !== run || view.leaving()) return;
		if (gone.length) {
			const goneRows = await rowsFor(gone, { ...options, replace: null });
			if (id !== run || view.leaving()) return;
			shownRemoved = gone;
			panel.webview.postMessage({ type: "comments", html: removedHtml(h, goneRows, shown.matches.length, icon), count: gone.length, label: gone.length === 1 ? "removed line" : "removed lines" });
		}
		const found = commentRows(await comments, options);
		if (id !== run || view.leaving() || !found.length) return;
		shownComments = found;
		panel.webview.postMessage({ type: "comments", html: commentsHtml(h, found, shown.matches.length + shownRemoved.length, icon), count: found.length });
	};
	// A comment row's index follows the file rows' and the removed lines'
	let shownComments = [];
	let shownRemoved = [];
	const removedAt = (index) => (index >= shown.matches.length ? shownRemoved[index - shown.matches.length] : undefined);
	const commentAt = (index) => {
		const at = index - shown.matches.length - shownRemoved.length;
		return at >= 0 ? shownComments[at] : undefined;
	};
	const removedLabel = (r) => `${r.path} · removed since ${r.base.slice(0, 7)} · Ln ${r.line + 1}`;
	const previewRemoved = (r) =>
		view.showWith(async (sent) => {
			if (isMarkdownFile(r.file)) {
				const text = await oldText(r.old);
				const page = pageFor(`${r.old}|${r.uri}`, `${text}\0${await readText(r.uri)}`, () => vscode.commands.executeCommand("markdownDiff.previewDiffPage", r.old, r.uri));
				const html = await page.html.catch(() => undefined);
				if (typeof html === "string")
					return { markdown: { page: page.id, line: r.line, side: "left", match: r.text.slice(r.start, r.end) }, ...(page.id === sent ? {} : { html }) };
			}
			return { html: await h.previewHtml(new vscode.Location(r.old, new vscode.Range(r.line, r.start, r.line, r.end))) };
		}, removedLabel(r));
	const openRemoved = async (r) => {
		panel.dispose();
		const exists = await Promise.resolve(vscode.workspace.fs.stat(r.uri)).then(
			() => true,
			() => false,
		);
		const label = `${path.basename(r.file)} (removed since ${r.base.slice(0, 7)})`;
		if (exists && rendersDiff(r.file)) {
			const opened = await Promise.resolve(vscode.commands.executeCommand("markdownDiff.openDiffAt", r.old, r.uri, r.line + 1, label)).then(
				() => true,
				() => false,
			);
			if (opened) return;
		}
		const range = new vscode.Range(r.line, r.start, r.line, r.end);
		if (!exists) return vscode.window.showTextDocument(r.old, { selection: range, preview: false, viewColumn: vscode.ViewColumn.Active });
		await vscode.commands.executeCommand("vscode.diff", r.old, r.uri, label, { preview: false, viewColumn: vscode.ViewColumn.Active });
		await vscode.commands.executeCommand("workbench.action.compareEditor.focusSecondarySide");
		const editor = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === r.old.toString());
		if (!editor) return;
		editor.selection = new vscode.Selection(range.start, range.end);
		editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
	};
	// Replacing: one match, or every match through VS Code's Refactor Preview,
	// where each change can be unticked before it's applied. A match whose
	// text has changed since the search is skipped. Edits go through the
	// editor, so they can be undone and reach unsaved files too.
	// One runs at a time: a second press before the list is searched again
	// would replace inside the first one's text. Nothing is listed while it
	// runs, and the search after it lists what's left.
	let replacing = false;
	const replaceMatches = async (matches, options, confirm) => {
		if (replacing) return;
		replacing = true;
		try {
			await replaceEdit(matches, options, confirm);
		} catch (err) {
			vscode.window.showErrorMessage(`Couldn't replace: ${err.message}`);
		} finally {
			replacing = false;
			if (!view.leaving()) await new Promise((listed) => find(options, listed).then(listed, listed));
		}
	};
	const replaceEdit = async (matches, options, confirm) => {
		const edit = new vscode.WorkspaceEdit();
		let skipped = 0;
		for (const m of matches) {
			const uri = m.uri;
			const range = new vscode.Range(m.line, m.start, m.line, m.end);
			const doc = await Promise.resolve(vscode.workspace.openTextDocument(uri)).catch(() => undefined);
			const text = m.text.slice(m.start, m.end);
			if (!doc || doc.getText(range) !== text) {
				skipped++;
				continue;
			}
			const metadata = confirm ? { needsConfirmation: true, label: `Replace "${text}"` } : undefined;
			edit.replace(uri, range, replacementFor(text, options, { line: m.text, start: m.start }), metadata);
		}
		if (skipped) vscode.window.showWarningMessage(`${skipped} ${skipped === 1 ? "match" : "matches"} changed since the search and ${skipped === 1 ? "was" : "were"} skipped.`);
		if (edit.size) await vscode.workspace.applyEdit(edit);
	};
	// The replace box as it was when Replace was pressed, which a search may
	// not have been sent with yet
	const replaceOptions = (msg) => (typeof msg.replace === "string" ? { ...shown.options, replace: msg.replace } : shown.options);
	// A Replace the page sent through guardedSend is answered once the list is
	// searched again, so its buttons come back
	const answered = (done, msg) => done.finally(() => view.leaving() || panel.webview.postMessage(answerTo(msg, { type: "answered" })));
	panel.webview.onDidReceiveMessage((msg) => {
		const comment = (msg.type === "preview" || msg.type === "open") && commentAt(msg.index);
		const gone = (msg.type === "preview" || msg.type === "open") && removedAt(msg.index);
		if (gone && msg.type === "preview") previewRemoved(gone);
		else if (gone) openRemoved(gone);
		else if (comment && msg.type === "preview")
			panel.webview.postMessage({
				type: "preview",
				html: commentPreview(h, comment.thread),
				path: `Review comment · ${comment.path} · Ln ${comment.line}`,
			});
		else if (comment) {
			panel.dispose();
			vscode.commands.executeCommand("reviewComments.openComment", comment.open);
		} else if (msg.type === "search") {
			const { query, files, matchCase, wholeWord, regex, replace } = msg;
			lastSearch = { query, files, matchCase, wholeWord, regex, replace: typeof replace === "string" ? replace : lastSearch && lastSearch.replace, place: { active: 0, scrollTop: 0 } };
			find(msg);
		} else if (msg.type === "place") {
			if (lastSearch) lastSearch.place = { active: msg.active, scrollTop: msg.scrollTop };
		}
		else if (msg.type === "more") showMore();
		else if (msg.type === "replaceOne") answered(shown.matches[msg.index] ? replaceMatches([shown.matches[msg.index]], replaceOptions(msg), false) : Promise.resolve(), msg);
		else if (msg.type === "replaceAll") answered(shown.matches.length ? replaceMatches(shown.matches, replaceOptions(msg), true) : Promise.resolve(), msg);
		else view.handle(msg);
	});
	panel.onDidDispose(() => {
		if (current) current.cancel();
		if (openSearch === panel) openSearch = undefined;
	});
}

function removedHtml(h, rows, base, icons) {
	const items = h.rowsHtml(rows, icons, base, undefined, "extra removed");
	return `<tr class="section"><td colspan="3">In lines this branch removed</td></tr>${items}`;
}

// The review comments under the files: a heading row, then one row each,
// "author: line" with the match marked and the thread's state after it
function commentsHtml(h, rows, base, icons) {
	let file;
	const items = rows
		.map((r, i) => {
			const first = r.path !== file;
			file = r.path;
			const text =
				r.to > r.from
					? h.escapeHtml(r.text.slice(0, r.from)) +
						"<mark>" +
						h.escapeHtml(r.text.slice(r.from, r.to)) +
						"</mark>" +
						h.escapeHtml(r.text.slice(r.to))
					: h.escapeHtml(r.text);
			const author = r.authorHit ? `<mark>${h.escapeHtml(r.author)}</mark>` : h.escapeHtml(r.author);
			const tags = [r.outdated && "Outdated", r.resolved && "Resolved"]
				.filter(Boolean)
				.map((t) => `<span class="tag">${t}</span>`)
				.join("");
			return `<tr class="row extra comment${first ? " first" : ""}${r.resolved ? " resolved" : ""}" data-i="${base + i}"><td class="file">${icons ? icons.icon(r.path, "markdown") : ""}${h.pathHtml(r.path)}</td><td class="num">${r.line}</td><td class="code"><span class="author">${author}:</span> ${text}${tags}</td></tr>`;
		})
		.join("");
	return `<tr class="section"><td colspan="3">Review comments on this pull request</td></tr>${items}`;
}

// The preview of a comment row: every comment in its thread, in full
function commentPreview(h, thread) {
	return thread.comments
		.map((c) => `<div class="thread"><div class="who">${h.escapeHtml(c.author)}</div><div class="said">${h.escapeHtml(c.body)}</div></div>`)
		.join("");
}

// The row under matches cut at the cap: where the list stops, and the button
// that lists the next CAP
function moreHtml(h, listed, next) {
	const n = (x) => x.toLocaleString("en-US");
	return `<tr class="more"><td colspan="3"><span>First ${n(listed)} matches - cut from <code>${h.escapeHtml(next || "")}</code> on</span><button class="action" id="showMore" title="List the next ${n(CAP)} matches, in path order, under these">Show ${n(CAP)} more</button></td></tr>`;
}

// What the list says when a search finds nothing, or ripgrep fails
function noMatches(options) {
	const where = (options.files || "").trim();
	return `No matches for "${options.query}"` + (where ? ` in files matching ${where}` : "");
}
function emptyHtml(h, text, error = false) {
	return `<tr class="empty${error ? " error" : ""}"><td colspan="3">${h.escapeHtml(text)}</td></tr>`;
}

function searchHtml(h, query, icons, replace, glyphs, restore) {
	const value = (text) => h.escapeHtml(text || "").replace(/"/g, "&quot;");
	const on = (key) => (restore && restore[key] ? " on" : "");
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
${h.listCss(icons)}
${glyphs.css}
.toggle { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 22px; box-sizing: border-box; background: none; border: 1px solid transparent; color: var(--vscode-foreground); padding: 0 3px; cursor: pointer; font-family: var(--vscode-editor-font-family); border-radius: 3px; opacity: 0.7; }
.toggle.on { background: var(--vscode-inputOption-activeBackground); border-color: var(--vscode-inputOption-activeBorder); color: var(--vscode-inputOption-activeForeground); opacity: 1; }
#files { flex: 0 0 22ch; }
.replace-row { padding-top: 0; }
.replace-row.hidden, header.hidden { display: none; }
.action { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; padding: 3px 10px; cursor: pointer; border-radius: 2px; }
.action:disabled { opacity: 0.5; cursor: default; }
.action:hover { background: var(--vscode-button-secondaryHoverBackground); }
.count { color: var(--vscode-descriptionForeground); white-space: nowrap; }
.error { color: var(--vscode-errorForeground); }
.empty td { padding: 12px; color: var(--vscode-descriptionForeground); white-space: normal; }
.empty.error td { color: var(--vscode-errorForeground); }
.more td { padding: 8px 12px; color: var(--vscode-descriptionForeground); white-space: normal; border-top: 1px solid var(--vscode-panel-border); }
.more code { font-family: var(--vscode-editor-font-family); color: var(--vscode-foreground); }
.more .action { margin-left: 12px; }
.more .error { margin-left: 12px; }
.section td { padding: 8px 12px 2px; color: var(--vscode-descriptionForeground); font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; border-top: 1px solid var(--vscode-panel-border); }
.comment .code { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
.comment .author { color: var(--vscode-descriptionForeground); }
.comment.active .author { color: inherit; }
.comment.resolved { opacity: 0.75; }
.tag { margin-left: 8px; padding: 0 5px; border-radius: 3px; font-size: 11px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.thread { padding: 8px 12px; font-family: var(--vscode-font-family); border-bottom: 1px solid var(--vscode-panel-border); }
.thread .who { font-weight: 600; margin-bottom: 4px; }
.thread .said { white-space: pre-wrap; }
${TIP_CSS}
</style></head><body>
<header>
<button class="toggle${replace ? " on" : ""}" id="toggleReplace" title="Toggle Replace" aria-label="Toggle Replace">${glyphs.icon("replace", "⇄")}</button>
<input id="query" placeholder="Search" value="${value(query)}">
<button class="toggle${on("matchCase")}" id="matchCase" title="Match Case (Alt+C)" aria-label="Match Case">${glyphs.icon("case-sensitive", "Aa")}</button>
<button class="toggle${on("wholeWord")}" id="wholeWord" title="Match Whole Word (Alt+W)" aria-label="Match Whole Word">${glyphs.icon("whole-word", "ab")}</button>
<button class="toggle${on("regex")}" id="regex" title="Use Regular Expression (Alt+R)" aria-label="Use Regular Expression">${glyphs.icon("regex", ".*")}</button>
<input id="files" placeholder="Files, e.g. *.groovy" title="Files to search, e.g. *.groovy, !*Spec.groovy - a ! leaves files out">
<span class="count" id="count"></span>
</header>
<header class="replace-row${replace ? "" : " hidden"}" id="replaceRow">
<input id="replace" value="${value(restore && restore.replace)}" placeholder="Replace (Enter replaces the selected match)">
<button class="action" id="replaceOne" title="Replace the selected match">Replace</button>
<button class="action" id="replaceAll" title="Review every replacement, then apply">Replace All…</button>
</header>
<main><table id="results"></table></main>
<script>
const vscode = acquireVsCodeApi();
${SEND_GUARD_SCRIPT}
window.betterSearchApi = { postMessage: (m) => vscode.postMessage(m), active: () => active };
const query = document.getElementById("query");
const files = document.getElementById("files");
files.value = ${JSON.stringify((restore && restore.files) || "").replace(/</g, "\\u003c")};
const count = document.getElementById("count");
const table = document.getElementById("results");
const toggles = ["matchCase", "wholeWord", "regex"].map((id) => document.getElementById(id));
const replaceRow = document.getElementById("replaceRow");
const replace = document.getElementById("replace");
const toggleReplace = document.getElementById("toggleReplace");
const replacing = () => !replaceRow.classList.contains("hidden");
function showReplace(on) {
	replaceRow.classList.toggle("hidden", !on);
	toggleReplace.classList.toggle("on", on);
	send();
	(on ? replace : query).focus();
}
let rows = [];
let active = 0;
// The place in the list Replace was pressed at, which the list searched
// again after it selects, so the next match is the one selected
let replacedAt;
let timer;
// The search asked for last, which the list is of once its results come
let asked;
function send() {
	clearTimeout(timer);
	replacedAt = undefined;
	timer = setTimeout(() => {
		count.textContent = query.value ? "Searching…" : "";
		count.className = "count";
		searched = undefined;
		asked = searchNow();
		vscode.postMessage({
			type: "search",
			query: query.value,
			files: files.value,
			matchCase: toggles[0].classList.contains("on"),
			wholeWord: toggles[1].classList.contains("on"),
			regex: toggles[2].classList.contains("on"),
			replace: replacing() ? replace.value : null,
		});
	}, 200);
}
function select(row, preview = true) {
	if (!row) return;
	rows.forEach((r) => r.classList.remove("active"));
	row.classList.add("active");
	row.scrollIntoView({ block: "nearest" });
	active = Number(row.dataset.i);
	if (preview) vscode.postMessage({ type: "preview", index: active });
	keepPlace();
}
// The row selected and the list's scroll, kept by the extension so the view
// opened again shows them; the first results after opening go back to them
const list = document.querySelector("main");
let restorePlace = ${JSON.stringify((restore && restore.place) || null)};
const keepPlace = () => vscode.postMessage({ type: "place", active, scrollTop: list.scrollTop });
let scrolled;
list.addEventListener("scroll", () => {
	clearTimeout(scrolled);
	scrolled = setTimeout(keepPlace, 150);
});
toggles.forEach((t) => t.addEventListener("click", () => { t.classList.toggle("on"); send(); query.focus(); }));
query.addEventListener("input", send);
replace.addEventListener("input", send);
toggleReplace.addEventListener("click", () => showReplace(!replacing()));
document.getElementById("replaceOne").addEventListener("click", replaceOne);
document.getElementById("replaceAll").addEventListener("click", replaceAll);
// Replace is off from its press until the extension's answer, sent once the
// list is searched again, and does
// nothing while the list is of another search than the boxes say
const replaceButtons = [document.getElementById("replaceOne"), document.getElementById("replaceAll")];
const searchNow = () => JSON.stringify([query.value, files.value, ...toggles.map((t) => t.classList.contains("on"))]);
let searched;
const canReplace = () => !replaceButtons[0].disabled && rows.some((r) => !r.classList.contains("extra")) && searched === searchNow();
const holdReplace = () => replaceButtons.forEach((b) => holdButton(b));
function replaceOne() {
	if (!canReplace() || rows.some((r) => Number(r.dataset.i) === active && r.classList.contains("extra"))) return;
	clearTimeout(timer);
	replacedAt = active;
	guardedSend({ type: "replaceOne", index: active, replace: replace.value }, holdReplace);
}
function replaceAll() {
	if (!canReplace()) return;
	clearTimeout(timer);
	guardedSend({ type: "replaceAll", replace: replace.value }, holdReplace);
}
files.addEventListener("input", send);
table.addEventListener("click", (e) => {
	if (e.target.closest("#showMore")) return showMore();
	select(e.target.closest(".row"));
});
// The next matches, asked for once until they come
function showMore() {
	const button = document.getElementById("showMore");
	if (!button || button.disabled) return;
	button.disabled = true;
	button.textContent = "Loading…";
	vscode.postMessage({ type: "more" });
}
table.addEventListener("dblclick", (e) => {
	const row = e.target.closest(".row");
	if (row) vscode.postMessage({ type: "open", index: Number(row.dataset.i) });
});
window.addEventListener("message", ({ data }) => {
	if (data.type === "answered") return void sendAnswered(data.send);
	if (data.type === "showReplace") return showReplace(true);
	if (data.type === "setQuery") {
		query.value = data.query;
		return send();
	}
	if (data.type === "focusQuery") {
		query.focus();
		return query.select();
	}
	if (data.type === "comments") {
		const empty = !rows.length;
		table.querySelectorAll(".empty").forEach((e) => e.remove());
		table.insertAdjacentHTML("beforeend", data.html);
		rows = [...table.querySelectorAll(".row")];
		count.textContent += (count.textContent ? " · " : "") + data.count + " " + (data.label || (data.count === 1 ? "comment" : "comments"));
		if (empty) select(rows[0]);
		return;
	}
	if (data.type === "more") {
		const row = table.querySelector("tr.more");
		if (!row) return;
		if (data.error) {
			const button = document.getElementById("showMore");
			button.disabled = false;
			button.textContent = button.dataset.label;
			row.querySelector(".error")?.remove();
			button.insertAdjacentHTML("afterend", '<span class="error"></span>');
			row.querySelector(".error").textContent = data.error;
			return;
		}
		// The new rows go under the listed ones, and the comments after them
		// number on past them
		const focused = document.activeElement === document.getElementById("showMore");
		row.insertAdjacentHTML("beforebegin", data.html);
		const listed = data.count - data.added;
		table.querySelectorAll("tr.extra").forEach((c) => (c.dataset.i = Number(c.dataset.i) + data.added));
		if (active >= listed) active += data.added;
		if (data.note) row.outerHTML = data.note;
		else row.remove();
		rows = [...table.querySelectorAll(".row")];
		count.textContent = [data.count + (data.more ? "+" : "") + " matches", ...count.textContent.split(" · ").slice(1)].join(" · ");
		const again = document.getElementById("showMore");
		if (again) again.dataset.label = again.textContent;
		if (focused && again) again.focus();
		return;
	}
	if (data.type !== "results") return;
	table.innerHTML = data.html;
	searched = asked;
	rows = [...table.querySelectorAll(".row")];
	count.className = data.error ? "count error" : "count";
	count.textContent = data.error ? "Error" : !query.value ? "" : data.count + (data.more ? "+" : "") + (data.count === 1 ? " match" : " matches");
	active = 0;
	const more = document.getElementById("showMore");
	if (more) more.dataset.label = more.textContent;
	// After Replace, the match now at its place, or the last one
	const matches = rows.filter((r) => !r.classList.contains("extra"));
	const at = replacedAt === undefined || !matches.length ? 0 : Math.min(replacedAt, matches.length - 1);
	replacedAt = undefined;
	const place = restorePlace;
	restorePlace = null;
	const back = place && rows.find((r) => Number(r.dataset.i) === place.active);
	if (back) {
		select(back);
		list.scrollTop = place.scrollTop;
	} else if (rows.length) select(matches[at] || rows[0]);
	else {
		// Nothing to preview: the last search's file would read as this one's
		document.getElementById("previewPath").textContent = "";
		document.getElementById("previewBody").innerHTML = "";
		document.getElementById("previewPage").hidden = true;
	}
});
document.addEventListener("keydown", (e) => {
	// Enter on a button presses it, as on any other; Show more is below
	if (e.key === "Enter" && e.target.closest("button:not(#showMore)")) return;
	const at = rows.indexOf(rows.find((r) => Number(r.dataset.i) === active));
	// Option changes e.key on a Mac ("ç"), so the key's position is used.
	if (e.altKey && ["KeyC", "KeyW", "KeyR"].includes(e.code)) {
		e.preventDefault();
		toggles[{ KeyC: 0, KeyW: 1, KeyR: 2 }[e.code]].click();
	} else if (e.key === "ArrowDown") { e.preventDefault(); select(rows[Math.min(at + 1, rows.length - 1)]); }
	else if (e.key === "ArrowUp") { e.preventDefault(); select(rows[Math.max(at - 1, 0)]); }
	// Enter in the replace box replaces the selected match; elsewhere it opens it.
	// Enter or Space on Show more presses it, as on any button.
	else if ((e.key === "Enter" || e.key === " ") && document.activeElement && document.activeElement.id === "showMore") { e.preventDefault(); showMore(); }
	else if (e.key === "Enter" && rows.length && document.activeElement === replace) { e.preventDefault(); replaceOne(); }
	else if (e.key === "Enter" && rows.length) { e.preventDefault(); vscode.postMessage({ type: "open", index: active }); }
	else if (e.key === "Escape") { e.preventDefault(); vscode.postMessage({ type: "close" }); }
});
window.addEventListener("blur", () => document.body.classList.add("unfocused"));
window.addEventListener("focus", () => document.body.classList.remove("unfocused"));
query.focus();
query.select();
if (query.value) send();
if (replacing()) replace.focus();
</script><script>${TIP_SCRIPT}</script>${h.previewPane()}</body></html>`;
}

module.exports = { search, rgArgs, ripgrepToJs, charOffset, charOffsets, runRg, replacementFor, matcher, commentRows, parseRemoved, removedLines, pathFilter, removedMatches, oldText, OLD_SCHEME };
