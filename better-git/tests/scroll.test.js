// The Commits page in the Electron that ships inside VS Code, laid out for
// real in a window nobody sees: Go to HEAD scrolls HEAD's row into the middle
// of the list, and the redraws that follow, as GitHub's answers come in,
// leave it there. Skipped when VS Code isn't installed. Run by
// test-better-git.sh.
const fs = require("fs");
const os = require("os");
const path = require("path");
const page = require("../commits-page");
const { checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

if (!fs.existsSync(BINARY)) {
	console.log("  SKIP  VS Code isn't installed at " + APP);
	process.exit(0);
}

const check = checker();
const media = path.join(__dirname, "..", "media");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "better-git-scroll-"));
const file = path.join(dir, "page.html");
const stub = "<script>window.acquireVsCodeApi = () => ({ postMessage() {}, getState: () => undefined, setState() {} });</script>";
fs.writeFileSync(
	file,
	page
		.pageHtml({ cspSource: "x", nonce: "n", script: `file://${media}/commits.js`, style: `file://${media}/commits.css`, overlay: true })
		.replace(/<meta http-equiv[^>]*>/, "")
		.replace("<script nonce", `${stub}<script nonce`),
);

// 600 commits, 96 a day, HEAD the 421st
const day = 86400;
const HEAD = 420;
const sha = (i) => `c${String(i).padStart(4, "0")}`;
const commits = Array.from({ length: 600 }, (_, i) => ({
	sha: sha(i),
	short: sha(i),
	subject: `change ${i}`,
	author: "Sam",
	email: "sam@example.com",
	time: 500 * day - i * 900,
	parents: i + 1 < 600 ? [sha(i + 1)] : [],
	pushed: true,
	refs: i === HEAD ? [{ name: "HEAD", kind: "head" }] : [],
}));
const rows = (from, to, extra = {}) =>
	JSON.stringify({ type: "rows", groups: page.groups(commits.slice(from, to), undefined, 501 * day), width: 1, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {}, centre: 1, ...extra });
const frame = "await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 300))));";
const headInView = `const n = document.querySelector('.commit[data-sha="${sha(HEAD)}"]'); const r = n && n.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight;`;

(async () => {
	const w = await launch(file);
	try {
		await w.open();
		await w.resize(1000, 900);
		// The newest commits loaded, HEAD not among them, and the list scrolled
		await w.page(`window.postMessage(${rows(0, 150)}, "*"); ${frame} scrollTo(0, 3000); ${frame}`);
		// Go to HEAD: the window around HEAD loaded, then scrolled to
		await w.page(`window.postMessage(${rows(HEAD - 50, HEAD + 100)}, "*"); window.postMessage(${rows(HEAD - 50, HEAD + 100, { reveal: sha(HEAD) })}, "*"); ${frame}`);
		check("Go to HEAD scrolls HEAD's row onto the screen", await w.page(headInView), true);
		await w.page(`window.postMessage(${rows(HEAD - 50, HEAD + 100)}, "*"); ${frame}`);
		await w.page(`window.postMessage(${rows(HEAD - 50, HEAD + 100)}, "*"); ${frame}`);
		check("the redraws after it leave HEAD's row on the screen", await w.page(headInView), true);
	} finally {
		await w.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
