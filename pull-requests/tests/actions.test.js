// Checks the Actions page: the GitHub Actions calls it makes through gh,
// that it asks for nothing until it opens, a run's jobs only when the run is
// opened and a step's log only when the step is, that it asks again only
// while in sight with something running, how a log is drawn, Re-run and
// Cancel; against a stand-in for VS Code.
const fs = require("fs");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { githubSource } = require("../source-github");
const { ActionRuns, actionsBody, stateOf, duration, currentRuns, stepLogs, ansiHtml, logHtml, running } = require("../actions");

(async () => {
	// The calls, as gh is asked them
	const asked = [];
	const replies = {
		"repos/owner/repo/actions/runs?head_sha=abc1234567&per_page=50": {
			workflow_runs: [
				{ id: 11, name: "CI", display_title: "Add cart", status: "completed", conclusion: "failure", event: "pull_request", head_branch: "feature/cart", head_sha: "abc1234567", run_attempt: 1, html_url: "https://github.com/owner/repo/actions/runs/11", created_at: "2026-11-12T10:00:00Z", run_started_at: "2026-11-12T10:00:00Z", updated_at: "2026-11-12T10:03:20Z", actor: { login: "ana" } },
			],
		},
		"repos/owner/repo/actions/runs/11/jobs?per_page=100": {
			jobs: [
				{
					id: 21,
					name: "test",
					status: "completed",
					conclusion: "failure",
					started_at: "2026-11-12T10:00:05Z",
					completed_at: "2026-11-12T10:03:00Z",
					html_url: "https://github.com/owner/repo/actions/runs/11/job/21",
					steps: [
						{ number: 1, name: "Set up job", status: "completed", conclusion: "success", started_at: "2026-11-12T10:00:05Z", completed_at: "2026-11-12T10:00:06Z" },
						{ number: 2, name: "Run tests", status: "completed", conclusion: "failure", started_at: "2026-11-12T10:00:06Z", completed_at: "2026-11-12T10:03:00Z" },
					],
				},
			],
		},
	};
	const log = ["2026-11-12T10:00:05.1000000Z Current runner version: '2.320.0'", "2026-11-12T10:00:06.2000000Z ##[group]Run npm test", "2026-11-12T10:00:06.2100000Z npm test", "2026-11-12T10:00:06.3000000Z ##[endgroup]", "2026-11-12T10:02:59.0000000Z \u001b[31mFAIL\u001b[0m cart.test.js", "2026-11-12T10:02:59.5000000Z ##[error]Process completed with exit code 1."].join("\n");
	const run = async (command, args) => {
		asked.push([command, ...args].join(" "));
		if (args[0] === "api" && args.includes("repos/owner/repo/actions/jobs/21/logs")) return args.includes("--allow-escape-sequences") ? { out: log } : { err: "the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway" };
		if (args[0] === "api" && replies[args[1]]) return { out: JSON.stringify(replies[args[1]]) };
		if (args[0] === "run") return { out: "" };
		return { err: `not stubbed: ${args.join(" ")}` };
	};
	const source = githubSource({ run, dir: "/repo", repo: "owner/repo" });

	{
		const { runs } = await source.actionRuns({ sha: "abc1234567" });
		check("a commit's runs are asked of GitHub's REST API by its sha", asked.pop(), "gh api repos/owner/repo/actions/runs?head_sha=abc1234567&per_page=50");
		check("a run keeps its name, title, state, trigger, branch, commit and address", [runs[0].id, runs[0].name, runs[0].title, runs[0].conclusion, runs[0].event, runs[0].branch, runs[0].sha, runs[0].url, runs[0].actor], [11, "CI", "Add cart", "failure", "pull_request", "feature/cart", "abc1234567", "https://github.com/owner/repo/actions/runs/11", "ana"]);
		await source.actionRuns({ branch: "feature/cart" });
		check("a branch's runs are asked for by its name when there's no commit", asked.pop(), "gh api repos/owner/repo/actions/runs?branch=feature%2Fcart&per_page=50");
		const { jobs } = await source.actionJobs(11);
		check("a run's jobs come with their steps", [jobs[0].name, jobs[0].steps.map((s) => s.name)], ["test", ["Set up job", "Run tests"]]);
		const answer = await source.jobLog(21);
		check("a job's log is asked for by the job, its colour codes allowed", asked.pop(), "gh api --allow-escape-sequences repos/owner/repo/actions/jobs/21/logs");
		check("a job's log with colour codes in it comes back, not gh's refusal", [answer.error, answer.log], [undefined, log]);
		await source.rerunRun(11);
		check("Re-run all jobs runs gh run rerun", asked.pop(), "gh run rerun 11 -R owner/repo");
		await source.cancelRun(11);
		check("Cancel run runs gh run cancel", asked.pop(), "gh run cancel 11 -R owner/repo");
		check("an error from gh comes back as an error", await source.actionJobs(99), { error: "not stubbed: api repos/owner/repo/actions/runs/99/jobs?per_page=100" });
	}

	check(
		"a state from status and conclusion: running, passed, failed or neither",
		[{ status: "in_progress" }, { status: "queued" }, { status: "completed", conclusion: "success" }, { status: "completed", conclusion: "failure" }, { status: "completed", conclusion: "timed_out" }, { status: "completed", conclusion: "cancelled" }, { status: "completed", conclusion: "skipped" }].map(stateOf),
		["pending", "pending", "pass", "fail", "fail", "fail", "muted"],
	);
	check("a duration in seconds, minutes and hours", [duration("2026-01-01T00:00:00Z", "2026-01-01T00:00:45Z"), duration("2026-01-01T00:00:00Z", "2026-01-01T00:03:20Z"), duration("2026-01-01T00:00:00Z", "2026-01-01T01:02:00Z")], ["45s", "3m 20s", "1h 2m"]);

	{
		const steps = replies["repos/owner/repo/actions/runs/11/jobs?per_page=100"].jobs[0].steps.map((s) => ({ number: s.number, startedAt: s.started_at }));
		const split = stepLogs(log, steps);
		check("a job's log splits into its steps by when each started, its times dropped", [split.get(1), split.get(2)], [["Current runner version: '2.320.0'"], ["##[group]Run npm test", "npm test", "##[endgroup]", "\u001b[31mFAIL\u001b[0m cart.test.js", "##[error]Process completed with exit code 1."]]);
		const same = [
			{ number: 1, startedAt: "2026-11-12T10:00:00Z", completedAt: "2026-11-12T10:00:00Z" },
			{ number: 2, startedAt: "2026-11-12T10:00:00Z", completedAt: "2026-11-12T10:00:00Z", conclusion: "skipped" },
			{ number: 3, startedAt: "2026-11-12T10:00:00Z", completedAt: "2026-11-12T10:00:00Z" },
			{ number: 4, startedAt: "2026-11-12T10:00:00Z", completedAt: "2026-11-12T10:00:09Z" },
			{ number: 5, startedAt: "2026-11-12T10:00:09Z", completedAt: "2026-11-12T10:00:10Z" },
		];
		const sameLog = [
			"2026-11-12T10:00:00.1000000Z ##[group]Run one",
			"2026-11-12T10:00:00.2000000Z one",
			"2026-11-12T10:00:00.4000000Z ##[group]Run three",
			"2026-11-12T10:00:00.5000000Z three",
			"2026-11-12T10:00:00.7000000Z ##[group]Run four",
			"2026-11-12T10:00:03.0000000Z ##[group]Run a step inside four",
			"2026-11-12T10:00:09.1000000Z Cleaning up orphan processes",
		].join("\n");
		const sameSplit = stepLogs(sameLog, same);
		check(
			"steps started in the same second each keep their own lines, a skipped one none, and a group inside a step stays in it",
			[1, 2, 3, 4, 5].map((n) => sameSplit.get(n)),
			[["##[group]Run one", "one"], [], ["##[group]Run three", "three"], ["##[group]Run four", "##[group]Run a step inside four"], ["Cleaning up orphan processes"]],
		);
		const html = logHtml(split.get(2));
		check("##[group] folds its lines under its title, closed", /<details class="log-group"><summary class="line"><span class="n">1<\/span><span class="text">Run npm test<\/span><\/summary><div class="line"><span class="n">2<\/span><span class="text">npm test<\/span><\/div><\/details>/.test(html), true);
		check("##[error] is drawn as an error line", /<div class="line error"><span class="n">5<\/span><span class="text">Error: Process completed with exit code 1.<\/span><\/div>/.test(html), true);
		check("ANSI colours are drawn as spans, not as escape codes", ansiHtml("\u001b[31mFAIL\u001b[0m x <b>"), '<span class="fg-red">FAIL</span> x &lt;b&gt;');
		check("a bold bright colour keeps both", ansiHtml("\u001b[1;92mok\u001b[0m"), '<span class="bold fg-bright-green">ok</span>');
		check(
			"a 256-colour or full-colour code's numbers aren't read as colours, bold or a reset of their own",
			[ansiHtml("\u001b[38;5;32mblue\u001b[0m"), ansiHtml("\u001b[1m\u001b[38;2;0;31;1mx\u001b[0m"), ansiHtml("\u001b[31;48;5;1mred\u001b[0m")],
			["blue", '<span class="bold">x</span>', '<span class="fg-red">red</span>'],
		);
		check("normal intensity (22) ends bold", ansiHtml("\u001b[1mb\u001b[22mn"), '<span class="bold">b</span>n');
		check("a line clear, a cursor move, a window title and a link drop out", ansiHtml("a\u001b[2Kb\u001b[1Gc\u001b]0;title\u0007d\u001b]8;;https://x\u001b\\e\u001b]8;;\u001b\\f\u001b(Bg"), "abcdefg");
	}

	// The page itself
	const calls = [];
	const counting = new Proxy(source, { get: (target, key) => (typeof target[key] === "function" && /^action|^jobLog/.test(String(key)) ? (...a) => (calls.push(String(key)), target[key](...a)) : target[key]) });
	const actions = new ActionRuns({ extensionUri: fake.vscode.Uri.file("/ext"), subscriptions: [] }, () => counting);
	check("nothing is asked of GitHub before the page opens", calls, []);
	const page = await actions.open({ sha: "abc1234567", number: 9, title: "Add cart" });
	const panel = page.panel;
	check("opening the page asks for the commit's runs, and nothing else", calls, ["actionRuns"]);
	const last = () => panel.posted.filter((m) => m.type === "render").pop().html;
	check("the page names the pull request and commit, and lists the run with its buttons", [/Checks of #9: Add cart <span class="muted">at abc1234<\/span>/.test(last()), /data-toggle="run:11"/.test(last()), /data-act="rerun" data-run="11"/.test(last()), /data-act="rerunFailed" data-run="11"/.test(last()), /data-act="cancel"/.test(last())], [true, true, true, true, false]);
	check("a finished run isn't asked for again", page.timer, undefined);

	panel.receive({ type: "toggle", key: "run:11" });
	await settle();
	check("opening a run asks for its jobs", calls, ["actionRuns", "actionJobs"]);
	check("the run's jobs show under it", /data-toggle="job:21"/.test(last()), true);
	panel.receive({ type: "toggle", key: "job:21" });
	await settle();
	check("opening a job shows its steps without asking GitHub", [calls.length, /data-toggle="step:21:2"/.test(last())], [2, true]);
	panel.receive({ type: "toggle", key: "step:21:2" });
	await settle();
	check("opening a step asks for its job's log", calls, ["actionRuns", "actionJobs", "jobLog"]);
	check("the step's lines show, not another step's", [/Process completed with exit code 1/.test(last()), /Current runner version/.test(last())], [true, false]);
	panel.receive({ type: "toggle", key: "step:21:1" });
	await settle();
	check("another step of the same job uses the log already asked for", [calls.length, /Current runner version/.test(last())], [3, true]);

	// Re-run and Cancel ask first
	fake.answers.push(undefined);
	panel.receive({ type: "rerunFailed", run: "11" });
	await settle();
	check("Re-run failed jobs asks first, and does nothing when declined", [fake.messages.pop().text, asked.includes("gh run rerun 11 --failed -R owner/repo")], ["Re-run the failed jobs of CI?", false]);
	fake.answers.push("Re-run");
	panel.receive({ type: "rerunFailed", run: "11" });
	await settle();
	check("Re-run failed jobs re-runs once agreed", asked.includes("gh run rerun 11 --failed -R owner/repo"), true);
	check("and the page is told it's answered", panel.posted.filter((m) => m.type === "acted").pop(), { type: "acted", run: 11 });

	// A second click while the first is asked or sent does nothing
	{
		const reruns = () => asked.filter((c) => c === "gh run rerun 11 --failed -R owner/repo").length;
		const before = [reruns(), fake.messages.length];
		fake.answers.push("Re-run", "Re-run");
		panel.receive({ type: "rerunFailed", run: "11" });
		panel.receive({ type: "rerunFailed", run: "11" });
		await settle();
		check("Re-run failed jobs clicked twice asks once and re-runs once", [reruns() - before[0], fake.messages.length - before[1]], [1, 1]);
		fake.answers.length = 0;
	}

	// From a failed check: its run, its job and the job's failed step open
	{
		calls.length = 0;
		const fromCheck = new ActionRuns({ extensionUri: fake.vscode.Uri.file("/ext"), subscriptions: [] }, () => counting);
		const p = await fromCheck.open({ sha: "abc1234567", number: 9, runId: 11, job: "test" });
		check("opening from a failed check opens its job at the failed step, asking for the jobs and that log", [calls, p.view.open.has("job:21"), p.view.open.has("step:21:2"), p.view.open.has("step:21:1")], [["actionRuns", "actionJobs", "jobLog"], true, true, false]);
		check("the failed step's error shows", /line error/.test(p.shown), true);
		p.panel.dispose();
	}

	// A run in progress is asked for again only while the page is in sight
	{
		const live = [];
		const runningSource = {
			repo: "owner/repo",
			actionRuns: async () => (live.push("runs"), { runs: [{ id: 5, name: "CI", status: "in_progress", conclusion: "", createdAt: "2026-11-12T10:00:00Z", startedAt: "2026-11-12T10:00:00Z" }] }),
			actionJobs: async () => (live.push("jobs"), { jobs: [{ id: 6, name: "build", status: "in_progress", steps: [{ number: 1, name: "Build", status: "in_progress" }] }] }),
			jobLog: async () => (live.push("log"), { log: "" }),
		};
		const watching = new ActionRuns({ extensionUri: fake.vscode.Uri.file("/ext"), subscriptions: [] }, () => runningSource);
		const p = await watching.open({ branch: "feature/live" });
		check("a run in progress is asked for again while the page is in sight", p.timer !== undefined, true);
		check("its Cancel run button shows, not Re-run", [/data-act="cancel" data-run="5"/.test(p.shown), /data-act="rerun"/.test(p.shown)], [true, false]);
		p.panel.visible = false;
		p.panel.setActive(false);
		check("out of sight, it isn't asked for again", p.timer, undefined);
		const before = live.filter((c) => c === "runs").length;
		p.panel.visible = true;
		p.panel.setActive(true);
		await settle();
		check("back in sight, the runs are asked for once more and the asking starts again", [live.filter((c) => c === "runs").length - before, p.timer !== undefined], [1, true]);
		p.panel.receive({ type: "toggle", key: "run:5" });
		await settle();
		p.panel.receive({ type: "toggle", key: "job:6" });
		await settle();
		p.panel.receive({ type: "toggle", key: "step:6:1" });
		await settle();
		check("a running job's log isn't asked for: GitHub gives it once the job finishes", [live.includes("log"), /GitHub gives the log once the job finishes/.test(p.shown)], [false, true]);
		clearTimeout(p.timer);
		p.panel.dispose();
	}

	// A log GitHub didn't give is asked for again when its step is opened again
	{
		const tries = [];
		const flaky = {
			repo: "owner/repo",
			actionRuns: async () => ({ runs: [{ id: 7, name: "CI", status: "completed", conclusion: "failure", createdAt: "2026-11-12T10:00:00Z", startedAt: "2026-11-12T10:00:00Z" }] }),
			actionJobs: async () => ({ jobs: [{ id: 8, name: "build", status: "completed", conclusion: "failure", steps: [{ number: 1, name: "Build", status: "completed", conclusion: "failure", startedAt: "2026-11-12T10:00:00Z" }] }] }),
			jobLog: async () => (tries.push("log"), tries.length === 1 ? { error: "connection reset" } : { log: "2026-11-12T10:00:00.5000000Z built" }),
		};
		const p = await new ActionRuns({ extensionUri: fake.vscode.Uri.file("/ext"), subscriptions: [] }, () => flaky).open({ sha: "abc1234567", number: 9 });
		for (const key of ["run:7", "job:8", "step:8:1"]) {
			p.panel.receive({ type: "toggle", key });
			await settle();
		}
		check("a log GitHub didn't give says so", /Couldn't load the log: connection reset/.test(p.shown), true);
		p.panel.receive({ type: "toggle", key: "step:8:1" });
		await settle();
		p.panel.receive({ type: "toggle", key: "step:8:1" });
		await settle();
		check("opening the step again asks for the log again, and shows it", [tries.length, /built/.test(p.shown), /Couldn't load the log/.test(p.shown)], [2, true, false]);
		p.panel.dispose();
	}

	// Two steps of one job opened before GitHub answers ask for its log once
	{
		const asked = [];
		let answer;
		const slow = {
			repo: "owner/repo",
			actionRuns: async () => ({ runs: [{ id: 7, name: "CI", status: "completed", conclusion: "failure", createdAt: "2026-11-12T10:00:00Z", startedAt: "2026-11-12T10:00:00Z" }] }),
			actionJobs: async () => ({ jobs: [{ id: 8, name: "build", status: "completed", conclusion: "failure", steps: [1, 2].map((number) => ({ number, name: `Step ${number}`, status: "completed", conclusion: "success", startedAt: "2026-11-12T10:00:00Z" })) }] }),
			jobLog: () => (asked.push("log"), new Promise((resolve) => (answer = resolve))),
		};
		const p = await new ActionRuns({ extensionUri: fake.vscode.Uri.file("/ext"), subscriptions: [] }, () => slow).open({ sha: "abc1234567", number: 9 });
		for (const key of ["run:7", "job:8"]) {
			p.panel.receive({ type: "toggle", key });
			await settle();
		}
		p.panel.receive({ type: "toggle", key: "step:8:1" });
		await settle();
		p.panel.receive({ type: "toggle", key: "step:8:2" });
		await settle();
		answer({ log: "2026-11-12T10:00:00.5000000Z built" });
		await settle();
		check("two steps of one job opened together ask for its log once, and both show it", [asked.length, /built/.test(p.shown), /Loading the log/.test(p.shown)], [1, true, false]);
		p.panel.dispose();
	}

	// Jobs GitHub didn't give are asked for again, and never stop the page
	{
		let down = false;
		const src = {
			repo: "owner/repo",
			actionRuns: async () => ({ runs: [{ id: 5, name: "CI", status: "in_progress", conclusion: "", createdAt: "2026-11-12T10:00:00Z" }] }),
			actionJobs: async () => (down ? { error: "connection reset" } : { jobs: [{ id: 6, name: "build", status: "in_progress", steps: [] }] }),
		};
		const p = await new ActionRuns({ extensionUri: fake.vscode.Uri.file("/ext"), subscriptions: [] }, () => src).open({ sha: "abc0000001", number: 9 });
		await p.toggle("run:5", true);
		down = true;
		clearTimeout(p.timer);
		p.timer = undefined;
		let error;
		await p.refresh().catch((err) => (error = err.message));
		check("jobs GitHub didn't give as a run is asked for again leave the page asking, with the jobs it had", [error, p.timer !== undefined, /build/.test(p.shown)], [undefined, true, true]);
		clearTimeout(p.timer);
		p.panel.dispose();
		const q = await new ActionRuns({ extensionUri: fake.vscode.Uri.file("/ext"), subscriptions: [] }, () => src).open({ sha: "abc0000002", number: 9 });
		await q.toggle("run:5", true);
		const said = /Couldn't load the jobs: connection reset/.test(q.shown);
		let threw;
		await q.refresh().catch((err) => (threw = err.message));
		down = false;
		await q.toggle("run:5", false);
		await q.toggle("run:5", true);
		check("a run whose jobs weren't given says so, and asks for them when it's opened again", [said, threw, /build/.test(q.shown)], [true, undefined, true]);
		clearTimeout(q.timer);
		q.panel.dispose();
	}

	// A run's jobs are those of its latest attempt, and a run folded away
	// isn't asked about once it's done
	{
		let state = { status: "in_progress", conclusion: "", attempt: 1 };
		let jobs = [{ id: 6, name: "build", status: "in_progress", steps: [] }];
		const src = {
			repo: "owner/repo",
			actionRuns: async () => ({ runs: [{ id: 5, name: "CI", createdAt: "2026-11-12T10:00:00Z", ...state }] }),
			actionJobs: async () => ({ jobs }),
		};
		const p = await new ActionRuns({ extensionUri: fake.vscode.Uri.file("/ext"), subscriptions: [] }, () => src).open({ sha: "abc0000003", number: 9 });
		await p.toggle("run:5", true);
		await p.toggle("run:5", false);
		state = { status: "completed", conclusion: "failure", attempt: 1 };
		jobs = [{ id: 6, name: "build", status: "completed", conclusion: "failure", steps: [] }];
		clearTimeout(p.timer);
		await p.refresh();
		check("a run folded away while it ran isn't asked for again once it's done", !!p.timer, false);
		await p.toggle("run:5", true);
		const job = () => (p.shown.match(/<li class="job (\w+)"/) || [])[1];
		check("and opened again, it shows its jobs as they ended", [job(), !!p.timer], ["fail", false]);
		await p.refresh();
		state = { status: "completed", conclusion: "success", attempt: 2 };
		jobs = [{ id: 7, name: "build", status: "completed", conclusion: "success", steps: [] }];
		await p.refresh();
		check("a run that ran again on GitHub while out of sight shows its new jobs", job(), "pass");
		clearTimeout(p.timer);
		p.panel.dispose();
	}

	check("running() sees a run or an open job still going", [running([{ status: "completed" }], new Map()), running([{ status: "completed" }], new Map([[1, [{ status: "in_progress" }]]])), running([{ status: "queued" }], new Map())], [false, true, true]);
	check("an empty commit says no runs ran", /No GitHub Actions ran on this commit/.test(actionsBody({ sha: "abc" }, { runs: [], jobs: new Map(), logs: new Map(), open: new Set() })), true);

	{
		// Newest first, as GitHub lists them: CI on pull_request ran twice, and
		// Lint was skipped
		const longTitle = "A pull request title long enough that the row cuts it off before its end";
		const timed = (id, name, event, conclusion, start, end, status = "completed") => ({ id, name, title: longTitle, event, status, conclusion, startedAt: `2026-11-12T10:${start}Z`, updatedAt: `2026-11-12T10:${end}Z` });
		const runs = [
			timed(4, "CI", "pull_request", "success", "05:00", "08:30"),
			timed(3, "Lint", "pull_request", "skipped", "00:00", "00:01"),
			timed(2, "Startup", "pull_request", "success", "01:00", "09:00"),
			timed(1, "CI", "pull_request", "failure", "00:00", "02:00"),
		];
		const body = (list, now) => actionsBody({ sha: "abc" }, { runs: list, jobs: new Map(), logs: new Map(), open: new Set() }, now);
		const rowOf = (html, id) => html.split('<li class="run').find((part) => part.includes(`data-toggle="run:${id}"`));
		check("a run's time sits right after its name, before the title that gets cut off", /<span class="name">Startup<\/span><span class="took"[^>]*>8m 0s<\/span><span class="muted rest">A pull request title/.test(rowOf(body(runs), 2)), true);
		check("the total counts the newest run of each workflow, not a skipped or older one", currentRuns(runs).map((r) => r.id), [4, 2]);
		check("the total runs from the first counted start to the last finish, not the sum", /<span class="total pass">.*All passed in <span class="took"[^>]*>8m 0s<\/span>/.test(body(runs)), true);
		const failed = [timed(5, "CI", "pull_request", "failure", "01:00", "04:00"), timed(2, "Startup", "pull_request", "success", "01:00", "09:00")];
		check("a failed run makes the total say it failed", /<span class="total fail">.*Failed after <span class="took"[^>]*>8m 0s<\/span>/.test(body(failed)), true);
		const going = [timed(6, "CI", "pull_request", "", "01:00", "01:30", "in_progress"), timed(2, "Startup", "pull_request", "success", "01:00", "09:00")];
		const now = Date.parse("2026-11-12T10:11:00Z");
		check("while a run goes, the total says how long so far and counts up on the page", /<span class="total pending">.*Running for <span class="took"[^>]*data-since="2026-11-12T10:01:00Z">10m 0s<\/span>/.test(body(going, now)), true);
		check("a running run's own time counts up on the page", /<span class="took" title="Running for" data-since="2026-11-12T10:01:00Z">10m 0s<\/span>/.test(rowOf(body(going, now), 6)), true);
		check("a finished run's time stays still", /data-since/.test(rowOf(body(going, now), 2)), false);
		const css = fs.readFileSync(path.join(__dirname, "../media/actions.css"), "utf8");
		check("a skipped run isn't padded in like a note, so it doesn't look nested under the run above", /\.runs > li\.muted,/.test(css), false);
		const pageHtml = require("../actions").actionsPage({ cspSource: "", nonce: "n", style: "", script: "", body: "" });
		check("the page counts a running time up each second with actions.js's own duration()", [/setInterval\(tick, 1000\)/.test(fs.readFileSync(path.join(__dirname, "../media/actions.js"), "utf8")), /const duration = function duration\(/.test(pageHtml)], [true, true]);
	}

	check.done();
})();
