const childProcess = require("child_process");
const { git } = require("../shared/git");
const { textOf } = require("../shared/text-of");
const { at } = require("../shared/ago");
const { refreshGate } = require("../shared/refresh-gap");
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const path = require("path");
const vscode = require("vscode");

// IntelliJ's Annotate: a column before each line with the author's avatar,
// the date and the author, faint and smaller than the code. Hovering the
// column shows the commit, and the lines of the cursor's commit get a faint
// blue. Unsaved and uncommitted lines say so, and the column follows edits.

const NOT_COMMITTED = "0".repeat(40);
const AUTHOR_WIDTH = 10;
// How long after a keystroke the column is worked out again
const EDIT_MS = 400;
const AVATAR_SIZE = 32;
// The avatar's space before the date, drawn as the column's background: its
// CSS, as the editor lets a decoration add it
const AVATAR_CSS =
	"none; padding-left: 22px; background-position: 4px center; background-size: 14px 14px; background-repeat: no-repeat;";

// The date and author's CSS: as tall as the line, so its shade and the line
// beside the code run on from one line to the next without a gap
function textCss(lineHeight) {
	return `none; display: inline-block; height: 100%; line-height: ${lineHeight}px; font-size: 11px; white-space: pre; vertical-align: top;`;
}

// The editor's line height in pixels, worked out as VS Code does from
// editor.lineHeight: 0 for 1.5 times the font size, under 8 for a multiple of it
function lineHeightOf(document) {
	const config = vscode.workspace.getConfiguration("editor", document);
	const fontSize = config.get("fontSize") || 14;
	const lineHeight = config.get("lineHeight") || 0;
	if (lineHeight === 0) return Math.round(fontSize * 1.5);
	if (lineHeight < 8) return Math.round(fontSize * lineHeight);
	return lineHeight;
}

// git blame's porcelain output as one entry per line of the file, in order:
// { sha, author, email, time, summary }, shared by every line of a commit
function parsePorcelain(text) {
	const commits = new Map();
	const lines = [];
	let current;
	for (const line of text.split("\n")) {
		const header = line.match(/^([0-9a-f]{40}) \d+ (\d+)/);
		if (header) {
			const sha = header[1];
			if (!commits.has(sha)) commits.set(sha, { sha, author: "", email: "", time: 0, summary: "" });
			current = { commit: commits.get(sha), line: Number(header[2]) - 1 };
			continue;
		}
		if (!current) continue;
		if (line.startsWith("\t")) {
			lines[current.line] = current.commit;
			continue;
		}
		const space = line.indexOf(" ");
		const key = space < 0 ? line : line.slice(0, space);
		const value = space < 0 ? "" : line.slice(space + 1);
		if (key === "author") current.commit.author = value;
		else if (key === "author-mail") current.commit.email = value.replace(/^<|>$/g, "");
		else if (key === "author-time") current.commit.time = Number(value);
		else if (key === "summary") current.commit.summary = value;
		// The file's path in the commit, and in the commit before it, as the
		// commit's changes compare them
		else if (key === "filename") current.commit.path = value;
		else if (key === "previous") current.commit.previous = { sha: value.slice(0, 40), path: value.slice(41) };
	}
	return lines;
}

const committed = (commit) => !!commit && commit.sha !== NOT_COMMITTED;

// "2026-05-29", in your own time zone
function dateOf(seconds) {
	const d = new Date(seconds * 1000);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// A name padded with spaces or cut with … to exactly `width` characters
function fit(text, width) {
	const chars = [...text];
	return chars.length > width ? chars.slice(0, width - 1).join("") + "…" : text + " ".repeat(width - chars.length);
}

function columnText(commit) {
	const width = 10 + 1 + AUTHOR_WIDTH;
	if (!committed(commit)) return fit("not committed", width);
	return `${dateOf(commit.time)} ${fit(commit.author, AUTHOR_WIDTH)}`;
}

// The hover's Markdown: who, when, the full message and the short sha, then
// the links under it
function hoverText(commit, message, links = []) {
	if (!committed(commit)) return ["**Not committed yet**", ...links].join("\n\n");
	const when = at(commit.time * 1000);
	const body = (message || commit.summary).trim().replace(/[\\`*_{}[\]()#+\-.!<>|]/g, "\\$&").replace(/\n/g, "  \n");
	return [`**${commit.author}**, ${when}`, body, `\`${commit.sha.slice(0, 7)}\``, ...links].join("\n\n");
}

// The hover's links: Open Changes, Copy Commit SHA and, when origin is on
// GitHub, Open Commit on GitHub
const LINK_COMMANDS = ["betterGit.openBlameChanges", "betterGit.copyBlameSha", "betterGit.openBlameCommitOnGitHub"];
function hoverLinks(key, commit, github) {
	const link = (title, command, ...args) => `[${title}](command:${command}?${encodeURIComponent(JSON.stringify(args))})`;
	if (!committed(commit)) return [link("Open Changes", LINK_COMMANDS[0], key, commit.sha)];
	return [
		[
			link("Open Changes", LINK_COMMANDS[0], key, commit.sha),
			link("Copy Commit SHA", LINK_COMMANDS[1], commit.sha),
			...(github ? [link("Open Commit on GitHub", LINK_COMMANDS[2], github)] : []),
		].join(" | "),
	];
}

// A file as a commit has it, for the diff Open Changes shows: the path is the
// file's in that commit, so the diff knows its language, and no sha is an
// empty file, for a commit that added it
const SHOW_SCHEME = "better-git-show";
function showUri(cwd, sha, file) {
	return vscode.Uri.from({ scheme: SHOW_SCHEME, path: `/${file}`, query: JSON.stringify({ cwd, sha }) });
}
function showText(uri) {
	const { cwd, sha } = JSON.parse(uri.query);
	if (!sha) return Promise.resolve("");
	const file = uri.path.slice(1);
	const read = new Promise((resolve) =>
		childProcess.execFile("git", ["-C", cwd, "show", `${sha}:${file}`], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (err, out) => resolve(err ? "" : textOf(Buffer.from(out)))),
	);
	return read.then(async (text) => {
		if (text) return text;
		// A submodule, whose commit isn't in this repository
		const entry = await git(cwd, ["--literal-pathspecs", "ls-tree", "--full-tree", sha, "--", file], { quiet: true });
		const [, module] = /^160000 commit (\w+)/.exec(entry || "") || [];
		return module ? `Subproject commit ${module}\n` : text;
	});
}

// origin's URL, or "" when there is none
function originOf(file) {
	return git(path.dirname(file), ["remote", "get-url", "origin"], { quiet: true });
}

// Where GitHub keeps the avatar of a commit's email: a GitHub noreply address
// names its account, any other email is looked up
function avatarUrl(email) {
	const noreply = email.match(/^(\d+)\+[^@]+@users\.noreply\.github\.com$/i);
	if (noreply) return `https://avatars.githubusercontent.com/u/${noreply[1]}?s=${AVATAR_SIZE}`;
	return `https://avatars.githubusercontent.com/u/e?email=${encodeURIComponent(email)}&s=${AVATAR_SIZE}`;
}

function initials(name) {
	const words = name.trim().split(/\s+/).filter(Boolean);
	if (!words.length) return "";
	return (words.length === 1 ? [...words[0]].slice(0, 1) : [[...words[0]][0], [...words.at(-1)][0]]).join("").toUpperCase();
}

// A round avatar with the author's initials, or a plain dot with none, in a
// colour picked from their email
function initialsSvg(name, email) {
	const hue = parseInt(crypto.createHash("sha1").update(email || name).digest("hex").slice(0, 4), 16) % 360;
	const text = initials(name).replace(/[<>&"]/g, "");
	const letters = text
		? `<text x="16" y="21" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#fff">${text}</text>`
		: "";
	return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16" fill="hsl(${hue},35%,45%)"/>${letters}</svg>`;
}

// An image at an https address, following redirects, as { type, data }, or
// undefined when there is none. Rejects when the server couldn't be asked or
// couldn't answer, as with no network
function download(url, redirects = 3) {
	return new Promise((resolve, reject) => {
		const request = https.get(url, { timeout: 10000 }, (res) => {
			if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
				res.resume();
				return resolve(download(new URL(res.headers.location, url).toString(), redirects - 1));
			}
			if (res.statusCode >= 500 || res.statusCode === 429 || res.statusCode === 403) {
				res.resume();
				return reject(new Error(`HTTP ${res.statusCode}`));
			}
			const type = String(res.headers["content-type"] || "");
			if (res.statusCode !== 200 || !type.startsWith("image/")) {
				res.resume();
				return resolve(undefined);
			}
			const chunks = [];
			res.on("data", (c) => chunks.push(c));
			res.on("end", () => resolve({ type, data: Buffer.concat(chunks) }));
			res.on("error", reject);
		});
		request.on("timeout", () => request.destroy(new Error("timed out")));
		request.on("error", reject);
	});
}

// Avatars by email, kept on disk so each is asked of GitHub once: the
// GitHub one, else the initials. get() answers at once with what is known,
// and calls back when a download lands.
class Avatars {
	constructor(folder, fetch = download) {
		this.folder = folder;
		this.fetch = fetch;
		this.known = new Map();
		this.waiting = new Map();
		this.landed = new Map();
		try {
			fs.mkdirSync(this.folder, { recursive: true });
		} catch {
			this.folder = undefined;
		}
	}
	file(email, ext) {
		return path.join(this.folder, crypto.createHash("sha1").update(email.toLowerCase()).digest("hex") + ext);
	}
	// The avatar's file now, if on disk; else the initials while GitHub is asked.
	// Everyone waiting on the same email is called back when it lands.
	get(name, email, landed) {
		const key = email.toLowerCase();
		if (landed && this.waiting.has(key)) this.landed.get(key).add(landed);
		if (this.known.has(key)) return this.known.get(key);
		const png = this.file(email, ".png");
		if (fs.existsSync(png)) return this.remember(key, png);
		const fallback = this.file(email, ".svg");
		if (!fs.existsSync(fallback)) fs.writeFileSync(fallback, initialsSvg(name, email));
		// A lookup that found nothing is marked, and not asked again
		if (email && !fs.existsSync(this.file(email, ".none"))) {
			this.landed.set(key, new Set(landed ? [landed] : []));
			this.waiting.set(
				key,
				Promise.resolve(this.fetch(avatarUrl(email)))
					.then((image) => {
						const callbacks = this.landed.get(key);
						this.waiting.delete(key);
						this.landed.delete(key);
						if (!image) return fs.writeFileSync(this.file(email, ".none"), "");
						fs.writeFileSync(png, image.data);
						this.remember(key, png);
						for (const callback of callbacks) callback();
					})
					.catch(() => {
						// Asked again the next time it's wanted
						this.waiting.delete(key);
						this.landed.delete(key);
						this.known.delete(key);
					}),
			);
		}
		return this.remember(key, fallback);
	}
	remember(key, file) {
		this.known.set(key, file);
		return file;
	}
	// The avatar as a round image at a data: address, which both the editor's
	// CSS and a web page can show; "" when the avatars folder can't be made or
	// written, so the column draws with no avatar rather than not at all
	dataUrl(name, email, landed) {
		if (!this.folder) return "";
		let file, bytes;
		try {
			file = this.get(name, email, landed);
			if (this.urls && this.urls.has(file)) return this.urls.get(file);
			bytes = fs.readFileSync(file);
		} catch {
			return "";
		}
		let svg = bytes.toString("utf8");
		if (!file.endsWith(".svg")) {
			const type = bytes[0] === 0xff ? "image/jpeg" : bytes[0] === 0x47 ? "image/gif" : "image/png";
			svg =
				'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><clipPath id="c"><circle cx="16" cy="16" r="16"/></clipPath>' +
				`<image width="32" height="32" clip-path="url(#c)" href="data:${type};base64,${bytes.toString("base64")}"/></svg>`;
		}
		const url = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
		(this.urls = this.urls || new Map()).set(file, url);
		return url;
	}
}

// git blame for a file's text as it is now, saved or not: one entry per
// line, see parsePorcelain. Rejects when git can't blame it.
function blameText(file, text) {
	return new Promise((resolve, reject) => {
		const child = childProcess.execFile(
			"git",
			["blame", "--porcelain", "--contents", "-", "--", path.basename(file)],
			{ cwd: path.dirname(file), maxBuffer: 64 * 1024 * 1024 },
			(err, out, stderr) => (err ? reject(new Error((stderr || err.message).trim())) : resolve(parsePorcelain(out))),
		);
		// git can end before it has read the text, as outside a repository: its
		// own message says why
		child.stdin.on("error", () => {});
		child.stdin.end(text);
	});
}

// Each commit's full message, by sha
function messages(file, shas) {
	const wanted = shas.filter((s) => s !== NOT_COMMITTED);
	if (!wanted.length) return Promise.resolve(new Map());
	return git(path.dirname(file), ["show", "--no-patch", "--format=%H%x1f%B%x1e", ...wanted], { quiet: true, trim: false }).then(
		(out) =>
			new Map(
				out
					.split("\x1e")
					.map((r) => r.replace(/^\n/, "").split("\x1f"))
					.filter((r) => r.length === 2),
			),
	);
}

// Each commit's blue for a web page: its column's background and the line
// beside the content, at the strength text files give it
function shades(lines) {
	const strength = ages(lines);
	const blue = {};
	for (const c of lines) blue[c.sha] = { background: shade(strength(c)), line: edge(strength(c)) };
	return blue;
}

// A file's blame for a web page: per line, from 1, the date, author, avatar,
// hover and the blue by age that text files' column has, with the newest
// commit counting for a block
async function blameLines(file, text, avatars) {
	const lines = await blameText(file, text);
	const blue = shades(lines.filter(Boolean));
	const shas = [...new Set(lines.filter(Boolean).map((c) => c.sha))];
	const full = await messages(file, shas);
	const commits = {};
	for (const sha of shas) {
		const c = lines.find((l) => l && l.sha === sha);
		commits[sha] = {
			sha,
			time: committed(c) ? c.time : Number.MAX_SAFE_INTEGER,
			text: columnText(c),
			hover: committed(c)
				? `${c.author}, ${at(c.time * 1000)}\n\n${(full.get(sha) || c.summary).trim()}\n\n${sha.slice(0, 7)}`
				: "Not committed yet",
			avatar: committed(c) ? avatars.dataUrl(c.author, c.email) : undefined,
			...blue[sha],
		};
	}
	return { lines: lines.map((c) => (c ? c.sha : undefined)), commits };
}

// The newest commit among lines start to end, from 1
function newestOf(blame, start, end) {
	let best;
	for (let n = start; n <= end; n++) {
		const c = blame.commits[blame.lines[n - 1]];
		if (c && (!best || c.time > best.time)) best = c;
	}
	return best;
}

// The column's background for a strength from 0 to 1: a dark blue at 10% for
// the oldest commits up to solid for the newest, as IntelliJ's Annotate shades
// it, dark enough that the text stays readable on it
function shade(strength) {
	return `rgba(45, 79, 138, ${Math.round((0.1 + 0.9 * strength) * 100) / 100})`;
}

// The line between the column and the code: a lighter blue, so it shows
// against even the newest commit's solid shade
function edge(strength) {
	return `rgba(64, 120, 210, ${Math.round((0.4 + 0.6 * strength) * 100) / 100})`;
}

// How strong each commit's shade is, from 0 for the file's oldest day to 1 for
// its newest, in even steps by the order of the days its commits were made on,
// so every commit from one day looks the same; a line not committed yet is 1
function ages(lines) {
	const days = [...new Set(lines.filter(committed).map((c) => dateOf(c.time)))].sort();
	const rank = new Map(days.map((day, n) => [day, n]));
	return (commit) => {
		if (!committed(commit) || days.length < 2) return 1;
		return Math.round((rank.get(dateOf(commit.time)) / (days.length - 1)) * 100) / 100;
	};
}

// The column on the files you annotate, kept per file until closed
class Annotations {
	// githubUrl(origin, sha): the commit's page on GitHub, or nothing
	constructor(context, githubUrl = () => undefined) {
		this.githubUrl = githubUrl;
		this.origins = new Map();
		this.cursors = new WeakMap();
		this.annotated = new Set();
		this.blames = new Map();
		// The last blame asked for of each file, so one answered late, or after
		// its file's column was closed, is dropped
		this.asked = new Map();
		this.timers = new Map();
		this.focused = refreshGate();
		this.messages = new Map();
		this.bySha = new Map();
		this.lit = new WeakMap();
		// What each editor was last drawn from, and each file's built decorations
		this.drawn = new WeakMap();
		this.builds = new Map();
		this.stamp = 0;
		this.avatars = new Avatars(path.join(context.globalStorageUri.fsPath, "avatars"));
		// One redraw of every annotated file when an avatar lands, however many
		// lines and files wait on it
		this.redrawAll = () => (this.stale(), this.drawAll());
		// The column's types, one per avatar, so each image is in the editor's
		// CSS once rather than once per line; "" is the type with no avatar
		this.types = new Map();
		this.typeOf("");
		this.highlightType = vscode.window.createTextEditorDecorationType({
			isWholeLine: true,
			backgroundColor: new vscode.ThemeColor("betterGit.blameHighlight"),
			overviewRulerColor: new vscode.ThemeColor("betterGit.blameHighlightRuler"),
			overviewRulerLane: vscode.OverviewRulerLane && vscode.OverviewRulerLane.Right,
		});
		context.subscriptions.push(
			this.highlightType,
			{ dispose: () => this.types.forEach((type) => type.dispose()) },
			vscode.window.onDidChangeVisibleTextEditors(() => this.drawAll()),
			vscode.window.onDidChangeTextEditorSelection((e) => {
				this.clicked(e);
				this.highlight(e.textEditor);
			}),
			vscode.workspace.registerTextDocumentContentProvider(SHOW_SCHEME, { provideTextDocumentContent: showText }),
			vscode.commands.registerCommand(LINK_COMMANDS[0], (key, sha) => {
				const commit = (this.blames.get(key) || []).find((c) => c && c.sha === sha);
				if (commit) return this.openChanges(key, commit);
			}),
			vscode.commands.registerCommand(LINK_COMMANDS[1], (sha) => vscode.env.clipboard.writeText(sha)),
			vscode.commands.registerCommand(LINK_COMMANDS[2], (url) => vscode.env.openExternal(vscode.Uri.parse(url))),
			vscode.workspace.onDidChangeTextDocument((e) => this.soon(e.document)),
			vscode.workspace.onDidSaveTextDocument((d) => this.refresh(d)),
			vscode.workspace.onDidCloseTextDocument((d) => this.forget(d.uri)),
			vscode.workspace.onDidOpenTextDocument((d) => this.annotated.has(this.key(d.uri)) && this.open(d.uri)),
			vscode.window.onDidChangeWindowState((e) => e.focused && this.focused() && this.refreshAll()),
			{ dispose: () => this.timers.forEach(clearTimeout) },
		);
		this.publish();
	}
	key(uri) {
		return uri.toString();
	}
	// The column's type for an avatar's data: address, made the first time
	typeOf(avatar) {
		if (!this.types.has(avatar))
			this.types.set(
				avatar,
				vscode.window.createTextEditorDecorationType({
					before: {
						textDecoration: `${AVATAR_CSS}${avatar ? ` background-image: url("${avatar}");` : ""}`,
						color: new vscode.ThemeColor("betterGit.blameForeground"),
						backgroundColor: new vscode.ThemeColor("betterGit.blameBackground"),
						margin: "0 12px 0 0",
					},
				}),
			);
		return this.types.get(avatar);
	}
	editorsOf(key) {
		return (vscode.window.visibleTextEditors || []).filter((e) => this.key(e.document.uri) === key);
	}
	// The line-number menu's Annotate and Close Annotations follow this list
	publish() {
		vscode.commands.executeCommand("setContext", "betterGit.annotated", [...this.annotated]);
	}
	ask(key) {
		const mine = {};
		this.asked.set(key, mine);
		return () => this.asked.get(key) === mine;
	}
	async open(uri) {
		if (!uri || uri.scheme !== "file") return;
		const key = this.key(uri);
		this.annotated.add(key);
		this.publish();
		const latest = this.ask(key);
		const doc = (vscode.workspace.textDocuments || []).find((d) => this.key(d.uri) === key);
		try {
			const text = doc ? doc.getText() : fs.readFileSync(uri.fsPath, "utf8");
			if (!this.origins.has(key)) this.origins.set(key, await originOf(uri.fsPath));
			const lines = await blameText(uri.fsPath, text);
			if (!latest()) return;
			this.blames.set(key, lines);
		} catch (err) {
			if (!latest()) return;
			this.close(uri);
			return vscode.window.showInformationMessage(`Can't annotate ${path.basename(uri.fsPath)}: ${err.message.split("\n")[0]}`);
		}
		this.draw(key);
		await this.fetchMessages(key);
	}
	close(uri) {
		if (!uri) return;
		const key = this.key(uri);
		this.annotated.delete(key);
		this.asked.delete(key);
		this.blames.delete(key);
		this.bySha.delete(key);
		this.builds.delete(key);
		this.publish();
		for (const editor of this.editorsOf(key)) {
			for (const type of [...this.types.values(), this.highlightType]) editor.setDecorations(type, []);
			this.lit.delete(editor);
			this.drawn.delete(editor);
		}
	}
	// A closed file's blame goes, so opening it again blames it afresh rather
	// than showing what it was before a pull or checkout; it stays annotated
	forget(uri) {
		const key = this.key(uri);
		this.asked.delete(key);
		this.blames.delete(key);
		this.bySha.delete(key);
		this.builds.delete(key);
		this.origins.delete(key);
		clearTimeout(this.timers.get(key));
		this.timers.delete(key);
	}
	drawAll() {
		for (const key of this.annotated) this.draw(key);
	}
	// Every column drawn again, when an avatar lands or a hover's message
	// arrives, rather than only where the blame or the text changed
	stale() {
		this.stamp++;
	}
	// The column for each editor of the file, set only on an editor whose blame,
	// text or avatars changed since it was last drawn; the decorations are
	// built once per blame, text version and stamp, however many editors show it
	draw(key) {
		const lines = this.blames.get(key);
		if (!lines) return;
		for (const editor of this.editorsOf(key)) {
			const now = { lines, version: editor.document.version, stamp: this.stamp };
			const last = this.drawn.get(editor);
			if (last && last.lines === now.lines && last.version === now.version && last.stamp === now.stamp) continue;
			for (const [type, decorations] of this.built(key, lines, editor.document)) editor.setDecorations(type, decorations);
			this.drawn.set(editor, now);
			this.lit.delete(editor);
			this.highlight(editor);
		}
	}
	built(key, lines, document) {
		const kept = this.builds.get(key);
		if (kept && kept.lines === lines && kept.version === document.version && kept.stamp === this.stamp) return kept.byType;
		const bySha = new Map();
		lines.forEach((commit, n) => {
			if (!committed(commit)) return;
			if (!bySha.has(commit.sha)) bySha.set(commit.sha, []);
			bySha.get(commit.sha).push(new vscode.Range(n, 0, n, 0));
		});
		this.bySha.set(key, bySha);
		const brightness = ages(lines);
		const byType = new Map([...this.types.values()].map((type) => [type, []]));
		const lineHeight = lineHeightOf(document);
		lines.forEach((commit, n) => {
			if (n >= document.lineCount) return;
			const avatar = committed(commit) ? this.avatars.dataUrl(commit.author, commit.email, this.redrawAll) : "";
			const type = this.typeOf(avatar);
			if (!byType.has(type)) byType.set(type, []);
			byType.get(type).push({
				range: new vscode.Range(n, 0, n, 0),
				hoverMessage: this.hover(key, commit),
				renderOptions: {
					before: {
						contentText: columnText(commit).replace(/ /g, "\u00a0"),
						backgroundColor: shade(brightness(commit)),
						// A line between the column and the code, in a lighter blue
						textDecoration: `${textCss(lineHeight)} border-right: 2px solid ${edge(brightness(commit))};`,
					},
				},
			});
		});
		this.builds.set(key, { lines, version: document.version, stamp: this.stamp, byType });
		return byType;
	}
	// The hover's text, with the commit's full message once git has given it
	hover(key, commit) {
		if (!commit) return undefined;
		const github = committed(commit) && this.githubUrl(this.origins.get(key) || "", commit.sha);
		const md = new vscode.MarkdownString(hoverText(commit, this.messages.get(commit.sha), hoverLinks(key, commit, github)));
		md.isTrusted = { enabledCommands: LINK_COMMANDS };
		return md;
	}
	// The full message of every commit in the file git hasn't given yet, in one
	// git run, then one redraw. A commit git gives none for is asked again the
	// next time.
	async fetchMessages(key) {
		const lines = this.blames.get(key) || [];
		const wanted = [...new Set(lines.filter((c) => committed(c) && !this.messages.has(c.sha)).map((c) => c.sha))];
		if (!wanted.length) return;
		for (const sha of wanted) this.messages.set(sha, undefined);
		const found = await this.lookUp(vscode.Uri.parse(key).fsPath, wanted);
		for (const sha of wanted) {
			if (found.has(sha)) this.messages.set(sha, found.get(sha));
			else this.messages.delete(sha);
		}
		if (found.size) {
			this.stale();
			this.draw(key);
		}
	}
	lookUp(file, shas) {
		return messages(file, shas);
	}
	// A click on the column opens its line's commit. The column sits before the
	// line's text, so a click on it puts the cursor at the line's start: a mouse
	// click that lands there opens the commit, and the cursor goes back to
	// where it was
	clicked(e) {
		const editor = e.textEditor;
		const before = this.cursors.get(editor);
		this.cursors.set(editor, e.selections);
		const key = this.key(editor.document.uri);
		const lines = this.annotated.has(key) && this.blames.get(key);
		const [at] = e.selections;
		if (!lines || e.kind !== vscode.TextEditorSelectionChangeKind.Mouse || e.selections.length !== 1) return;
		if (!at.isEmpty || at.active.character !== 0 || !lines[at.active.line]) return;
		if (before) {
			editor.selections = before;
			this.cursors.set(editor, before);
		}
		this.openChanges(key, lines[at.active.line]);
	}
	// The commit's changes to the file, as a diff of the file before and after
	// it; a line not committed yet shows the file's own changes
	openChanges(key, commit) {
		const uri = vscode.Uri.parse(key);
		if (!committed(commit)) return vscode.commands.executeCommand("git.openChange", uri);
		const cwd = path.dirname(uri.fsPath);
		const before = commit.previous ? showUri(cwd, commit.previous.sha, commit.previous.path) : showUri(cwd, "", commit.path);
		const title = `${path.basename(uri.fsPath)} (${commit.sha.slice(0, 7)})`;
		return vscode.commands.executeCommand("vscode.diff", before, showUri(cwd, commit.sha, commit.path), title);
	}
	// The lines from the same commit as the cursor's line, in faint blue, set
	// again only when the cursor moves onto another commit
	highlight(editor) {
		const key = this.key(editor.document.uri);
		const lines = this.annotated.has(key) && this.blames.get(key);
		if (!lines) return;
		const at = lines[editor.selection ? editor.selection.active.line : 0];
		const sha = committed(at) ? at.sha : "";
		const last = this.lit.get(editor);
		if (last && last.lines === lines && last.sha === sha) return;
		this.lit.set(editor, { lines, sha });
		editor.setDecorations(this.highlightType, (sha && (this.bySha.get(key) || new Map()).get(sha)) || []);
	}
	// Worked out again a moment after an edit
	soon(document) {
		const key = this.key(document.uri);
		if (!this.annotated.has(key)) return;
		clearTimeout(this.timers.get(key));
		this.timers.set(key, setTimeout(() => this.refresh(document), EDIT_MS));
	}
	async refresh(document) {
		const key = this.key(document.uri);
		if (!this.annotated.has(key)) return;
		const latest = this.ask(key);
		try {
			const lines = await blameText(document.uri.fsPath, document.getText());
			if (!latest()) return;
			this.blames.set(key, lines);
			this.draw(key);
			await this.fetchMessages(key);
		} catch {}
	}
	// A commit made elsewhere shows when you come back to the window, at most
	// once every REFRESH_GAP_MS
	refreshAll() {
		for (const key of this.annotated) {
			const doc = (vscode.workspace.textDocuments || []).find((d) => this.key(d.uri) === key);
			if (doc) this.refresh(doc);
		}
	}
}

module.exports = {
	Annotations,
	Avatars,
	parsePorcelain,
	columnText,
	hoverText,
	hoverLinks,
	showUri,
	showText,
	avatarUrl,
	initials,
	initialsSvg,
	blameText,
	blameLines,
	newestOf,
	ages,
	shade,
	edge,
	shades,
	textCss,
	lineHeightOf,
	dateOf,
	fit,
	NOT_COMMITTED,
};
