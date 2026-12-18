// Checks the rendered page's find box on the overview and the Actions page:
// Cmd+F, Cmd+G, Shift+Cmd+G and Option+Cmd+C, W or R reach it, it counts and
// steps through the matches, a closed log group with a match opens, and
// Escape closes it; the pages loaded in a hidden window of VS Code's own
// Electron, with their real scripts.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");
const { launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewPage, overviewBody } = require("../overview");
const { actionsPage } = require("../actions");
const media = path.join(__dirname, "..", "media");

const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__posted = window.__posted || []).push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
// A page as the extension draws it, its scripts and styles from the folder
const file = (dir, name, html) => {
	const out = path.join(dir, name);
	fs.writeFileSync(out, html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
	return out;
};

{
	const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
	const keys = Object.fromEntries((pkg.contributes.keybindings || []).filter((k) => /pullRequests\.overview/.test(k.when) && /pullRequests\.actions/.test(k.when)).map((k) => [k.mac || k.key, k.command]));
	check("the overview and the Actions page have the rendered page's find keys", keys, {
		"cmd+f": "pullRequests.find",
		"cmd+g": "pullRequests.findNext",
		"shift+cmd+g": "pullRequests.findPrevious",
		"alt+cmd+c": "pullRequests.toggleMatchCase",
		"alt+cmd+w": "pullRequests.toggleWholeWord",
		"alt+cmd+r": "pullRequests.toggleRegex",
	});
	const extension = fs.readFileSync(path.join(__dirname, "..", "extension.js"), "utf8");
	check("each command is registered", /FIND_COMMANDS\.map\(\(\[command, message\]\) =>\s*vscode\.commands\.registerCommand\(`pullRequests\.\$\{command\}`/.test(extension), true);
}

(async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "find-in-pages-test-"));
	const overview = { number: 9, title: "Add cart", url: "https://github.com/owner/repo/pull/9", state: "OPEN", headOid: "abc1234567", author: "ana", body: "", bodyHtml: "<p>The cart adds tax. Tax is per line.</p>", timeline: [], checks: [], reviewers: [], assignees: [], labels: [], issues: [] };
	const overviewFile = file(dir, "overview.html", overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, body: overviewBody(overview, Date.now(), "main", {}) }));
	const runs = `<header class="top"><h1>Checks of #9</h1></header><ul class="runs"><li><div class="log"><div class="line"><span class="text">Run npm test</span></div><details class="log-group"><summary class="line"><span class="text">Install</span></summary><div class="line"><span class="text">added the needle package</span></div></details></div></li><li><div class="log">${Array.from({ length: 400 }, (_, i) => `<div class="line"><span class="text">${i === 300 ? "the haystack line" : `line ${i}`}</span></div>`).join("")}</div></li></ul>`;
	const actionsFile = file(dir, "actions.html", actionsPage({ cspSource: "", nonce: "n", style: `file://${media}/actions.css`, script: `file://${media}/actions.js`, body: runs }));

	let app;
	let timeout;
	const limit = () =>
		(timeout = setTimeout(() => {
			console.log("  KO  the find tests finished within 60 seconds");
			(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
		}, 60000));
	try {
		app = await launch(overviewFile, { locked: limit });
		const { open, page, type, key } = app;
		const wait = (ms = 60) => page(`await new Promise((r) => setTimeout(r, ${ms}));`);
		const find = (msg) => page(`window.postMessage(${JSON.stringify({ type: "find", ...msg })}, "*"); await new Promise((r) => setTimeout(r, 60)); return true;`);
		const state = () => page(`const box = document.getElementById("find"); return { open: !box.hidden, count: box.querySelector(".count").textContent };`);

		await open(overviewFile);
		await wait();
		check("the overview has the find box, closed", await state(), { open: false, count: "" });
		await find({ action: "open" });
		await type("tax");
		await wait();
		check("Cmd+F opens it and what's typed is found in the page, ignoring case", await state(), { open: true, count: "1 of 2" });
		await find({ action: "next" });
		check("Cmd+G goes to the next match", (await state()).count, "2 of 2");
		await find({ action: "previous" });
		check("Shift+Cmd+G goes back", (await state()).count, "1 of 2");
		await find({ action: "toggle", option: "matchCase" });
		check("Option+Cmd+C matches case", [(await state()).count, await page(`return document.querySelector('#find [data-option="matchCase"]').classList.contains("on");`)], ["1 of 1", true]);
		await page(`window.postMessage({ type: "render", html: document.getElementById("page").innerHTML }, "*"); await new Promise((r) => setTimeout(r, 60)); return true;`);
		check("the page drawn again keeps its matches", (await state()).count, "1 of 1");
		await key("Escape");
		check("Escape closes it", (await state()).open, false);

		await open(actionsFile);
		await wait();
		check("the Actions page has the find box, and no search of its own", await page(`return [!!document.getElementById("find"), !!document.getElementById("search")];`), [true, false]);
		await find({ action: "open" });
		await type("needle");
		await wait();
		check("a match inside a closed log group is found, and its group opens", [(await state()).count, await page(`return document.querySelector("details.log-group").open;`)], ["1 of 1", true]);
		await key("Escape");
		await find({ action: "open" });
		await page(`const input = document.querySelector("#find input"); input.value = ""; return true;`);
		await type("haystack");
		await wait();
		const shown = () =>
			page(`const log = document.querySelectorAll(".log")[1]; const line = [...log.querySelectorAll(".text")].find((t) => t.textContent.includes("haystack")); const l = log.getBoundingClientRect(); const m = line.getBoundingClientRect(); return { count: document.querySelector("#find .count").textContent, inLog: m.top >= l.top && m.bottom <= l.bottom, onScreen: m.top >= 0 && m.bottom <= innerHeight };`);
		check("a match far down a step's log is scrolled into view inside the log and on the screen", await shown(), { count: "1 of 1", inLog: true, onScreen: true });
		await page(`document.querySelectorAll(".log")[1].scrollTop = 0; scrollTo(0, 0); return true;`);
		await find({ action: "next" });
		check("stepping to it again scrolls the log back to it", await shown(), { count: "1 of 1", inLog: true, onScreen: true });
	} catch (err) {
		check("the find tests ran", err.stack, undefined);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
