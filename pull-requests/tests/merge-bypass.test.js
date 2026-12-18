// Checks the overview's merge box offers GitHub's bypass rules box to who may
// merge past the branch's rules: ticking it turns the greyed Merge into Bypass
// rules and merge, which merges as an admin, and unticking puts it back. The
// page is loaded in a hidden window of VS Code's own Electron, with its real
// script.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");
const { launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewPage, overviewBody } = require("../overview");
const { overviewOf } = require("../source-github");
const media = path.join(__dirname, "..", "media");

const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__posted = window.__posted || []).push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const file = (dir, name, html) => {
	const out = path.join(dir, name);
	fs.writeFileSync(out, html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
	return out;
};

const overview = {
	number: 49,
	title: "Add a client",
	url: "https://github.com/owner/repo/pull/49",
	state: "OPEN",
	headOid: "abc1234567",
	author: "ana",
	head: "client",
	base: "main",
	headRefId: "R",
	methods: ["SQUASH"],
	checksState: "SUCCESS",
	mergeState: "BLOCKED",
	reviewDecision: "REVIEW_REQUIRED",
	isAdmin: true,
	body: "",
	bodyHtml: "",
	canEdit: true,
	timeline: [],
	checks: [],
	reviewers: [],
	assignees: [],
	labels: [],
	issues: [],
};
const pageOf = (opts) => overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, ...opts });

(async () => {
	check(
		"who administers the repository is read from GitHub's answer as a repository admin",
		[overviewOf({ number: 1, state: "OPEN", baseRepository: { viewerPermission: "ADMIN" } }).isAdmin, overviewOf({ number: 1, state: "OPEN", baseRepository: { viewerPermission: "WRITE" } }).isAdmin],
		[true, false],
	);

	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "merge-bypass-test-"));
	let app;
	let timeout;
	const limit = () =>
		(timeout = setTimeout(() => {
			console.log("  KO  the bypass tests finished within 60 seconds");
			(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
		}, 60000));
	try {
		const body = overviewBody(overview, Date.now(), "main", { login: "bo" });
		const shown = file(dir, "overview.html", pageOf({ body }));
		app = await launch(shown, { locked: limit });
		const { open, page, resize } = app;
		await resize(900, 900);
		const wait = (ms = 80) => page(`await new Promise((r) => setTimeout(r, ${ms})); return true;`);
		const merge = () =>
			page(`const b = document.querySelector('section.merge [data-act="merge"], section.merge [data-act="mergeAdmin"]'); return [b.textContent, b.disabled, b.dataset.act, b.classList.contains("danger")];`);
		const tick = (on) => page(`const box = document.getElementById("bypass"); if (box.checked !== ${on}) box.click(); return box.checked;`);

		await open(shown);
		await wait();
		check("before the box is ticked, Merge stays greyed", await merge(), ["Merge pull request", true, "merge", false]);
		await tick(true);
		await wait();
		check("ticking bypass rules turns it into Bypass rules and merge, in red, ready to press", await merge(), ["Bypass rules and merge", false, "mergeAdmin", true]);
		await page(`window.postMessage({ type: "render", html: ${JSON.stringify(body)} }, "*"); return true;`);
		await wait();
		check("the page drawn again keeps the box ticked", [await page(`return document.getElementById("bypass").checked;`), (await merge())[0]], [true, "Bypass rules and merge"]);
		await page(`document.querySelector('[data-act="mergeAdmin"]').click(); return true;`);
		await wait();
		check("pressing it asks the extension to merge as an admin, with the method picked", await page(`return window.__posted.filter((m) => m.type === "mergeAdmin").map((m) => [m.method, m.deleteBranch]);`), [["SQUASH", true]]);
		await page(`window.postMessage({ type: "acted", send: window.__posted.map((m) => m.send).filter(Boolean).at(-1), error: "refused" }, "*"); return true;`);
		await wait();
		await tick(false);
		await wait();
		check("unticking it puts the greyed Merge back", await merge(), ["Merge pull request", true, "merge", false]);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
