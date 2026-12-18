// Checks that the Checks page says when GitHub listed more runs or jobs than
// it shows, and that a screen reader can read it: each row's open-and-close
// control holds no button or link, and both pages name their language. The
// source and page text against a stand-in for VS Code, the page in a hidden
// window of VS Code's own Electron.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { githubSource } = require("../source-github");
const { actionsBody, actionsPage } = require("../actions");
const { overviewPage } = require("../overview");

const runOf = (id) => ({ id, name: "CI", status: "completed", conclusion: "success", sha: "abc1234567", url: `https://github.com/owner/repo/actions/runs/${id}`, createdAt: "2026-11-12T10:00:00Z" });
const jobOf = (id) => ({ id, name: `job ${id}`, status: "completed", conclusion: "success", url: `https://github.com/owner/repo/actions/runs/1/job/${id}`, steps: [] });
const target = { sha: "abc1234567", number: 7 };

(async () => {
	const replies = {
		"repos/owner/repo/actions/runs?head_sha=abc1234567&per_page=50": { total_count: 73, workflow_runs: [] },
		"repos/owner/repo/actions/runs/1/jobs?per_page=100": { total_count: 130, jobs: [] },
	};
	const run = async (command, args) => (replies[args[1]] ? { out: JSON.stringify(replies[args[1]]) } : { err: "not stubbed" });
	const source = githubSource({ run, dir: "/repo", repo: "owner/repo" });
	check("the runs come with how many GitHub has", (await source.actionRuns({ sha: "abc1234567" })).total, 73);
	check("and a run's jobs with how many it has", (await source.actionJobs(1)).total, 130);

	const runs = Array.from({ length: 50 }, (_, n) => runOf(n + 1));
	const view = { runs, runsTotal: 73, jobs: new Map([[1, Array.from({ length: 100 }, (_, n) => jobOf(n + 1))]]), jobTotals: new Map([[1, 130]]), logs: new Map(), open: new Set(["run:1"]) };
	const body = actionsBody(target, view);
	check("the page says only the newest runs are shown", body.includes("The newest 50 of 73 runs are shown."), true);
	check("and an open run that only some of its jobs are shown, linking to it on GitHub", body.includes(`100 of the run&#39;s 130 jobs are shown. <a href="https://github.com/owner/repo/actions/runs/1">See them all on GitHub</a>`), true);
	const all = actionsBody(target, { ...view, runsTotal: 50, jobTotals: new Map([[1, 100]]) });
	check("with everything shown it says nothing more", /are shown\./.test(all), false);

	if (!fs.existsSync(BINARY)) {
		console.log("  SKIP  VS Code isn't installed at " + APP);
		return check.done();
	}
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "checks-left-out-"));
	const media = path.join(__dirname, "..", "media");
	const stub = '<head><script>window.acquireVsCodeApi = () => ({ postMessage: (m) => (window.__posted = window.__posted || []).push(m), getState: () => undefined, setState: () => {} });</script>';
	const out = path.join(root, "checks.html");
	fs.writeFileSync(out, actionsPage({ cspSource: "file:", nonce: "test", style: `file://${media}/actions.css`, script: `file://${media}/actions.js`, body }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", stub));
	let app;
	const timeout = setTimeout(() => {
		console.log("  KO  the page checks finished within 60 seconds");
		(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
	}, 60000);
	try {
		app = await launch(out);
		const { open, page } = app;
		await open(out);
		check("the Checks page names its language", await page(`return document.documentElement.lang;`), "en");
		check("no row control holds a button or link", await page(`return document.querySelectorAll('[role="button"] button, [role="button"] a').length;`), 0);
		check("each row control says whether it's open", await page(`return [...document.querySelectorAll("[data-toggle]")].every((t) => t.getAttribute("role") === "button" && t.tabIndex === 0 && t.hasAttribute("aria-expanded"));`), true);
		const clicked = async (selector) => page(`window.__posted = []; document.querySelector(${JSON.stringify(selector)}).click(); await new Promise((r) => setTimeout(r, 50)); return window.__posted.map((m) => m.type + ":" + (m.key || ""));`);
		check("a click on the row's name opens or closes it", await clicked(".run .name"), ["toggle:run:1"]);
		check("so does one on the row beside its buttons", await clicked(".run > .row"), ["toggle:run:1"]);
		check("its Open on GitHub link is the link's own", await clicked('.run > .row .buttons a'), ["link:"]);
		const over = path.join(root, "overview.html");
		fs.writeFileSync(over, overviewPage({ cspSource: "", nonce: "n", style: "", script: "", body: "" }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", stub));
		await open(over);
		check("the overview names its language", await page(`return document.documentElement.lang;`), "en");
	} catch (err) {
		check("the page checks ran", err.stack, undefined);
	}
	clearTimeout(timeout);
	if (app) await app.finish();
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
