// Checks Finish Your Review from the pending review's warning: the overview
// opens scrolled to its review box with the cursor in the overall comment,
// whether the page is drawn first from what was saved, from nothing, or was
// already open; the pages loaded in a hidden window of VS Code's own
// Electron, with their real scripts, and the extension's side against a
// stand-in for VS Code.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");
const { launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewPage, overviewBody, Overviews } = require("../overview");
const media = path.join(__dirname, "..", "media");

const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__posted = window.__posted || []).push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const file = (dir, name, html) => {
	const out = path.join(dir, name);
	fs.writeFileSync(out, html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
	return out;
};

// A pull request with a long conversation, so its review box is far below
// the top of the tab
const long = "<p>" + "A long paragraph about the change. ".repeat(40) + "</p>";
const overview = {
	number: 9,
	title: "Add cart",
	url: "https://github.com/owner/repo/pull/9",
	state: "OPEN",
	headOid: "abc1234567",
	author: "ana",
	body: "",
	bodyHtml: long.repeat(6),
	timeline: [],
	checks: [],
	reviewers: [],
	assignees: [],
	labels: [],
	issues: [],
};
const body = overviewBody(overview, Date.now(), "main", { login: "bo" });
const pageOf = (opts) => overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, ...opts });

(async () => {
	{
		check("Overviews.open takes a reviewBox option", /async open\(number, title, column = vscode\.ViewColumn\.Active, \{ reviewBox = false \} = \{\}\)/.test(fs.readFileSync(path.join(__dirname, "..", "overview.js"), "utf8")), true);
		check("the page asked for its review box says so", /<body data-review-box>/.test(pageOf({ body, reviewBox: true })), true);
		check("a page not asked for it doesn't", /data-review-box/.test(pageOf({ body })), false);
	}
	{
		const posted = [];
		const panel = { reveal() {}, webview: { postMessage: (m) => (posted.push(m), true) } };
		const overviews = Object.create(Overviews.prototype);
		overviews.source = () => ({ repo: "owner/repo" });
		overviews.panels = new Map([["owner/repo#9", { panel, refresh: async () => {} }]]);
		await overviews.open(9, "Add cart", undefined, { reviewBox: true });
		check("an overview already open is sent to its review box", posted, [{ type: "reviewBox" }]);
	}

	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-box-scroll-test-"));
	let app;
	let timeout;
	const limit = () =>
		(timeout = setTimeout(() => {
			console.log("  KO  the review box tests finished within 60 seconds");
			(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
		}, 60000));
	try {
		const asked = file(dir, "asked.html", pageOf({ body, reviewBox: true }));
		const plain = file(dir, "plain.html", pageOf({ body }));
		const skeleton = file(dir, "skeleton.html", pageOf({ body: "<header class=\"top\"></header>", reviewBox: true }));
		app = await launch(asked, { locked: limit });
		const { open, page, resize, capture } = app;
		await resize(800, 500);
		const wait = (ms = 80) => page(`await new Promise((r) => setTimeout(r, ${ms})); return true;`);
		const where = () =>
			page(`const seen = (el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }; return { inView: seen(document.getElementById("reviewText")) && seen(document.querySelector('[data-review="COMMENT"]')), scrolled: window.scrollY > 200, typing: document.activeElement && document.activeElement.id };`);

		await open(asked);
		await wait();
		check("an overview opened for its review box shows the box and its buttons, with the cursor in the overall comment", await where(), { inView: true, scrolled: true, typing: "reviewText" });
		const shot = process.env.REVIEW_BOX_SHOT;
		if (shot) fs.writeFileSync(shot, await capture());

		await open(plain);
		await wait();
		check("one opened the usual way stays at the top", await page(`return [window.scrollY, document.activeElement && document.activeElement.id];`), [0, ""]);
		await page(`window.postMessage({ type: "reviewBox" }, "*"); return true;`);
		await wait();
		check("asked once it's open, it goes to its review box", await where(), { inView: true, scrolled: true, typing: "reviewText" });

		await open(skeleton);
		await wait();
		check("drawn from nothing, it waits for a review box", await page(`return !!document.getElementById("reviewText");`), false);
		await page(`window.postMessage({ type: "render", html: ${JSON.stringify(body)} }, "*"); return true;`);
		await wait();
		check("and goes to it once GitHub's answer draws one", await where(), { inView: true, scrolled: true, typing: "reviewText" });
		await page(`document.activeElement.blur(); window.scrollTo(0, 0); window.postMessage({ type: "render", html: ${JSON.stringify(body)} }, "*"); return true;`);
		await wait();
		check("a later drawing doesn't pull the page back to it", await page(`return window.scrollY;`), 0);
	} catch (err) {
		check("the review box tests ran", err.stack, undefined);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	await settle();
	check.done();
})();
