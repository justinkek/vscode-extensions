// Checks the Actions page's script in the hidden window the Markdown page
// tests use (see markdown-diff/tests/page-window.js): a log group you opened
// stays the one open when the page is drawn again with another log loaded
// above it, as it is each time a run is asked for again. Skipped when VS Code
// isn't installed.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { actionsBody, actionsPage, stepLogs } = require("../actions");

const job = {
	id: 21,
	name: "test",
	status: "completed",
	conclusion: "failure",
	url: "https://github.com/owner/repo/actions/runs/11/job/21",
	startedAt: "2026-11-12T10:00:00Z",
	completedAt: "2026-11-12T10:03:00Z",
	steps: [
		{ number: 1, name: "Install", status: "completed", conclusion: "success", startedAt: "2026-11-12T10:00:00Z", completedAt: "2026-11-12T10:01:00Z" },
		{ number: 2, name: "Run tests", status: "completed", conclusion: "failure", startedAt: "2026-11-12T10:01:00Z", completedAt: "2026-11-12T10:03:00Z" },
	],
};
const log = [
	"2026-11-12T10:00:01.000Z ##[group]Install packages",
	"2026-11-12T10:00:02.000Z added 12 packages",
	"2026-11-12T10:00:03.000Z ##[endgroup]",
	"2026-11-12T10:01:01.000Z ##[group]Run npm test",
	"2026-11-12T10:01:02.000Z 3 tests failed",
	"2026-11-12T10:01:03.000Z ##[endgroup]",
].join("\n");
const run = { id: 11, name: "CI", status: "completed", conclusion: "failure", sha: "abc1234567", url: "https://github.com/owner/repo/actions/runs/11" };
const target = { sha: "abc1234567", number: 7 };
const view = (open) => ({ runs: [run], jobs: new Map([[11, [job]]]), logs: new Map([[21, { steps: stepLogs(log, job.steps) }]]), open: new Set(open) });
// Run tests open alone, then Install opened above it as well
const before = actionsBody(target, view(["run:11", "job:21", "step:21:2"]));
const after = actionsBody(target, view(["run:11", "job:21", "step:21:1", "step:21:2"]));

const media = path.join(__dirname, "..", "media");
const html = actionsPage({ cspSource: "file:", nonce: "test", style: `file://${media}/actions.css`, script: `file://${media}/actions.js`, body: before })
	.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
	.replace("<head>", '<head><script>window.acquireVsCodeApi = () => ({ postMessage: (m) => (window.__posted = window.__posted || []).push(m), getState: () => undefined, setState: () => {} });</script>');

if (!fs.existsSync(BINARY)) {
	console.log("  SKIP  VS Code isn't installed at " + APP);
	check.done();
} else {
	(async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pr-actions."));
		const file = path.join(dir, "actions.html");
		fs.writeFileSync(file, html);
		let app;
		let timeout;
		const limit = () =>
			(timeout = setTimeout(() => {
				console.log("  KO  the Actions page checks finished within 60 seconds");
				(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
			}, 60000));
		try {
			app = await launch(file, { locked: limit });
			const { open, page } = app;
			await open();
			const openGroups = () => page(`return [...document.querySelectorAll("details.log-group")].filter((d) => d.open).map((d) => d.querySelector("summary .text").textContent);`);
			await page(`document.querySelector("details.log-group").open = true;`);
			const opened = await openGroups();
			await page(`window.postMessage({ type: "render", html: ${JSON.stringify(after)} }, "*"); await new Promise((r) => setTimeout(r, 100));`);
			check(
				"a log group you opened stays the one open when the page is drawn again with another step's log above it",
				[opened, await openGroups()],
				[["Run npm test"], ["Run npm test"]],
			);

			// The keyboard's place and a log's own scroll
			const draw = (html) => page(`window.postMessage({ type: "render", html: ${JSON.stringify(html)} }, "*"); await new Promise((r) => setTimeout(r, 100)); return true;`);
			const long = { ...view(["run:11", "job:21", "step:21:2"]), logs: new Map([[21, { steps: new Map([[2, Array.from({ length: 400 }, (_, n) => "line " + n)]]) }]]) };
			const longBody = actionsBody(target, long);
			await draw(longBody);
			const at = () => page(`const a = document.activeElement; return [a.dataset.toggle || a.dataset.act || a.tagName, Math.round(document.querySelector(".log").scrollTop)];`);
			await page(`document.querySelector(".log").scrollTop = 900; document.querySelector('[data-toggle="job:21"]').focus(); return true;`);
			const placed = await at();
			await draw(longBody);
			check("the row the keyboard is on and where a log is scrolled to stay as the page is drawn again", [placed, await at()], [["job:21", 900], ["job:21", 900]]);
			await page(`document.activeElement.blur(); return true;`);
			await draw(longBody);
			check("with nothing focused, a redraw focuses nothing", (await at())[0], "BODY");
			await draw(after);

			// Enter and Space on a button or link in a row are the button's own
			const pressed = (selector) =>
				page(
					`const el = document.querySelector(${JSON.stringify(selector)}); window.__posted = []; return ["Enter", " "].map((key) => { const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }); el.dispatchEvent(e); return [e.defaultPrevented, window.__posted.splice(0).map((m) => m.type)]; });`,
				);
			const own = [[false, []], [false, []]];
			check("Enter and Space on a row's button or link are left to it, and on the row open or close it", [await pressed("button[data-act]"), await pressed(".buttons a"), await pressed("[data-toggle]")], [own, own, [[true, ["toggle"]], [true, ["toggle"]]]]);

			// Re-run failed jobs: off from the click, through a redraw, until answered
			const rerun = () => page(`const b = document.querySelector('[data-act="rerunFailed"][data-run="11"]'); return b && b.disabled;`);
			const sent = () => page(`return (window.__posted || []).filter((m) => m.type === "rerunFailed").length;`);
			await page(`const b = document.querySelector('[data-act="rerunFailed"][data-run="11"]'); b.click(); b.click();`);
			const clicked = [await rerun(), await sent()];
			await page(`window.postMessage({ type: "render", html: ${JSON.stringify(after)} }, "*"); await new Promise((r) => setTimeout(r, 100));`);
			const redrawn = await rerun();
			await page(`window.postMessage({ type: "acted", run: 11, send: (window.__posted || []).map((m) => m.send).filter(Boolean).at(-1) }, "*"); await new Promise((r) => setTimeout(r, 100));`);
			check("Re-run failed jobs clicked twice sends once, stays off through a redraw, and comes back once answered", [clicked, redrawn, await rerun()], [[true, 1], true, false]);
		} catch (err) {
			check("the Actions page checks ran", String(err), "");
		} finally {
			clearTimeout(timeout);
			if (app) await app.finish();
			fs.rmSync(dir, { recursive: true, force: true });
		}
		check.done();
	})();
}
