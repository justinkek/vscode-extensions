// Checks that Enter and Space on a pull request row's own button, reached with
// Tab, press that button rather than open the selected row, in a hidden window
// of VS Code's own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
const { listHtml, pageHtml } = load(path.join(__dirname, ".."), fake.vscode);
const media = path.join(__dirname, "..", "media");
const at = new Date().toISOString();

(async () => {
	if (!fs.existsSync(BINARY)) {
		console.log("  SKIP  VS Code isn't installed at " + APP);
		return check.done();
	}
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "list-buttons-keys-"));
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the page checks finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		const pr = (number) => ({ number, title: "Add cart", branch: "b" + number, author: "ana", url: "https://github.com/owner/repo/pull/" + number, created: at, updated: at });
		const list = listHtml([{ id: "open", label: "Open", prs: [pr(1), pr(2)] }], { branch: "b1", login: "me", now: Date.now(), overview: true, worktree: true });
		const html = pageHtml({ cspSource: "", nonce: "n", style: `file://${media}/page.css`, script: `file://${media}/page.js`, keys: `file://${media}/list-keys.js`, list });
		const out = path.join(root, "page.html");
		fs.writeFileSync(out, html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", `<head><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__posted = window.__posted || []).push(m) }, setState() {}, getState() {} });</script>`));
		app = await launch(out);
		const { open, page } = app;
		await open(out);
		const press = (selector, key) =>
			page(
				`document.querySelector('.pr[data-number="1"]').click(); const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); window.__posted = []; const e = new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }); el.dispatchEvent(e); return [document.activeElement === el, e.defaultPrevented, window.__posted.map((m) => [m.type, m.number])];`,
			);
		const github = '.pr[data-number="1"] button[data-action="openOnGitHub"]';
		check("Enter and Space on a row's button, reached with Tab, are the button's own", [await press(github, "Enter"), await press(github, " ")], [[true, false, []], [true, false, []]]);
		const arrow = await press(github, "ArrowDown");
		check("the arrow keys still move the selection from there", [arrow[1], await page(`return document.querySelector(".pr.selected").dataset.number;`)], [true, "2"]);
		const row = await press("#list", "Enter");
		check("and Enter on the list opens the selected row", [row[1], row[2].length], [true, 1]);
	} catch (err) {
		check("the checks ran", err.stack, undefined);
	}
	clearTimeout(timeout);
	if (app) await app.finish();
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
