// Checks the overview's base branch button: who gets it, the list of branches
// it opens, what it asks, what it sends, and what follows.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const storage = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "change-base.")), "justinkek.pull-requests");
fs.mkdirSync(storage);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { Overviews, overviewBody } = require("../overview");
const { githubSource, overviewOf } = require("../source-github");
const { ThisPullRequest } = require("../this-pull-request");
const { CHANGES } = require("../../shared/send-guard");

const overview = { id: "PR7", number: 7, title: "Cart", url: "https://github.com/owner/repo/pull/7", state: "OPEN", canEdit: true, base: "main", head: "feature/cart", headOid: "abc1234", author: "ana", created: new Date().toISOString(), body: "", bodyHtml: "", timeline: [], checks: [], reviewers: [], assignees: [], labels: [], reactions: [] };
const body = (more) => overviewBody({ ...overview, ...more }, Date.now(), "", {});
const button = (html) => (html.match(/<button[^>]*data-edit="base"[^>]*>[^<]*<\/button>/) || [""])[0];

(async () => {
	check("the base of an open one you may change is a button, named for a screen reader", [/>main<\/button>$/.test(button(body())), /aria-label="main, change the base branch"/.test(button(body())), !!button(body({ state: "DRAFT" }))], [true, true, true]);
	check("one you may not change, a merged one and a closed one have none", [{ canEdit: false }, { state: "MERGED" }, { state: "CLOSED" }].map((more) => button(body(more))), ["", "", ""]);
	check("its message goes through the double-send guard", CHANGES.includes("editBase"), true);

	{
		const calls = [];
		let refuse;
		const run = async (command, args) => {
			calls.push(args.join(" "));
			const query = args.find((a) => a.startsWith("query=")) || "";
			if (query.includes("refs(")) return { out: JSON.stringify({ data: { repository: { refs: { pageInfo: { hasNextPage: true }, nodes: [{ name: "main" }, { name: "dev" }] } } } }) };
			return refuse && args.includes("PATCH") ? { err: refuse, out: "" } : { out: "{}" };
		};
		const source = githubSource({ run, dir: "/repo", repo: "owner/repo", known: [["PR7", { kind: "pull", number: 7 }]] });
		check("the repository's branches, and whether there are more", await source.branchChoices("de"), { branches: ["main", "dev"], more: true });
		check("GitHub is asked for those matching what's typed", calls.pop().endsWith("-f q=de"), true);
		check("the base is changed", [await source.setBase("PR7", "dev"), calls.pop()], [{}, "api -X PATCH repos/owner/repo/pulls/7 -f base=dev"]);
		refuse = "gh: Not Found (HTTP 404)";
		check("a refusal is told", await source.setBase("PR7", "dev"), { error: refuse });
		const node = (nameWithOwner) => overviewOf({ id: "PR7", number: 7, url: "https://github.com/owner/repo/pull/7", state: "OPEN", baseRefName: "main", headRefName: "main", headRepository: { nameWithOwner } });
		check("whether its branch is another repository's", [node("owner/repo").fork, node("someone/repo").fork], [false, true]);
	}

	const done = [];
	let base = "main";
	let refused;
	let listed = { branches: ["dev", "main", "feature/cart", "release/1"], more: false };
	const asked = [];
	const source = {
		repo: "owner/repo",
		overview: async () => ({ overview: { ...overview, base } }),
		branchChoices: async (text) => (asked.push(text), listed),
		setBase: async (id, branch) => {
			done.push([id, branch]);
			if (!refused) base = branch;
			return refused ? { error: refused } : {};
		},
	};
	const context = fakeContext({ globalState: {}, globalStorage: storage });
	context.extensionUri = fake.vscode.Uri.file(path.join(__dirname, ".."));
	const after = [];
	const overviews = new Overviews(context, () => source, () => "feature/cart", { login: () => "me", changed: () => after.push("changed"), baseChanged: (...args) => after.push(args) });
	await overviews.open(7);
	await settle();
	const panel = fake.panels.find((p) => p.viewType === "pullRequests.overview");
	const acted = () => panel.posted.filter((m) => m.type === "acted").at(-1);
	const shownBase = () => (button(panel.posted.filter((m) => m.type === "render").at(-1).html).match(/>([^<]*)</) || [])[1];
	const start = async () => {
		const answered = panel.receive({ type: "editBase", send: "send1" });
		await settle();
		return { picker: fake.quickPicks.at(-1), answered };
	};
	const rows = (picker) => picker.items.map((i) => i.label);

	let { picker, answered } = await start();
	check("it lists the branches without its own and the one it merges into", rows(picker), ["dev", "release/1"]);
	picker.hide();
	await answered;
	check("closing the list changes nothing", [done, acted(), picker.disposed], [[], { type: "acted", error: null, box: "base", send: "send1" }, true]);

	({ picker, answered } = await start());
	fake.answers.push(undefined);
	picker.accept(picker.items[0]);
	await answered;
	check("it asks first, naming both branches", [fake.messages.at(-1).text, fake.messages.at(-1).items, done], ["Change the base of #7 from main to dev?", ["Change Base"], []]);

	refused = "gh: A pull request already exists (HTTP 422)";
	({ picker, answered } = await start());
	fake.answers.push("Change Base");
	picker.accept(picker.items[0]);
	await answered;
	await settle();
	check("a refusal says why, and nothing is shown as changed", [acted(), shownBase(), after], [{ type: "acted", error: `GitHub didn't change the base branch: ${refused}`, box: "base", send: "send1" }, "main", []]);

	refused = undefined;
	done.length = 0;
	({ picker, answered } = await start());
	fake.answers.push("Change Base");
	picker.accept(picker.items[0]);
	await answered;
	await settle();
	check("once you say so it's changed, and the overview, the list and this branch's views follow", [done, acted(), shownBase(), after], [[["PR7", "dev"]], { type: "acted", error: undefined, box: "base", send: "send1" }, "dev", [[7, "dev"], "changed"]]);

	listed = { branches: ["main"], more: true };
	asked.length = 0;
	({ picker, answered } = await start());
	listed = { branches: ["release/2"], more: false };
	picker.setValue("re");
	picker.setValue("rel");
	await wait(350);
	check("past a hundred branches, typing asks GitHub once it rests", [asked, rows(picker)], [["", "rel"], ["release/2"]]);
	picker.setValue("");
	check("with nothing typed, the first ones are back", rows(picker), ["main"]);
	picker.hide();
	await answered;

	listed = { error: "gh: offline" };
	({ answered } = await start());
	await answered;
	check("branches that can't be listed say so", acted().error, "Couldn't list the branches: gh: offline");

	after.length = 0;
	panel.posted.length = 0;
	check("a change whose window reloaded, once made, is followed here too", [overviews.settle({ key: "owner/repo#7", base: "dev" }, false), after], [false, ["changed", [7, "dev"]]]);
	after.length = 0;
	check("one refused is not", [overviews.settle({ key: "owner/repo#7", base: "dev" }, true), after], [false, []]);

	{
		const ran = [];
		const view = { pr: { number: 7 }, owner: { dir: "/repo" }, bases: new Map([["a", 1]]), run: async (command, args) => (ran.push(args.slice(2).join(" ")), { out: "" }), threadsChanged: () => ran.push("asked") };
		await ThisPullRequest.prototype.baseChanged.call(view, 8, "dev");
		check("another pull request's change leaves this branch's views", ran, []);
		await ThisPullRequest.prototype.baseChanged.call(view, 7, "dev");
		check("its own fetches the branch, forgets where it left the last one and asks GitHub again", [ran, view.bases.size], [["fetch --quiet --no-tags origin +refs/heads/dev:refs/remotes/origin/dev", "asked"], 0]);
	}
	fs.rmSync(path.dirname(storage), { recursive: true, force: true });
	check.done();
})();
