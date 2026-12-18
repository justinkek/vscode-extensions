// The commit graph names the branch under the pointer: its lines, dots and
// dashed lines carry a tooltip, and one whose branch isn't known carries none
const { checker } = require("../../test-support/fake-vscode");
const { TIP_SCRIPT } = require("../../shared/tooltip");
const page = require("../commits-page");
const { openPage, fire } = require("./page-dom");

const check = checker();
const html = page.pageHtml({ cspSource: "x", nonce: "n", script: "s", style: "c" });
const day = 86400;
const commit = (sha, time, parents, { subject = `change ${sha}`, refs = [] } = {}) => ({ sha, short: sha, subject, author: "Sam", email: "sam@example.com", time, parents, pushed: true, refs });
const local = (name) => ({ name, kind: "local" });
const remote = (name) => ({ name, kind: "remote" });

const draw = (commits, options = {}, above = []) => {
	const p = openPage(html);
	const laid = page.graphBelow(above, commits, options);
	p.send({ type: "rows", groups: page.groups(commits, undefined, 9 * day, undefined, { ...options, laid }), width: laid.width, github: false, filter: {}, authors: [], more: false, statuses: {} });
	return p;
};
const tipsIn = (node) => [...new Set([...node.querySelectorAll("line"), ...node.querySelectorAll("circle")].map((n) => n.dataset.tip).filter(Boolean))];
const row = (p, sha) => p.doc.querySelector(`.commit[data-sha="${sha}"]`);
const dotTip = (p, sha) => row(p, sha).querySelector(".dot").dataset.tip;

// A merge commit's second line, and its dots
const merged = (subject, refs) => [
	commit("m", 8 * day, ["a", "b"], { subject, refs: [{ name: "HEAD", kind: "head" }, local("work")] }),
	commit("b", 7 * day, ["base"], { refs }),
	commit("a", 6 * day, ["base"]),
	commit("base", 5 * day, []),
];
const secondLine = (subject, refs) => dotTip(draw(merged(subject, refs)), "b");
check("a line from a merge of a remote-tracking branch is named after it, without the remote", secondLine("Merge remote-tracking branch 'origin/fix/name' into fix/name"), "fix/name");
check("a line from a merge of a local branch is named after it", secondLine("Merge branch 'fix/name' into work"), "fix/name");
check("a line from a merged pull request is named after the branch it came from", secondLine("Merge pull request #12 from owner/fix/name"), "fix/name");
check("a branch's label at the line's tip goes before the merge's own words", secondLine("Merge branch 'old-name'", [local("new-name")]), "new-name");
check("a merge of a commit, or one whose subject someone wrote, names no branch", [secondLine("Merge commit 'abc123'"), secondLine("bring b in")], [undefined, undefined]);
check("a merge naming one branch for two other parents names none", dotTip(draw([commit("m", 9 * day, ["a", "b", "c"], { subject: "Merge branch 'x'" }), commit("c", 8 * day, []), commit("b", 7 * day, []), commit("a", 6 * day, [])]), "b"), undefined);
{
	const p = draw([commit("m", 9 * day, ["a", "b", "c"], { subject: "Merge branches 'one' and 'two'" }), commit("c", 8 * day, []), commit("b", 7 * day, []), commit("a", 6 * day, [])]);
	check("a merge of two branches names each one's line", [dotTip(p, "b"), dotTip(p, "c")], ["one", "two"]);
}
{
	const p = draw(merged("Merge remote-tracking branch 'origin/fix/name'"));
	const named = row(p, "m").querySelectorAll("line.hit").filter((n) => n.dataset.tip === "fix/name");
	fire(named[0], "click", {});
	check("a line a merge names takes no click, since no branch may be there to focus", [named.length > 0, p.posted.filter((m) => m.type === "focus").length], [true, 0]);
	check("a branch's own line and dot name it too", [tipsIn(row(p, "a")).some((t) => t.startsWith("work")), dotTip(p, "a")], [true, "work"]);
	const heading = p.doc.querySelectorAll(".heading").find((h) => h.querySelectorAll("line.hit").length);
	check("a day's heading names the lines passing it", tipsIn(heading).sort(), ["fix/name", "work"]);
}
check("several branches at one commit are all listed, a remote copy once", dotTip(draw([commit("a", 8 * day, [], { refs: [local("one"), remote("origin/one"), local("two"), remote("origin/three")] })]), "a"), "one, two, origin/three");
{
	const below = merged("").slice(1);
	const p = draw(below, {}, [{ sha: "m", parents: ["a", "b"], refs: [], subject: "Merge branch 'fix/name'" }]);
	check("a line from a merge above the commits loaded keeps its name", dotTip(p, "b"), "fix/name");
}
{
	const list = [commit("s", 8 * day, ["base"]), commit("t", 7 * day, ["base"], { refs: [remote("origin/gone")] }), commit("base", 5 * day, [])];
	const ended = new Map([["origin/gone", { state: "MERGED", number: 9, mergeCommit: "s" }]]);
	const p = draw(list, { trunk: { sha: "s", name: "main" }, ended });
	const dashed = row(p, "s").querySelectorAll("line.hit").filter((n) => n.dataset.tip === "origin/gone, squashed into #9");
	fire(dashed[0], "click", {});
	check("a squashed branch's dashed line names it, and takes no click", [dashed.length, p.posted.filter((m) => m.type === "focus").length], [1, 0]);
}

// The shared tooltip beside the pointer
{
	const listeners = {};
	const tip = { dataset: {}, style: {}, setAttribute() {}, offsetWidth: 40, offsetHeight: 20 };
	const documentElement = { addEventListener() {} };
	const doc = { createElement: () => tip, body: { append() {} }, documentElement, querySelectorAll: () => [tip], addEventListener: (type, fn) => (listeners[type] = fn) };
	const timers = [];
	new Function("document", "window", "setTimeout", "clearTimeout", TIP_SCRIPT)(doc, { innerWidth: 800, innerHeight: 600 }, (fn) => timers.push(fn), () => {});
	const line = (text) => {
		const n = { dataset: { tip: text, tipAt: "pointer" }, isConnected: true, hasAttribute: () => false, getBoundingClientRect: () => ({ left: 0, width: 4, top: 0, bottom: 400 }) };
		n.closest = () => n;
		return n;
	};
	const over = (target, clientX, clientY) => listeners.mouseover({ target, clientX, clientY });
	over(line("fix"), 100, 50);
	timers.at(-1)();
	check("a line's tooltip shows beside the pointer, not under the line's end", [tip.hidden, tip.style.left, tip.style.top], [false, "80px", "68px"]);
	over(line("fix"), 100, 90);
	check("moving on along the same branch keeps it shown, beside the pointer", [tip.hidden, tip.style.top], [false, "108px"]);
	over(line("other"), 100, 120);
	check("another branch's line hides it until the pointer rests there", tip.hidden, true);
}

check.done();
