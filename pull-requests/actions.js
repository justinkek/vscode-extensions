// The checks page: a commit's GitHub Actions runs in a tab, opened from a
// pull request's checks. Nothing is asked of GitHub until the page opens: a
// run's jobs are asked for when it's opened, a step's log when it's opened,
// and the page asks again only while it's in sight and something still runs.

const { FIND_CSS, findBoxHtml } = require("../shared/find-box");
const { TIP_CSS, TIP_SCRIPT } = require("../shared/tooltip");
const { CHECK_STATES, CHECK_STATE_CSS } = require("../shared/check-states");
const { SEND_GUARD_SCRIPT, answerTo } = require("../shared/send-guard");
const crypto = require("crypto");
const vscode = require("vscode");
const { ago, at } = require("../shared/ago");
const { ask } = require("../shared/confirm");

// How often a run in progress is asked for again, while the page is in sight
const POLL_MS = 5000;
// The most of a step's log the page draws; GitHub has the rest
const LOG_LINES = 5000;

// Each state's mark (see shared/check-states.js); muted is skipped's
const MARKS = { pass: CHECK_STATES.pass.mark, fail: CHECK_STATES.fail.mark, pending: CHECK_STATES.pending.mark, muted: CHECK_STATES.skipped.mark };

// Grey rows where `count` rows will appear, read out as `label`
const skeletonRows = (count, label) => `<li class="skeleton-rows" role="status" aria-label="${label}">${'<div class="skeleton-row" aria-hidden="true"><span class="bone"></span><span class="bone wide"></span></div>'.repeat(count)}</li>`;

const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// pass, fail, pending or muted, from a run's, job's or step's status and
// conclusion
function stateOf({ status, conclusion }) {
	if (status && status !== "completed") return "pending";
	if (conclusion === "success") return "pass";
	if (["failure", "cancelled", "timed_out", "startup_failure", "action_required"].includes(conclusion)) return "fail";
	return "muted";
}

// What a state's mark says when hovered
function stateText({ status, conclusion }) {
	if (status && status !== "completed") return { queued: "Queued", waiting: "Waiting", pending: "Pending", requested: "Requested" }[status] || "In progress";
	return { success: "Succeeded", failure: "Failed", cancelled: "Cancelled", skipped: "Skipped", timed_out: "Timed out", neutral: "Neutral", startup_failure: "Failed to start", action_required: "Needs action", stale: "Stale" }[conclusion] || "Completed";
}

// "45s", "3m 20s", "1h 2m", from two times, the second now when missing
function duration(from, to, now = Date.now()) {
	const start = Date.parse(from);
	if (!start) return "";
	const end = to ? Date.parse(to) : now;
	const seconds = Math.max(0, Math.round((end - start) / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

// Whether anything shown still runs, so the page asks again
function running(runs, jobs) {
	return runs.some((r) => stateOf(r) === "pending") || [...jobs.values()].some((list) => Array.isArray(list) && list.some((j) => stateOf(j) === "pending"));
}

const TIME = /^\uFEFF?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) ?/;

// The line a step's log opens with: "##[group]Run …" for a step that runs
// something or uses an action, "Post job cleanup." for a post step and
// "Cleaning up orphan processes" for Complete job
const STEP_OPENS = /^(?:##\[group\]Run |Post job cleanup\.|Cleaning up orphan processes)/;

// A job's log split into its steps, which GitHub times only to the second;
// a skipped step writes nothing.
// A line moves on to the next step once the step it's in has finished by
// then and the next has started: on the line the next opens with, once the
// step it's in has a line of its own, or on any line once the second the
// step finished in is over.
function stepLogs(log, steps) {
	const second = (time) => Math.floor(Date.parse(time) / 1000) * 1000;
	const starts = steps
		.filter((s) => s.conclusion !== "skipped")
		.map((s) => ({ number: s.number, at: second(s.startedAt), end: s.completedAt ? second(s.completedAt) : -Infinity }))
		.filter((s) => s.at);
	const out = new Map(steps.map((s) => [s.number, []]));
	let i = starts.length ? 0 : -1;
	for (const raw of String(log || "").split(/\r?\n/)) {
		const time = raw.match(TIME);
		const text = time ? raw.slice(time[0].length) : raw;
		if (time && i >= 0) {
			const t = Date.parse(time[1]);
			const next = () => i + 1 < starts.length && starts[i + 1].at <= t;
			if (STEP_OPENS.test(text) && out.get(starts[i].number).length && next() && second(time[1]) >= starts[i].end) i++;
			while (next() && second(time[1]) > starts[i].end) i++;
		}
		if (i < 0) continue;
		out.get(starts[i].number).push(text);
	}
	for (const [number, lines] of out) if (lines.length && lines[lines.length - 1] === "") lines.pop(), out.set(number, lines);
	return out;
}

const ANSI_COLOURS = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

// Every terminal escape sequence but a colour one: cursor moves, line
// clears, window titles and links
const OTHER_ESCAPES = /\u001b\[[\d;?]*[A-Za-ln-z]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[()#][\w@]|\u001b(?!\[[\d;]*m)/g;

// A log line's text, its ANSI colours and bold drawn as spans, and every
// other escape sequence dropped. A 256-colour or full-colour code (38 or 48,
// then 5;n or 2;r;g;b) is skipped whole, so its numbers aren't read as codes
function ansiHtml(text) {
	let html = "";
	let classes = [];
	let shown = "";
	const parts = String(text).replace(OTHER_ESCAPES, "").split(/\u001b\[([\d;]*)m/);
	for (let i = 0; i < parts.length; i++) {
		if (i % 2 === 0) {
			if (!parts[i]) continue;
			const want = classes.join(" ");
			if (want !== shown) {
				if (shown) html += "</span>";
				if (want) html += `<span class="${want}">`;
				shown = want;
			}
			html += escapeHtml(parts[i]);
			continue;
		}
		const codes = parts[i] === "" ? [0] : parts[i].split(";").map(Number);
		for (let c = 0; c < codes.length; c++) {
			const code = codes[c];
			if (code === 38 || code === 48) c += codes[c + 1] === 5 ? 2 : codes[c + 1] === 2 ? 4 : 0;
			else if (code === 0) classes = [];
			else if (code === 1) classes = [...classes.filter((x) => x !== "bold"), "bold"];
			else if (code === 22) classes = classes.filter((x) => x !== "bold");
			else if (code >= 30 && code <= 37) classes = [...classes.filter((x) => !x.startsWith("fg-")), `fg-${ANSI_COLOURS[code - 30]}`];
			else if (code >= 90 && code <= 97) classes = [...classes.filter((x) => !x.startsWith("fg-")), `fg-bright-${ANSI_COLOURS[code - 90]}`];
			else if (code === 39) classes = classes.filter((x) => !x.startsWith("fg-"));
		}
	}
	if (shown) html += "</span>";
	return html;
}

// A step's lines as GitHub draws them: ##[group] folds, errors and warnings
// marked, commands dimmed, each line numbered
function logHtml(lines) {
	const shown = lines.length > LOG_LINES ? lines.slice(-LOG_LINES) : lines;
	const skipped = lines.length - shown.length;
	let html = skipped ? `<div class="log-note muted">${skipped} earlier lines aren't shown. Open on GitHub for the whole log.</div>` : "";
	let depth = 0;
	shown.forEach((line, i) => {
		const n = skipped + i + 1;
		const group = line.match(/^##\[group\](.*)$/);
		if (group) {
			html += `<details class="log-group"><summary class="line"><span class="n">${n}</span><span class="text">${ansiHtml(group[1])}</span></summary>`;
			depth++;
			return;
		}
		if (/^##\[endgroup\]/.test(line)) {
			if (depth) (html += "</details>"), depth--;
			return;
		}
		const kind = line.match(/^(?:##\[(error|warning|notice|command|debug)\]|::(error|warning|notice)[^:]*::)(.*)$/);
		const cls = kind ? kind[1] || kind[2] : /\berror\b/i.test(line) && /^\s*(error|Error:|ERROR)/.test(line) ? "error" : "";
		const text = kind ? (cls === "command" || cls === "debug" ? kind[3] : `${cls[0].toUpperCase()}${cls.slice(1)}: ${kind[3]}`) : line;
		html += `<div class="line${cls ? ` ${cls}` : ""}"><span class="n">${n}</span><span class="text">${ansiHtml(text)}</span></div>`;
	});
	while (depth--) html += "</details>";
	return html || `<div class="log-note muted">This step wrote nothing.</div>`;
}

// A run's buttons: Re-run all jobs and Re-run failed jobs once it's done,
// Cancel while it runs, and its page on GitHub
function runButtons(r) {
	const done = stateOf(r) !== "pending";
	const buttons = [];
	if (done) buttons.push(`<button data-act="rerun" data-run="${r.id}" title="Run every job of ${escapeHtml(r.name)} again on GitHub">Re-run all jobs</button>`);
	if (done && stateOf(r) === "fail") buttons.push(`<button data-act="rerunFailed" data-run="${r.id}" title="Run the failed jobs of ${escapeHtml(r.name)} again on GitHub">Re-run failed jobs</button>`);
	if (!done) buttons.push(`<button data-act="cancel" data-run="${r.id}" title="Stop ${escapeHtml(r.name)} on GitHub">Cancel run</button>`);
	if (r.url) buttons.push(`<a href="${escapeHtml(r.url)}" title="Open this run on GitHub">Open on GitHub</a>`);
	return `<span class="buttons">${buttons.join("")}</span>`;
}

// A row: what opens and closes it is one control, and its buttons and links
// sit beside it rather than inside it, so a screen reader reads each
function rowHtml(key, open, state, title, name, rest, end = "", took = "") {
	return `<div class="row"><span class="toggle" data-toggle="${escapeHtml(key)}" role="button" tabindex="0" aria-expanded="${open}"><span class="chevron" aria-hidden="true">${open ? "▾" : "▸"}</span><span class="mark ${state}" title="${escapeHtml(title)}" role="img" aria-label="${escapeHtml(title)}">${MARKS[state]}</span><span class="name">${escapeHtml(name)}</span>${took}<span class="muted rest">${rest}</span></span>${end}</div>`;
}

// How long something took, or has run for so far: a running one carries its
// start, so the page counts it up each second between redraws
function tookHtml(from, to, running, now, label) {
	const text = duration(from, running ? "" : to, now);
	if (!text) return "";
	const since = running ? ` data-since="${escapeHtml(from)}"` : "";
	return `<span class="took" title="${escapeHtml(label)}"${since}>${escapeHtml(text)}</span>`;
}

// The runs that count toward the commit's total: the newest run of each
// workflow and trigger, and none GitHub skipped. GitHub lists the newest first
function currentRuns(runs) {
	const seen = new Set();
	return runs.filter((r) => {
		const key = JSON.stringify([r.name, r.event]);
		if (seen.has(key) || stateOf(r) === "muted") return false;
		seen.add(key);
		return true;
	});
}

// From the first counted run's start to the last one's finish, and whether
// they all passed, any failed or some still run
function totalHtml(runs, now) {
	const counted = currentRuns(runs).filter((r) => Date.parse(r.startedAt));
	if (!counted.length) return "";
	const states = counted.map(stateOf);
	const state = states.includes("pending") ? "pending" : states.includes("fail") ? "fail" : "pass";
	const start = counted.map((r) => r.startedAt).reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
	const end = state === "pending" ? "" : counted.map((r) => r.updatedAt).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
	const words = { pending: "Running for", fail: "Failed after", pass: "All passed in" }[state];
	const took = tookHtml(start, end, state === "pending", now, "From the first run's start to the last run's finish");
	return `<span class="total ${state}"><span class="mark ${state}" aria-hidden="true">${MARKS[state]}</span>${words} ${took}</span>`;
}

// What GitHub left out of a list it gives a page at a time
const leftOut = (shown, total, text, url) =>
	typeof total === "number" && total > shown
		? `<li class="muted left-out">${escapeHtml(text(shown, total))}${url ? ` <a href="${escapeHtml(url)}">See them all on GitHub</a>` : ""}</li>`
		: "";

function stepHtml(job, step, view, now) {
	const key = `step:${job.id}:${step.number}`;
	const open = view.open.has(key);
	const state = stateOf(step);
	let body = "";
	if (open) {
		const log = view.logs.get(job.id);
		if (stateOf(job) === "pending") body = `<div class="log-note muted">GitHub gives the log once the job finishes. <a href="${escapeHtml(job.url)}">Follow it on GitHub</a></div>`;
		else if (!log) body = `<div class="log-note muted">Loading the log…</div>`;
		else if (log.error) body = `<div class="log-note problem">Couldn't load the log: ${escapeHtml(log.error)}</div>`;
		else body = logHtml(log.steps.get(step.number) || []);
		body = `<div class="log">${body}</div>`;
	}
	return `<li class="step ${state}">${rowHtml(key, open, state, stateText(step), step.name, escapeHtml(duration(step.startedAt, step.completedAt, now)))}${body}</li>`;
}

function jobHtml(job, view, now) {
	const key = `job:${job.id}`;
	const open = view.open.has(key);
	const state = stateOf(job);
	const link = job.url ? `<span class="buttons"><a href="${escapeHtml(job.url)}" title="Open this job on GitHub">Open on GitHub</a></span>` : "";
	const steps = open ? `<ol class="steps">${job.steps.map((s) => stepHtml(job, s, view, now)).join("") || `<li class="muted">No steps yet</li>`}</ol>` : "";
	return `<li class="job ${state}">${rowHtml(key, open, state, stateText(job), job.name, escapeHtml(duration(job.startedAt, job.completedAt, now)), link)}${steps}</li>`;
}

function runHtml(r, view, now) {
	const key = `run:${r.id}`;
	const open = view.open.has(key);
	const state = stateOf(r);
	const took = tookHtml(r.startedAt, r.updatedAt, state === "pending", now, state === "pending" ? "Running for" : "Took");
	const when = r.createdAt ? `<span title="${escapeHtml(at(r.createdAt))}">${escapeHtml(ago(r.createdAt, now))}</span>` : "";
	const rest = [r.title, r.event, r.branch, r.sha && r.sha.slice(0, 7), r.attempt > 1 ? `attempt ${r.attempt}` : ""]
		.filter(Boolean)
		.map(escapeHtml)
		.concat(when ? [when] : [])
		.join(" · ");
	let jobs = "";
	if (open) {
		const list = view.jobs.get(r.id);
		if (!list) jobs = skeletonRows(2, "Loading the jobs…");
		else if (list.error) jobs = `<li class="problem">Couldn't load the jobs: ${escapeHtml(list.error)}</li>`;
		else jobs = (list.map((j) => jobHtml(j, view, now)).join("") || `<li class="muted">No jobs yet</li>`) + leftOut(list.length, view.jobTotals && view.jobTotals.get(r.id), (n, all) => `${n} of the run's ${all} jobs are shown.`, r.url);
		jobs = `<ul class="jobs">${jobs}</ul>`;
	}
	return `<li class="run ${state}">${rowHtml(key, open, state, stateText(r), r.name, rest, runButtons(r), took)}${jobs}</li>`;
}

// The page's body: a heading naming what the runs are of, a search of the
// open logs, and the runs
function actionsBody(target, view, now = Date.now()) {
	const of = target.number ? `#${target.number}${target.title ? `: ${target.title}` : ""}` : target.branch || "";
	const commit = target.sha ? ` <span class="muted">at ${escapeHtml(target.sha.slice(0, 7))}</span>` : "";
	const total = Array.isArray(view.runs) ? totalHtml(view.runs, now) : "";
	const head = `<header class="top"><h1>Checks of ${escapeHtml(of)}${commit}</h1>${total}</header>`;
	let runs;
	if (!view.runs) runs = skeletonRows(3, "Loading the runs…");
	else if (view.runs.error) runs = `<li class="problem">Couldn't load the runs: ${escapeHtml(view.runs.error)}</li>`;
	else runs = (view.runs.map((r) => runHtml(r, view, now)).join("") || `<li class="muted">No GitHub Actions ran on this commit</li>`) + leftOut(view.runs.length, view.runsTotal, (n, all) => `The newest ${n} of ${all} runs are shown.`);
	return `${head}<ul class="runs">${runs}</ul>`;
}

function actionsPage({ cspSource, nonce, style, script, body }) {
	return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} https: data:; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${style}"><style>${FIND_CSS}${TIP_CSS}${CHECK_STATE_CSS}</style></head>
<body><div id="page">${body}</div>${findBoxHtml()}<script nonce="${nonce}">${SEND_GUARD_SCRIPT}</script><script nonce="${nonce}">const duration = ${duration.toString()};</script><script nonce="${nonce}" src="${script}"></script><script nonce="${nonce}">${require("./overview").PAGE_FIND}</script><script nonce="${nonce}">${TIP_SCRIPT}</script></body></html>`;
}

// The Actions pages, one per commit or branch. source(): the open
// repository's GitHub source, or undefined
class ActionRuns {
	constructor(context, source) {
		this.context = context;
		this.source = source;
		this.pages = new Map();
	}

	// The runs of `sha`, else of `branch`, in a tab of their own. From a
	// check, `runId`'s run opens, and its job named `job` with it, at its
	// first failed step, as GitHub's page opens from a check
	async open({ sha, branch, number, title, runId, job } = {}) {
		const source = this.source();
		if (!source || !(sha || branch)) return;
		const key = `${source.repo}@${sha || `branch:${branch}`}`;
		let page = this.pages.get(key);
		if (page) page.panel.reveal();
		else {
			page = this.make(source, key, { sha, branch, number, title });
			await page.refresh();
		}
		if (runId) await this.focus(page, Number(runId), job);
		return page;
	}

	// The page in front asked for again, from Refresh in its title
	refreshActive() {
		const page = [...this.pages.values()].find((p) => p.panel.active);
		return page && page.refresh();
	}

	// Every open Checks page asked for again, as part of a shared Refresh
	refreshAll() {
		return Promise.all([...this.pages.values()].filter((p) => p.refresh).map((p) => p.refresh()));
	}

	async focus(page, runId, name) {
		await page.toggle(`run:${runId}`, true);
		const jobs = page.view.jobs.get(runId);
		if (!Array.isArray(jobs)) return;
		const job = jobs.find((j) => j.name === name) || (jobs.length === 1 ? jobs[0] : undefined);
		if (!job) return;
		await page.toggle(`job:${job.id}`, true);
		const failed = job.steps.find((s) => stateOf(s) === "fail");
		if (failed) await page.toggle(`step:${job.id}:${failed.number}`, true);
	}

	make(source, key, target) {
		const media = vscode.Uri.joinPath(this.context.extensionUri, "media");
		const of = target.number ? `#${target.number}` : target.branch;
		const panel = vscode.window.createWebviewPanel("pullRequests.actions", `Checks: ${of}`, vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [media], retainContextWhenHidden: true });
		panel.iconPath = new vscode.ThemeIcon("github-action");
		const view = { runs: undefined, runsTotal: undefined, jobs: new Map(), jobTotals: new Map(), logs: new Map(), open: new Set() };
		const page = { panel, view, timer: undefined, shown: undefined, closed: false };
		this.pages.set(key, page);
		// A tab closed while GitHub was answering draws nothing and asks no
		// more, as its page is gone
		const draw = () => {
			if (page.closed) return;
			const body = actionsBody(target, view);
			if (body === page.shown) return;
			page.shown = body;
			panel.webview.postMessage({ type: "render", html: body });
		};
		page.draw = draw;
		panel.webview.html = actionsPage({
			cspSource: panel.webview.cspSource,
			nonce: crypto.randomBytes(16).toString("base64"),
			style: panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "actions.css")),
			script: panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "actions.js")),
			body: (page.shown = actionsBody(target, view)),
		});
		// Where each run was when its jobs were asked for, so a run that has since
		// finished or run again has them asked for again
		const askedAt = new Map();
		const whereIs = (r) => r && `${r.attempt} ${r.status}`;
		const runOf = (id) => (Array.isArray(view.runs) ? view.runs : []).find((r) => r.id === id);
		const loadJobs = async (runId) => {
			const where = whereIs(runOf(runId));
			const { jobs, total, error } = await source.actionJobs(runId);
			if (jobs) askedAt.set(runId, where), view.jobTotals.set(runId, total);
			// Jobs already shown stay when GitHub can't be asked again
			if (jobs || !Array.isArray(view.jobs.get(runId))) view.jobs.set(runId, jobs || { error });
		};
		// Two steps of one job opened together share one asking for its log
		const loading = new Map();
		const loadLog = (job) => {
			if (stateOf(job) === "pending") return Promise.resolve();
			if (!loading.has(job.id)) {
				const asking = source
					.jobLog(job.id)
					.then(({ log, error }) => view.logs.set(job.id, error ? { error } : { steps: stepLogs(log, job.steps) }))
					.finally(() => loading.delete(job.id));
				loading.set(job.id, asking);
			}
			return loading.get(job.id);
		};
		const jobOf = (id) => [...view.jobs.values()].flatMap((l) => (Array.isArray(l) ? l : [])).find((j) => String(j.id) === String(id));
		// Opening a run asks for its jobs, and opening a step its job's log,
		// each once; jobs or a log GitHub didn't give are asked for again
		page.toggle = async (key, on) => {
			const open = on === undefined ? !view.open.has(key) : on;
			if (open) view.open.add(key);
			else view.open.delete(key);
			draw();
			if (!open) return;
			const [kind, id] = key.split(":");
			const had = view.jobs.get(Number(id));
			if (kind === "run" && (!had || had.error || whereIs(runOf(Number(id))) !== askedAt.get(Number(id)))) {
				if (!had || had.error) {
					view.jobs.delete(Number(id));
					draw();
				}
				await loadJobs(Number(id));
			}
			if (kind === "step") {
				const job = jobOf(id);
				const had = job && view.logs.get(job.id);
				if (job && (!had || had.error)) {
					view.logs.delete(job.id);
					draw();
					await loadLog(job);
				}
			}
			draw();
			schedule();
		};
		const schedule = () => {
			clearTimeout(page.timer);
			page.timer = undefined;
			if (!page.closed && panel.visible && view.runs && !view.runs.error && running(view.runs, new Map([...view.jobs].filter(([id]) => view.open.has(`run:${id}`) && runOf(id))))) page.timer = setTimeout(() => page.refresh(), POLL_MS);
		};
		page.refresh = async () => {
			const { runs, total, error } = await source.actionRuns(target);
			if (error && view.runs && !view.runs.error) return schedule();
			view.runs = runs || { error };
			view.runsTotal = total;
			// The open runs' jobs again, while they ran or once they've run again;
			// a job that has since finished has its log asked for anew when a step of it is open
			for (const r of runs || []) {
				if (!view.open.has(`run:${r.id}`)) continue;
				const before = view.jobs.get(r.id);
				const wasRunning = !before || before.error || before.some((j) => stateOf(j) === "pending") || stateOf(r) === "pending" || askedAt.get(r.id) !== whereIs(r);
				if (!wasRunning) continue;
				await loadJobs(r.id);
				const jobs = view.jobs.get(r.id);
				for (const j of Array.isArray(jobs) ? jobs : []) {
					if (stateOf(j) === "pending" || view.logs.has(j.id)) continue;
					if (j.steps.some((s) => view.open.has(`step:${j.id}:${s.number}`))) await loadLog(j);
				}
			}
			draw();
			schedule();
		};
		// Back in sight, the runs are asked for again; going out of sight
		// stops the asking
		let inSight = panel.visible;
		panel.onDidChangeViewState(() => {
			const back = panel.visible && !inSight;
			inSight = panel.visible;
			return back ? page.refresh() : schedule();
		});
		panel.onDidDispose(() => {
			page.closed = true;
			clearTimeout(page.timer);
			this.pages.delete(key);
		});
		panel.webview.onDidReceiveMessage(async (msg) => {
			if (msg.type === "link" && /^https?:/i.test(msg.href || "")) return vscode.env.openExternal(vscode.Uri.parse(msg.href));
			if (msg.type === "toggle") return page.toggle(msg.key);
			if (["rerun", "rerunFailed", "cancel"].includes(msg.type)) return this.act(source, page, msg.type, Number(msg.run), msg);
		});
		return page;
	}

	// Re-run all jobs, Re-run failed jobs or Cancel run, once asked. A run
	// already being asked about or sent takes no second one, and the page is
	// told when it's answered, to give its buttons back
	async act(source, page, what, runId, msg) {
		const answer = () => page.closed || page.panel.webview.postMessage(answerTo(msg, { type: "acted", run: runId }));
		if (!page.acting) page.acting = new Set();
		if (page.acting.has(runId)) return answer();
		page.acting.add(runId);
		try {
			await this.actOnce(source, page, what, runId);
		} finally {
			page.acting.delete(runId);
			answer();
		}
	}

	async actOnce(source, page, what, runId) {
		const r = (page.view.runs || []).find((x) => x.id === runId);
		const name = (r && r.name) || "this run";
		const asks = {
			rerun: [`Re-run every job of ${name}?`, "Re-run", "GitHub starts the whole run again.", () => source.rerunRun(runId), "Re-running"],
			rerunFailed: [`Re-run the failed jobs of ${name}?`, "Re-run", "GitHub starts the failed jobs again.", () => source.rerunFailed(runId), "Re-running the failed jobs of"],
			cancel: [`Cancel ${name}?`, "Cancel Run", "Its jobs stop where they are.", () => source.cancelRun(runId), "Cancelling"],
		}[what];
		if (!(await ask(vscode, asks[0], asks[1], asks[2]))) return;
		const { error } = await asks[3]();
		if (error) return void vscode.window.showErrorMessage(`GitHub didn't do it: ${error}`);
		vscode.window.setStatusBarMessage(`${asks[4]} ${name}`, 3000);
		page.view.jobs.delete(runId);
		await page.refresh();
	}
}

module.exports = { ActionRuns, actionsBody, actionsPage, stateOf, duration, currentRuns, stepLogs, ansiHtml, logHtml, running, POLL_MS };
