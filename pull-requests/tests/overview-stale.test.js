// Checks that a refresh GitHub doesn't answer, on an overview already shown,
// says the page may be out of date, with Retry, until one is answered; and
// that a redraw leaves the keyboard on the button it was on. The extension
// against a stand-in for VS Code, the page in a hidden window of VS Code's
// own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { Overviews, overviewPage, overviewBody } = require("../overview");
const media = path.join(__dirname, "..", "media");
const at = new Date().toISOString();

const comment = (id, more) => ({ kind: "comment", id, author: "me", body: "Looks fine", bodyHtml: "<p>Looks fine</p>", at, reactions: [], canEdit: true, ...more });
const overview = (title = "Add cart") => ({ id: "PR9", number: 9, title, url: "https://github.com/owner/repo/pull/9", state: "OPEN", head: "feature/cart", headOid: "abc1234567", author: "ana", body: "Old text", bodyHtml: "<p>Old text</p>", timeline: [comment("IC1"), comment("IC2")], checks: [], reviewers: [], assignees: [], labels: [], issues: [], reactions: [], mergeState: "CLEAN" });

async function extensionSide() {
	const storage = fs.mkdtempSync(path.join(os.tmpdir(), "overview-stale-test-"));
	const context = { extensionUri: fake.vscode.Uri.file("/ext"), globalStorageUri: fake.vscode.Uri.file(storage), subscriptions: [] };
	const answers = [{ overview: overview() }, { error: "no network" }, { overview: overview("Add cart, again") }];
	const source = { repo: "owner/repo", overview: async () => answers.shift() };
	const overviews = new Overviews(context, () => source, () => "main", {});
	await overviews.open(9, "Add cart");
	const page = [...overviews.panels.values()][0];
	const panel = fake.panels.at(-1);
	const opened = panel.posted.length;
	const stale = () => panel.posted.slice(opened).filter((m) => m.type === "stale").map((m) => m.error || null);
	await page.refresh();
	check("a failed refresh of an overview shown says so, keeping what's shown", [stale(), page.overview.title], [["no network"], "Add cart"]);
	panel.receive({ type: "retry" });
	await settle();
	check("Retry asks GitHub again, and an answer takes the line away", [stale(), page.overview.title], [["no network", null], "Add cart, again"]);
	fs.rmSync(storage, { recursive: true, force: true });
}

async function pageSide() {
	if (!fs.existsSync(BINARY)) return console.log("  SKIP  VS Code isn't installed at " + APP);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "overview-stale-page-"));
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the page checks finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		const body = overviewBody(overview(), Date.now(), "main", { login: "me" });
		const HEAD = `<head><script>window.__sent = []; acquireVsCodeApi = () => ({ postMessage(m) { window.__sent.push(m); }, setState() {}, getState() {} });</script>`;
		const out = path.join(root, "page.html");
		fs.writeFileSync(out, overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, body }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
		app = await launch(out);
		const { open, page } = app;
		await open(out);
		const wait = `await new Promise((r) => setTimeout(r, 150));`;
		const render = () => page(`window.postMessage({ type: "render", html: ${JSON.stringify(body)} }, "*"); ${wait} return true;`);
		const line = () => page(`const s = document.getElementById("stale"); return s ? [!s.hidden && s.getBoundingClientRect().height > 0, s.querySelector(".stale-text").textContent] : "no line";`);
		await page(`window.postMessage({ type: "stale", error: "no network" }, "*"); ${wait} return true;`);
		check("the page shows the failed refresh above it, with Retry", await line(), [true, "Couldn't refresh: no network. This may be out of date."]);
		await page(`document.querySelector("#stale button").click(); ${wait} return true;`);
		check("Retry asks the extension again", await page(`return window.__sent.filter((m) => m.type === "retry").length;`), 1);
		await page(`window.postMessage({ type: "stale" }, "*"); ${wait} return true;`);
		check("an answered refresh takes the line away", await line(), [false, ""]);

		const on = () => page(`const a = document.activeElement; const c = a.closest(".comment"); return [a.tagName, a.className, c ? c.dataset.id : ""];`);
		await page(`document.querySelector('.comment[data-id="IC2"] .more').focus(); return true;`);
		const before = await on();
		await render();
		check("a redraw leaves the keyboard on the button it was on", await on(), before);
		check("which is the second comment's, not the first's", before[2], "IC2");
	} catch (err) {
		check("the page checks ran", err.stack, undefined);
	}
	clearTimeout(timeout);
	if (app) await app.finish();
	fs.rmSync(root, { recursive: true, force: true });
}

(async () => {
	await extensionSide();
	await pageSide();
	check.done();
})();
