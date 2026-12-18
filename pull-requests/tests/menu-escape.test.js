// Checks that Escape puts away a comment's ... menu and the reaction picker,
// the keyboard back on the button that opened it, and that the buttons tell a
// screen reader whether they're open. In a hidden window of VS Code's own
// Electron.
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
const comment = { kind: "comment", id: "IC1", subject: "IC1", author: "me", body: "Looks fine", bodyHtml: "<p>Looks fine</p>", at, reactions: [], canEdit: true, canReact: true };
const overview = { id: "PR9", number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", head: "feature/cart", headOid: "abc1234567", author: "ana", body: "Text", bodyHtml: "<p>Text</p>", timeline: [comment], checks: [], reviewers: [], assignees: [], labels: [], issues: [], reactions: [], mergeState: "CLEAN", canReact: true };

(async () => {
	if (!fs.existsSync(BINARY)) {
		console.log("  SKIP  VS Code isn't installed at " + APP);
		return check.done();
	}
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "menu-escape-"));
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
		const wait = `await new Promise((r) => setTimeout(r, 50));`;
		const state = (button) => page(`const b = document.querySelector(${JSON.stringify(button)}); return b ? [b.getAttribute("aria-expanded"), b.nextElementSibling.hidden, document.activeElement === b ? "button" : document.activeElement.closest(".menu, .picker") ? "inside" : document.activeElement.tagName] : "none";`);
		const escape = `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));`;
		for (const [name, button] of [["the ... menu", '.comment[data-id="IC1"] .more'], ["the reaction picker", ".react-add"]]) {
			if ((await state(button)) === "none") {
				check(`${name} is on the page`, false, true);
				continue;
			}
			check(`${name}'s button says it's closed`, (await state(button))[0], "false");
			await page(`document.querySelector(${JSON.stringify(button)}).click(); ${wait} return true;`);
			check(`opened, ${name} says so and the keyboard goes into it`, await state(button), ["true", false, "inside"]);
			await page(`${escape} ${wait} return true;`);
			check(`Escape puts ${name} away, the keyboard back on its button`, await state(button), ["false", true, "button"]);
		}
	} catch (err) {
		check("the page checks ran", err.stack, undefined);
	}
	clearTimeout(timeout);
	if (app) await app.finish();
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
