// Checks that a hidden comment or the environments you opened on the overview
// stay open as it's drawn again, in a hidden window of VS Code's own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewPage, overviewBody } = require("../overview");
const media = path.join(__dirname, "..", "media");
const at = new Date().toISOString();

const comment = (id, more) => ({ kind: "comment", id, author: "me", body: "Looks fine", bodyHtml: "<p>Looks fine</p>", at, reactions: [], canEdit: true, ...more });
const overview = { id: "PR9", number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", head: "feature/cart", headOid: "abc1234567", author: "ana", body: "Old text", bodyHtml: "<p>Old text</p>", timeline: [comment("IC1"), comment("IC2", { minimized: "outdated" })], checks: [], reviewers: [], assignees: [], labels: [], issues: [], reactions: [], mergeState: "CLEAN", deployments: [{ environment: "preview", state: "SUCCESS", at, url: "https://example.com" }] };

(async () => {
	if (!fs.existsSync(BINARY)) {
		console.log("  SKIP  VS Code isn't installed at " + APP);
		return check.done();
	}
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "redraw-keeps-open-"));
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the page checks finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		const body = overviewBody(overview, Date.now(), "main", { login: "me" });
		const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage() {}, setState() {}, getState() {} });</script>`;
		const out = path.join(root, "page.html");
		fs.writeFileSync(out, overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, body }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
		app = await launch(out);
		const { open, page } = app;
		await open(out);
		const render = () => page(`window.postMessage({ type: "render", html: ${JSON.stringify(body)} }, "*"); await new Promise((r) => setTimeout(r, 150)); return true;`);
		await page(`for (const d of document.querySelectorAll("details.minimized, .deployments details")) d.open = true; return true;`);
		await render();
		check("a hidden comment and the environments you opened stay open", await page(`return [...document.querySelectorAll("details.minimized, .deployments details")].map((d) => d.open);`), [true, true]);
	} catch (err) {
		check("the checks ran", err.stack, undefined);
	}
	clearTimeout(timeout);
	if (app) await app.finish();
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
