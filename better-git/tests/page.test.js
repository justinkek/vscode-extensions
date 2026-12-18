// The Commits page's own script, run against a stand-in for its document:
// what a drag may drop on, and how the labels and the branch point draw
const { checker } = require("../../test-support/fake-vscode");
const page = require("../commits-page");
const { openPage, fire } = require("./page-dom");

const check = checker();
const html = page.pageHtml({ cspSource: "x", nonce: "n", script: "s", style: "c" });
const day = 86400;
const commit = (sha, time, parents, refs = []) => ({ sha, short: sha, subject: `change ${sha}`, author: "Sam", email: "sam@example.com", time, parents, pushed: true, refs });

{
	// Each lane's colour is the theme's at full strength: a partly see-through
	// one loses its see-through part, in every lane colour and whatever form
	// the theme writes it in, in the side bar and the overlay alike
	const theme = {
		"--vscode-sideBar-background": "#181818",
		"--vscode-editor-background": "#1f1f1f",
		"--vscode-charts-blue": "#3794ff",
		"--vscode-charts-green": "rgb(137, 209, 133)",
		"--vscode-charts-orange": "rgba(234, 92, 0, 0.33)",
		"--vscode-charts-purple": "#b180d780",
		"--vscode-charts-yellow": "rgb(204 167 0 / 50%)",
		"--vscode-charts-red": "#f14c4c",
	};
	const side = openPage(html, { theme });
	const solid = (p) => [0, 1, 2, 3, 4, 5].map((i) => p.rootStyle.get(`--lane-${i}-solid`));
	const full = ["rgb(55, 148, 255)", "rgb(137, 209, 133)", "rgb(234, 92, 0)", "rgb(177, 128, 215)", "rgb(204, 167, 0)", "rgb(241, 76, 76)"];
	check("in the side bar, every lane colour is the theme's at full strength, a see-through one included", solid(side), full);
	const overlayHtml = page.pageHtml({ cspSource: "x", nonce: "n", script: "s", style: "c", overlay: true });
	check("and the same in the overlay", solid(openPage(overlayHtml, { theme })), full);
	check(
		"a faint lane mixes that full-strength colour into the background",
		/\.graph line\.dim,\s*\.graph circle\.dim \{\s*stroke: color-mix\(in srgb, var\(--lane\) 35%, var\(--graph-background\)\)/.test(require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8")),
		true,
	);
	const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
	check(
		"each lane draws in its solid colour, with the theme's own until the page has set it",
		[0, 1, 2, 3, 4, 5].map((i) => new RegExp(`\\.lane-${i} \\{\\s*--lane: var\\(--lane-${i}-solid, var\\(--vscode-charts-`).test(css)),
		[true, true, true, true, true, true],
	);
}
// The branch's own c, b, a on one day, then main's m on an older day
const commits = [
	commit("c", 5 * day, ["b"], [{ name: "HEAD", kind: "head" }, { name: "docs/one", kind: "local" }, { name: "origin/docs/one", kind: "remote" }]),
	commit("b", 5 * day - 60, ["a"]),
	commit("a", 5 * day - 120, ["m"]),
	commit("m", 2 * day, [], [{ name: "origin/main", kind: "remote" }]),
];
const groups = page.groups(commits, undefined, 6 * day, new Set(["c", "b", "a"]), { trunk: { sha: "m", name: "main" }, forkedAt: { sha: "m", name: "main" } });

const p = openPage(html);
p.send({ type: "rows", groups, width: 2, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
const rowOf = (sha) => p.doc.querySelector(`.commit[data-sha="${sha}"]`);
const transfer = () => ({ dropEffect: "move", effectAllowed: "", setData() {} });
const moves = () => p.posted.filter((m) => m.type === "move");

fire(rowOf("b"), "dragstart", { dataTransfer: transfer() });
check("while a commit is dragged, the page says so", p.doc.body.classList.contains("dragging"), true);
const overMain = fire(rowOf("m"), "dragover", { dataTransfer: transfer() });
check(
	"a drag over one of main's commits is refused, showing the not-allowed cursor, and goes no further up the page",
	[overMain.defaultPrevented, overMain.dataTransfer.dropEffect, overMain.stopped],
	[false, "none", true],
);
fire(rowOf("m"), "drop", { dataTransfer: transfer() });
const heading = p.doc.querySelector(".heading");
const overHeading = fire(heading, "dragover", { dataTransfer: transfer() });
fire(heading, "drop", { dataTransfer: transfer() });
check("a drop on main's commit or a day heading moves nothing", [moves(), overHeading.defaultPrevented], [[], false]);

fire(rowOf("b"), "dragstart", { dataTransfer: transfer() });
const zones = p.doc.querySelectorAll(".dropzone");
check("one place to drop sits just below the branch's oldest own commit", [zones.length, zones[0] && zones[0].parentNode.children.indexOf(zones[0]) === zones[0].parentNode.children.indexOf(rowOf("a")) + 1], [1, true]);
const overZone = fire(zones[0], "dragover", { dataTransfer: transfer() });
fire(zones[0], "drop", { dataTransfer: transfer() });
check("a drop there moves the commit below the oldest", [overZone.defaultPrevented, moves()], [true, [{ type: "move", moved: ["b"], target: "a", below: true }]]);
check("and the drag is over", p.doc.body.classList.contains("dragging"), false);

const chips = rowOf("c").querySelectorAll(".ref");
check(
	"a local branch and its remote copy at one commit draw as one label with a cloud, its tooltip naming the remote",
	[chips.map((c) => c.text), chips[1].title, chips[1].querySelectorAll(".cloud").length],
	[["HEAD", "docs/one"], "docs/one, also on origin. Click to focus this branch", 1],
);
check("the commit the branch left main at says nothing more when main's own label is on it", [rowOf("m").querySelector(".fork"), rowOf("c").querySelector(".fork")], [null, null]);
{
	// main moved on since, so the commit the branch left it at has no label
	const moved = [...commits.slice(0, 3), commit("m", 2 * day, [])];
	const f = openPage(html);
	f.send({ type: "rows", groups: page.groups(moved, undefined, 6 * day, new Set(["c", "b", "a"]), { trunk: { sha: "m", name: "main" }, forkedAt: { sha: "m", name: "main" } }), width: 2, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
	const fork = f.doc.querySelector('.commit[data-sha="m"]').querySelector(".fork");
	check("the commit the branch left main at is marked when no label there names main", fork && fork.text, "branched from main");
}
{
	// A commit a pull request squashed into main says the branch it came from
	const squashed = [{ ...commit("q", 2 * day, []), subject: "add the scripts (#12)" }];
	const f = openPage(html);
	f.send({ type: "rows", groups: page.groups(squashed, undefined, 6 * day, undefined, { mergedFrom: new Map([[12, "feature/scripts"]]) }), width: 1, github: false, filter: {}, authors: [], more: false, statuses: {} });
	const from = f.doc.querySelector('.commit[data-sha="q"]').querySelector(".merged-from");
	check("a squash-merged commit's row says the branch its pull request merged from", [from && from.text, from && from.title], ["merged from feature/scripts ·", "Pull request #12 merged this from feature/scripts"]);
}

const opens = () => p.posted.filter((m) => m.type === "open").map((m) => m.sha);
fire(rowOf("b").querySelector(".graph"), "click", { shiftKey: false, metaKey: false, ctrlKey: false });
check("a click in the graph beside a commit opens nothing", opens(), []);
const plain = { shiftKey: false, metaKey: false, ctrlKey: false };
fire(rowOf("b").querySelector(".card"), "click", plain);
check("a click on the commit's card only picks it", [opens(), rowOf("b").classList.contains("selected")], [[], true]);
fire(rowOf("b").querySelector(".card"), "click", plain);
fire(rowOf("b").querySelector(".card"), "dblclick", plain);
check("a double-click opens it, once", opens(), ["b"]);
fire(rowOf("b").querySelector(".graph"), "dblclick", plain);
check("a double-click in the graph beside it opens nothing", opens(), ["b"]);
fire(rowOf("b").querySelector(".card"), "dblclick", { ...plain, metaKey: true });
check("nor one with Cmd held, which picks", opens(), ["b"]);
{
	// One click on a commit lists the files it changed under its row, asked of
	// the extension once; a file opens its own diff; a click again, a click on
	// another commit or Escape hides them; a double-click's second click
	// leaves them as its first set them
	const f = openPage(html);
	f.send({ type: "rows", groups, width: 2, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
	const rowIn = (sha) => f.doc.querySelector(`.commit[data-sha="${sha}"]`);
	const asked = () => f.posted.filter((m) => m.type === "changes").map((m) => m.sha);
	const listed = (sha) => rowIn(sha).querySelector(".changes");
	fire(rowIn("b").querySelector(".card"), "click", { ...plain, detail: 1 });
	check("one click on a commit asks for its files and shows that they're coming under its row", [asked(), listed("b") && listed("b").textContent], [["b"], "Listing the files…"]);
	f.send({ type: "changes", sha: "b", files: [{ status: "M", path: "docs/guide.md", added: 3, deleted: 1 }, { status: "R", path: "src/new.js", from: "src/old.js", added: 0, deleted: 0 }, { status: "A", path: "logo.png" }] });
	const items = () => [...rowIn("b").querySelectorAll(".change")];
	check(
		"each file shows its change, name, folder and lines added and deleted, a binary file saying so",
		items().map((b) => b.querySelectorAll("span").map((x) => x.textContent)),
		[
			["M", "guide.md", "docs", "+3 −1"],
			["R", "new.js", "src", "+0 −0"],
			["A", "logo.png", "binary"],
		],
	);
	check("the row is still the one picked", rowIn("b").classList.contains("selected"), true);
	const openClick = fire(items()[0], "click", { ...plain, detail: 1 });
	check("a file opens its own diff of that commit, and the click goes no further", [f.posted.filter((m) => m.type === "openChange"), openClick.stopped], [[{ type: "openChange", sha: "b", path: "docs/guide.md" }], true]);
	fire(rowIn("b").querySelector(".card"), "click", { ...plain, detail: 1 });
	check("a click on the commit again hides its files", listed("b"), null);
	fire(rowIn("b").querySelector(".card"), "click", { ...plain, detail: 1 });
	check("and one more shows them again without asking a second time", [!!listed("b"), asked()], [true, ["b"]]);
	fire(rowIn("a").querySelector(".card"), "click", { ...plain, detail: 1 });
	check("a click on another commit hides the first's files and lists its own", [listed("b"), !!listed("a"), asked()], [null, true, ["b", "a"]]);
	const esc = fire(f.doc, "keydown", { key: "Escape" });
	check("Escape hides them, and goes no further", [listed("a"), esc.defaultPrevented, f.posted.filter((m) => m.type === "close").length], [null, true, 0]);
	fire(rowIn("c").querySelector(".card"), "click", { ...plain, detail: 1 });
	fire(rowIn("c").querySelector(".card"), "click", { ...plain, detail: 2 });
	fire(rowIn("c").querySelector(".card"), "dblclick", plain);
	check("a double-click shows the files once, and opens the commit", [!!listed("c"), f.posted.filter((m) => m.type === "open").map((m) => m.sha)], [true, ["c"]]);
	fire(rowIn("a").querySelector(".card"), "click", { ...plain, metaKey: true, detail: 1 });
	check("a click with Cmd held only adds to the commits picked", [!!listed("c"), !!listed("a")], [true, false]);
	f.send({ type: "changes", sha: "m", problem: "bad object m" });
	fire(rowIn("m").querySelector(".card"), "click", { ...plain, detail: 1 });
	check("a commit git couldn't list says so", listed("m").textContent, "Couldn't list the files: bad object m");
	const askedForM = () => asked().filter((sha) => sha === "m").length;
	fire(rowIn("m").querySelector(".card"), "click", { ...plain, detail: 1 });
	const before = askedForM();
	fire(rowIn("m").querySelector(".card"), "click", { ...plain, detail: 1 });
	check("opened again, its files are asked for again", askedForM() - before, 1);
	f.send({ type: "changes", sha: "m", files: [{ status: "M", path: "a.md", added: 1, deleted: 0 }] });
	check("and listed once git answers", listed("m").querySelectorAll(".change").length, 1);
}
{
	// A double-click on a control in the card acts on that control alone: its
	// two clicks act twice, and the commit doesn't open
	const copy = rowOf("c").querySelector(".copy");
	fire(copy, "click", plain);
	fire(copy, "click", plain);
	fire(copy, "dblclick", plain);
	const label = rowOf("c").querySelector(".focusable");
	fire(label, "click", plain);
	fire(label, "click", plain);
	fire(label, "dblclick", plain);
	check("a double-click on the copy button or a branch label doesn't open the commit", opens(), ["b"]);
	check("the copy button's two clicks copy twice", p.posted.filter((m) => m.type === "copy").length, 2);
	// A double-click on the subject selects a word of it, as text does
	fire(rowOf("c").querySelector(".subject"), "dblclick", plain);
	check("a double-click on the subject doesn't open the commit, so it selects a word", opens(), ["b"]);
	fire(rowOf("c").querySelector(".meta"), "dblclick", plain);
	check("one elsewhere on the card still opens it", opens(), ["b", "c"]);
}

{
	const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
	const rule = (selector) => (css.match(new RegExp(`(^|\\n)${selector.replace(/[.#]/g, "\\$&")} \\{([^}]*)\\}`)) || [])[2] || "";
	check(
		"the search box and filters stay at the top while the list scrolls, on a solid background in the side bar and the overlay",
		[/position: sticky/.test(rule("#filters")), /top: 0/.test(rule("#filters")), /background: var\(--vscode-sideBar-background\)/.test(rule("#filters")), /background: var\(--vscode-editor-background\)/.test(rule("body.overlay #filters"))],
		[true, true, true, true],
	);
}

{
	// The path search: the tracked files come when the menu opens, and the
	// typed letters find them loosely, as Cmd+P does
	const q = openPage(html);
	q.send({ type: "rows", groups: [], width: 0, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
	const byId = (id) => q.doc.getElementById(id);
	fire(byId("pathButton"), "click");
	check("opening All files asks for the folder's files", q.posted.filter((m) => m.type === "files").length, 1);
	q.send({ type: "files", files: ["board/", "src/", "board/page.tsx", "board/cells/grid.tsx", "src/app.js", "backup/readme.md"], current: "src/app.js" });
	const rows = () => byId("pathMatches").querySelectorAll(".match").map((b) => [b.querySelector(".label") ? b.querySelector(".label").textContent : "", b.querySelector(".name").textContent]);
	check("with nothing typed, the current file comes first", rows()[0], ["Current file", "src/app.js"]);
	const type = (text) => {
		byId("path").value = text;
		fire(byId("path"), "input");
	};
	type("brdpg");
	check("the typed letters in order find a file loosely, best first", rows()[0], ["", "board/page.tsx"]);
	check("the matched letters are bold", byId("pathMatches").querySelectorAll(".match")[0].querySelectorAll("b").map((b) => b.textContent).join(""), "brdpg");
	type("grid");
	check("a file's own name ranks over letters spread along its folders", rows()[0], ["", "board/cells/grid.tsx"]);
	type("zzz");
	check("letters no path holds list nothing", rows(), []);
	type("b");
	const filters = () => q.posted.filter((m) => m.type === "filter").map((m) => m.filter.path);
	fire(byId("path"), "keydown", { key: "ArrowDown", preventDefault() {} });
	check("the arrow keys move the picked row", byId("pathMatches").querySelectorAll(".match").findIndex((b) => b.classList.contains("active")), 1);
	const second = rows()[1][1];
	fire(byId("path"), "keydown", { key: "Enter", preventDefault() {} });
	check("Enter picks it", filters().at(-1), second);
	fire(byId("pathButton"), "click");
	type("board/**/*.tsx");
	check("a pattern lists itself, not the files", rows(), [["Commits to files matching", "board/**/*.tsx"]]);
	fire(byId("path"), "keydown", { key: "Enter", preventDefault() {} });
	check("and Enter filters by it", filters().at(-1), "board/**/*.tsx");
	check("the chip shows the pattern", byId("pathEdit").textContent, "board/**/*.tsx");
	fire(byId("pathClear"), "click");
	fire(byId("pathButton"), "click");
	check("each time the menu opens, the files are asked for again", q.posted.filter((m) => m.type === "files").length, 3);
	q.send({ type: "files", files: ["src/", "src/app.js", "src/new.js"], current: "src/new.js" });
	check("so the file open now comes first", rows()[0], ["Current file", "src/new.js"]);
	fire(byId("pathButton"), "click");
	check("closing it asks for nothing", q.posted.filter((m) => m.type === "files").length, 3);
}

{
	// The Tags menu: the tags come when it opens, newest first, with a box to
	// narrow them once there are more than ten, and a pick goes to its commit
	const q = openPage(html);
	q.send({ type: "rows", groups, width: 2, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
	const byId = (id) => q.doc.getElementById(id);
	fire(byId("tagButton"), "click");
	check("opening Tags asks for the repository's tags and says it's listing them", [q.posted.filter((m) => m.type === "tags").length, byId("tagMatches").textContent], [1, "Listing the tags…"]);
	q.send({ type: "tags", tags: [] });
	check("a repository with none says so", byId("tagMatches").textContent, "This repository has no tags.");
	const two = [{ name: "v2", sha: "b".repeat(40), time: 5 * day }, { name: "v1", sha: "a".repeat(40), time: 4 * day }];
	fire(byId("tagButton"), "click");
	fire(byId("tagButton"), "click");
	q.send({ type: "tags", tags: two });
	const names = () => byId("tagMatches").querySelectorAll("button").map((b) => b.querySelector(".name").textContent);
	check("a few tags list in the order sent, with no box to narrow them", [names(), byId("tagFilter").hidden], [["v2", "v1"], true]);
	const many = Array.from({ length: 12 }, (_, i) => ({ name: i === 3 ? "release-3" : `v${12 - i}`, sha: String(i).repeat(40).slice(0, 40), time: (12 - i) * day }));
	fire(byId("tagButton"), "click");
	fire(byId("tagButton"), "click");
	q.send({ type: "tags", tags: many });
	check("more than ten show the box", [byId("tagFilter").hidden, names().length], [false, 12]);
	byId("tagFilter").value = "rel";
	fire(byId("tagFilter"), "input");
	check("typing in it narrows the list to the tags holding the letters", names(), ["release-3"]);
	fire(byId("tagFilter"), "keydown", { key: "Enter", preventDefault() {} });
	check("Enter goes to the first one left, and closes the menu", [q.posted.filter((m) => m.type === "goToTag").map((m) => m.name), byId("tagList").hidden], [["release-3"], true]);
	q.send({ type: "rows", groups, width: 2, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {}, reveal: "b", pick: "b" });
	check("the commit the extension went to is picked, as a click picks it", q.doc.querySelector('.commit[data-sha="b"]').classList.contains("selected"), true);
}

{
	// On main, a branch whose pull request #9 was squashed into s, and one
	// whose pull request #10 was closed
	const list = [
		commit("s", 5 * day, ["m"], [{ name: "main", kind: "local" }]),
		commit("t", 5 * day - 60, ["m"], [{ name: "origin/squashed", kind: "remote" }]),
		commit("u", 5 * day - 120, ["m"], [{ name: "origin/dropped", kind: "remote" }]),
		commit("m", 2 * day, []),
	];
	const ended = new Map([
		["origin/squashed", { state: "MERGED", number: 9, mergeCommit: "s" }],
		["origin/dropped", { state: "CLOSED", number: 10 }],
	]);
	const drawn = page.groups(list, undefined, 6 * day, new Set(), { trunk: { sha: "s", name: "main" }, ended });
	const q = openPage(html);
	q.send({ type: "rows", groups: drawn, width: page.lanes(list, page.LANES, { trunk: { sha: "s", name: "main" }, ended }).width, github: true, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
	const at = (sha) => q.doc.querySelector(`.commit[data-sha="${sha}"]`);
	const dashed = (sha) => at(sha).querySelectorAll("line").filter((l) => l.classList.contains("dashed"));
	check("the squashed branch's tip and the commit it became each draw a piece of a dashed line", [dashed("t").length, dashed("s").length, dashed("u").length, dashed("m").length], [1, 1, 0, 0]);
	const note = (sha) => at(sha).querySelector(".ended");
	check(
		"the squashed branch says what it became and the closed one that it was closed, each with its pull request",
		[note("t") && note("t").textContent, note("u") && note("u").textContent, note("s")],
		["squashed into #9", "closed #10", null],
	);
	fire(note("t").querySelector(".pr"), "click");
	check("the pull request link opens it", q.posted.filter((m) => m.type === "pullRequest").map((m) => m.number), [9]);
	check("both branches' rows are greyed out, main's aren't", ["t", "u", "s", "m"].map((sha) => at(sha).classList.contains("faded")), [true, true, false, false]);
}

{
	const r = openPage(html);
	const signed = { ...commit("s", 5 * day, []), committer: { name: "Mo", email: "mo@example.com" } };
	const drawn = page.groups([signed], (name) => `avatar of ${name}`, 6 * day, undefined, { signers: { s: { name: "Ari", email: "ari@example.com" } } });
	const send = (filter) => r.send({ type: "rows", groups: drawn, width: 1, github: false, filter, authors: [{ name: "Ana", email: "ana@example.com", src: "" }], more: false, base: "origin/main", statuses: {} });
	send({});
	const rolePick = () => r.doc.getElementById("rolePick");
	check("the role picker beside the user filter shows only once a person is picked", rolePick().hidden, true);
	const faces = r.doc.querySelector('.commit[data-sha="s"]').querySelectorAll(".avatar");
	check(
		"the committer and the signer show after the author, each hover listing what they did, and the byline names every role",
		[faces.map((f) => f.title), r.doc.querySelector('.commit[data-sha="s"]').querySelector(".byline").text],
		[["Sam: author", "Mo: committer", "Ari: signer"], "Sam · committed by Mo · signed by Ari · yesterday"],
	);
	const once = page.groups([{ ...commit("o", 5 * day, []), coAuthors: [{ name: "Ari", email: "ari@example.com" }], committer: { name: "Mo", email: "mo@example.com" } }], () => "src", 6 * day, undefined, { signers: { o: { name: "Mo", email: "MO@example.com" } } })[0].commits[0];
	check(
		"a person in several roles has one avatar listing them all, and the byline groups their roles",
		[once.avatars.map((a) => a.title), once.byline],
		[["Sam: author", "Ari: co-author", "Mo: committer and signer"], "Sam and Ari · committed and signed by Mo · yesterday"],
	);
	const self = page.groups([{ ...commit("p", 5 * day, []), committer: { name: "Sam", email: "sam@example.com" } }], () => "src", 6 * day, undefined, { signers: { p: { name: "Sam", email: "sam@example.com" } } })[0].commits[0];
	check("an author who committed and signed shows once, and the byline leaves those roles out", [self.avatars.map((a) => a.title), self.byline], [["Sam: author, committer and signer"], "Sam · yesterday"]);
	send({ author: "ana@example.com", role: "committer" });
	check("with a person picked it shows, naming the role picked", [rolePick().hidden, r.doc.getElementById("role").textContent], [false, "Committer"]);
	fire(r.doc.getElementById("role"), "click", { stopPropagation() {} });
	const choices = r.doc.getElementById("roles").querySelectorAll(".choice");
	check("it offers author or co-author, then each role alone", choices.map((c) => c.textContent), ["Author or co-author", "Author", "Co-author", "Committer", "Signer"]);
	fire(choices[4], "click", { stopPropagation() {} });
	check("picking one asks for that person's commits in that role", r.posted.filter((m) => m.type === "filter").at(-1).filter, { author: "ana@example.com", role: "signer" });
	fire(r.doc.getElementById("author"), "click", { stopPropagation() {} });
	fire(r.doc.getElementById("authors").querySelectorAll(".choice")[0], "click", { stopPropagation() {} });
	check("All users keeps the role picked, and Clear doesn't show for a role alone", [r.posted.filter((m) => m.type === "filter").at(-1).filter, rolePick().hidden, r.doc.getElementById("clearFilters").hidden], [{ role: "signer" }, true, true]);
	send({});
	check("with no branch picked, the branch menu reads This branch only and Clear doesn't show", [r.doc.getElementById("branch").textContent, r.doc.getElementById("clearFilters").hidden], ["This branch only", true]);
	fire(r.doc.getElementById("branch"), "click", { stopPropagation() {} });
	const branchChoices = r.doc.getElementById("branches").querySelectorAll(".choice");
	check("This branch only is the one on", branchChoices.filter((c) => c.classList.contains("on")).map((c) => c.textContent), ["This branch only"]);
	fire(branchChoices.find((c) => c.textContent === "All branches"), "click", { stopPropagation() {} });
	check("picking All branches asks for every branch", r.posted.filter((m) => m.type === "filter").at(-1).filter, { branch: "all" });
	send({ branch: "all" });
	check("and Clear shows, to go back to this branch only", r.doc.getElementById("clearFilters").hidden, false);
}

{
	// The user list shows the people seen in the role picked
	const r = openPage(html);
	const people = [
		{ name: "Ana", email: "ana@example.com", roles: ["author"], src: "" },
		{ name: "Cy", email: "cy@example.com", roles: ["committer"], src: "" },
		{ name: "Mo", email: "mo@example.com", roles: ["coauthor", "signer"], src: "" },
	];
	const send = (filter) => r.send({ type: "rows", groups: [], width: 1, github: false, filter, authors: people, more: false, base: "origin/main", statuses: {} });
	const list = () => r.doc.getElementById("authors");
	const names = () => list().querySelectorAll(".choice").map((c) => c.textContent);
	const roleButtons = () => list().querySelectorAll("button.role");
	send({});
	fire(r.doc.getElementById("author"), "click");
	check(
		"the user list opens with the roles first, author or co-author picked",
		[roleButtons().map((b) => b.textContent), roleButtons().map((b) => b.getAttribute("aria-pressed"))],
		[
			["Author or co-author", "Author", "Co-author", "Committer", "Signer"],
			["true", "false", "false", "false", "false"],
		],
	);
	const byDefault = names();
	fire(roleButtons()[3], "click");
	const committers = names();
	check("picking a role keeps the list open and sends the role", [list().hidden, r.posted.filter((m) => m.type === "filter").at(-1).filter], [false, { role: "committer" }]);
	fire(roleButtons()[4], "click");
	const signers = names();
	send({ role: "signer", author: "ana@example.com" });
	const picked = names();
	check(
		"the user list shows authors and co-authors by default, then only the role picked, keeping the person picked",
		[byDefault, committers, signers, picked],
		[
			["All users", "Ana", "Mo"],
			["All users", "Cy"],
			["All users", "Mo"],
			["All users", "Ana", "Mo"],
		],
	);
}

{
	// The signature badge left of the short SHA, as GitHub's commits page shows it
	const at = (sha, pushed = true) => ({ ...commit(sha, 5 * day, []), pushed });
	const list = [at("v"), at("u"), at("w"), at("k"), at("q"), at("n", false), at("l", false), { ...at("g", false), merged: true }];
	const drawn = page.groups(list, undefined, 6 * day, undefined, { graph: false, signers: { v: { name: "Ana", email: "ana@example.com" }, l: { name: "Ana", email: "ana@example.com" } } });
	const statuses = {
		v: { verified: true, signed: true, signer: { name: "Ana", email: "ana@example.com" } },
		u: { verified: false, signed: false },
		w: { verified: false, signed: true, reason: "unknown key", signer: { name: "Mo", email: "mo@example.com" } },
		k: { unknown: true },
	};
	const b = openPage(html);
	b.send({ type: "rows", groups: drawn, width: 0, github: true, filter: {}, authors: [], more: false, base: "origin/main", statuses });
	const badgeOf = (sha) => {
		const row = b.doc.querySelector(`.commit[data-sha="${sha}"]`);
		const node = row && row.querySelector(".badge");
		return node ? [node.className, node.text, node.title] : null;
	};
	check(
		"a commit GitHub verified says Verified, one it didn't says Unverified with why, and one GitHub hasn't answered for shows no badge",
		["v", "u", "w", "k", "q"].map(badgeOf),
		[
			["badge verified", "Verified", "Signed by Ana. GitHub verified the signature"],
			["badge unverified", "Unverified", "This commit isn't signed"],
			["badge unverified", "Unverified", "Signed by Mo, but GitHub couldn't verify the signature: unknown key"],
			null,
			null,
		],
	);
	check(
		"a commit not pushed yet says so, naming who signed it when git here says",
		["n", "l"].map(badgeOf),
		[
			["badge unpushed", "Not pushed", "Not pushed yet"],
			["badge unpushed", "Not pushed", "Not pushed yet. Signed by Ana"],
		],
	);
	check(
		"a commit of a merged pull request whose branch was deleted says Merged, not Not pushed",
		badgeOf("g"),
		["badge merged", "Merged", "Pushed to a pull request that merged, whose branch was deleted since"],
	);
	const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
	check("Unverified takes a theme colour", /\.badge\.unverified \{\s*color: var\(--vscode-/.test(css), true);
	check(
		"Verified and Unverified take the colours VS Code keeps readable on dark and light, and a focused selected row's own text colour",
		[
			/\.badge\.verified \{\s*color: var\(--vscode-gitDecoration-addedResourceForeground/.test(css),
			/\.badge\.unverified \{\s*color: var\(--vscode-gitDecoration-modifiedResourceForeground/.test(css),
			/body:focus-within \.commit\.selected \.badge \{\s*color: inherit;/.test(css),
		],
		[true, true, true],
	);
}

{
	// A filtered list: each commit joined to its nearest shown ancestor, with
	// the commits left out between them as a row that shows them
	const walk = (lines) => ({ parents: new Map(lines.map(([sha, ...up]) => [sha, up])), order: new Map(lines.map(([sha], i) => [sha, i])) });
	const history = walk([["f", "e"], ["e", "d"], ["d", "c", "x"], ["x", "b"], ["c", "b"], ["b", "a"], ["a"]]);
	const kept = [commit("f", 7 * day, ["e"]), commit("c", 4 * day, ["b"]), commit("a", 2 * day, [])];
	const joined = page.joinHidden(kept, history);
	check(
		"a commit joins its nearest shown ancestor down first parents, dotted, the commits it passes a gap above the next shown one",
		[joined.commits.map((c) => [c.sha, c.parents, c.dotted]), joined.gaps.map((g) => [g.key, g.child, g.target, g.hidden, g.more, g.before])],
		[
			[
				["f", ["c"], ["c"]],
				["c", ["a"], ["a"]],
				["a", [], undefined],
			],
			[
				["e", "f", "c", ["e", "d"], false, "c"],
				["b", "c", "a", ["b"], false, "a"],
			],
		],
	);
	const merged = page.joinHidden([commit("d", 5 * day, ["c", "x"]), commit("c", 4 * day, ["b"]), commit("b", 3 * day, ["a"])], history);
	check(
		"a merge's other parent walks to its own nearest shown ancestor, and a direct parent stays solid",
		merged.commits.map((c) => [c.sha, c.parents, c.dotted]),
		[
			["d", ["c", "b"], ["b"]],
			["c", ["b"], undefined],
			["b", ["a"], ["a"]],
		],
	);
	const short = page.joinHidden([commit("f", 7 * day, ["e"])], walk([["f", "e"], ["e", "d"], ["d", "c"]]), 1);
	check(
		"a walk that runs out of history, or past its cap, runs off the bottom with the commits it passed so far",
		[short.commits[0].parents, short.commits[0].dotted, short.gaps.map((g) => [g.hidden, g.more, g.before])],
		[["d"], ["d"], [[["e"], true, undefined]]],
	);
	check("commits are put in the walk's order, the ones it doesn't list after", page.byWalk([commit("z", 9 * day, []), commit("a", 2 * day, []), commit("f", 7 * day, [])], history.order).map((c) => c.sha), ["f", "a", "z"]);

	const rows = page.lanes(joined.commits).rows;
	check("a join over left-out commits is drawn dotted all the way down", rows.map((r) => [...r.top, ...r.bottom].map((l) => !!l[4])), [[true], [true, true], [true]]);
	const drawn = page.groups(joined.commits, undefined, 8 * day, undefined, { gaps: joined.gaps.map((g) => ({ key: g.key, count: g.hidden.length, more: g.more, before: g.before })) });
	const hidden = drawn.flatMap((g) => g.hidden || []);
	check(
		"each gap is a row above the commit it ends at, or below its day's last when that commit starts the next day, carrying the dotted lane",
		hidden.map((h) => [h.key, h.count, h.before, h.through]),
		[
			["e", 2, undefined, [[0, 0, false, true]]],
			["b", 1, undefined, [[0, 0, false, true]]],
		],
	);

	const f = openPage(html);
	f.send({ type: "rows", groups: drawn, width: 1, github: false, filter: { query: "change" }, authors: [], more: false, statuses: {} });
	const shown = f.doc.querySelectorAll(".hidden-commits");
	check("the page draws a row for each gap, saying how many commits it holds", shown.map((n) => n.querySelector("button").text), ["2 commits hidden", "1 commit hidden"]);
	check("its lane is dotted, as is the line from the commit above", [shown[0].querySelectorAll("line.dotted").length > 0, f.doc.querySelector('.commit[data-sha="f"]').querySelectorAll("line.dotted").length > 0], [true, true]);
	fire(shown[0].querySelector("button"), "click", {});
	check("clicking it asks for those commits in its place", f.posted.filter((m) => m.type === "reveal"), [{ type: "reveal", key: "e" }]);
	f.send({ type: "rows", groups: page.groups(kept, undefined, 8 * day, undefined, { gaps: [{ key: "e", count: 2, revealed: true, before: "c" }] }), width: 1, github: false, filter: { query: "change" }, authors: [], more: false, statuses: {} });
	const again = f.doc.querySelector(".hidden-commits").querySelector("button");
	fire(again, "click", {});
	check("once shown, the row says it hides them, and asks for that", [again.text, f.posted.filter((m) => m.type === "conceal")], ["Hide 2 commits", [{ type: "conceal", key: "e" }]]);
	// Two gaps on different lines: each row names its line, by branch when the
	// lane leads to one, else as below the commit the line comes down from
	const twoLines = walk([["t", "h1"], ["h1", "a"], ["s", "h2", "h3"], ["h2", "a"], ["h3", "a"], ["a"]]);
	const tips = [commit("t", 7 * day, ["h1"], [{ name: "main", kind: "local" }]), { ...commit("s", 6 * day, ["h2", "h3"]), short: "s1234" }, commit("a", 5 * day, [])];
	const both = page.joinHidden(tips, twoLines);
	const named = page.groups(both.commits, undefined, 8 * day, undefined, { gaps: both.gaps.map((g) => ({ key: g.key, count: g.hidden.length, more: g.more, before: g.before, child: g.child, target: g.target })) });
	const n = openPage(html);
	n.send({ type: "rows", groups: named, width: 3, github: false, filter: { query: "change" }, authors: [], more: false, statuses: {} });
	check(
		"each row of left-out commits names the line it sits on",
		n.doc.querySelectorAll(".hidden-commits").map((r) => r.querySelector("button").text),
		["1 commit hidden on main", "1 commit hidden below s1234", "1 commit hidden below s1234"],
	);
	const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
	check("a dotted line is drawn as dots",/\.graph line\.dotted \{\s*stroke-dasharray: 0 5;/.test(css), true);
}

{
	// A long list draws at most 300 commits: Load older takes the oldest
	// loaded ones off the top, and Load newer brings them back
	const many = (count) => Array.from({ length: count }, (_, i) => commit(`s${i}`, 400 * day - i * 3600, i + 1 < count ? [`s${i + 1}`] : []));
	const send = (w, count, more) => w.send({ type: "rows", groups: page.groups(many(count), undefined, 401 * day), width: 1, github: false, filter: {}, authors: [], more, base: "origin/main", statuses: {} });
	const w = openPage(html);
	const drawn = () => w.doc.querySelectorAll(".commit").map((n) => n.dataset.sha);
	const button = (id) => w.doc.getElementById(id);
	const posts = () => w.posted.filter((m) => m.type === "more").length;
	send(w, 250, true);
	check("the bottom button reads Load older commits, and a list of 250 draws them all", [/<button id="more"[^>]*>Load older commits</.test(html), drawn().length, button("newer").hidden], [true, 250, true]);
	fire(button("more"), "click");
	send(w, 350, true);
	check(
		"Load older commits past 300 drops the oldest loaded off the top and offers Load newer commits",
		[posts(), drawn().length, drawn()[0], drawn().at(-1), button("newer").hidden, /<button id="newer"[^>]*>Load newer commits</.test(html)],
		[1, 300, "s50", "s349", false, true],
	);
	const firstHeading = w.doc.querySelector(".heading");
	check("the day cut at the top still draws the lane running into its first commit", firstHeading.querySelectorAll("line").length > 0, true);
	fire(button("newer"), "click");
	check("Load newer commits brings back the dropped ones and takes the bottom off", [drawn()[0], drawn().at(-1), button("newer").hidden, button("more").hidden], ["s0", "s299", true, false]);
	fire(button("more"), "click");
	check("Load older commits then shows the loaded ones again without asking for more", [posts(), drawn()[0], drawn().at(-1)], [1, "s50", "s349"]);
	fire(button("newer"), "click");
	fire(w.doc.querySelector('.commit[data-sha="s299"]').querySelector(".card"), "click", { shiftKey: false, metaKey: false, ctrlKey: false });
	fire(w.doc.getElementById("list"), "keydown", { key: "ArrowDown", preventDefault() {} });
	check("Down from the last drawn commit moves the list on to the next one", [drawn().at(-1), w.doc.activeElement && w.doc.activeElement.dataset.sha], ["s349", "s300"]);

	const v = openPage(html);
	const shown = () => v.doc.querySelectorAll(".commit").map((n) => n.dataset.sha);
	const rowsOf = (count, loading) => v.send({ type: "rows", groups: page.groups(many(count), undefined, 401 * day), width: 1, github: true, filter: { signature: "verified" }, authors: [], more: true, loading, base: "origin/main", statuses: {} });
	rowsOf(300, false);
	fire(v.doc.getElementById("more"), "click");
	rowsOf(350, true);
	rowsOf(350, true);
	check("while GitHub hasn't answered for the older commits, the list stays where it is", [shown()[0], shown().at(-1), v.doc.getElementById("more").textContent], ["s0", "s299", "Loading commits…"]);
	rowsOf(350, false);
	check("and once it has, the new commits come in below", [shown()[0], shown().at(-1), v.doc.getElementById("more").textContent], ["s50", "s349", "Load 100 older commits"]);
}

{
	// The load buttons say how many a click loads and how many are left
	const few = Array.from({ length: 3 }, (_, i) => commit(`n${i}`, 400 * day - i * 3600, i + 1 < 3 ? [`n${i + 1}`] : []));
	const w = openPage(html);
	const send = (extra) => w.send({ type: "rows", groups: page.groups(few, undefined, 401 * day), width: 1, github: false, filter: {}, authors: [], more: true, base: "origin/main", statuses: {}, ...extra });
	const button = (id) => w.doc.getElementById(id);
	send({ newer: 340, older: 2150 });
	check(
		"with commits left above and below, each button says how many it loads and how many are left",
		[button("newer").hidden, button("newer").textContent, button("more").textContent],
		[false, "Load 100 newer commits (340 more)", "Load 100 older commits (2,150 more)"],
	);
	send({ newer: 1, older: 30 });
	check("with fewer than a page left, they load what's left", [button("newer").textContent, button("more").textContent], ["Load 1 newer commit (1 more)", "Load 30 older commits (30 more)"]);
	send({ newer: 0 });
	check("with nothing above, Load newer commits is hidden, and until git has counted, Load older commits says no count", [button("newer").hidden, button("more").textContent], [true, "Load 100 older commits"]);
	send({ newer: 120 });
	fire(button("newer"), "click");
	check(
		"clicked, Load newer commits asks the extension for the ones above and says it's loading",
		[w.posted.filter((m) => m.type === "newer").length, button("newer").textContent, button("newer").disabled],
		[1, "Loading commits…", true],
	);
}

{
	// Go to main and Go to HEAD ask the extension to focus that branch and go to it
	const one = [commit("g0", 400 * day, [])];
	const w = openPage(html);
	const button = (id) => w.doc.getElementById(id);
	w.send({ type: "rows", groups: page.groups(one, undefined, 401 * day), width: 1, github: false, filter: {}, authors: [], more: false, base: "origin/trunk", statuses: {} });
	check("the toolbar offers Go to the default branch, by its name, and Go to HEAD", [button("goMain").hidden, button("goMain").textContent, button("goHead").hidden], [false, "Go to trunk", false]);
	fire(button("goMain"), "click");
	fire(button("goHead"), "click");
	check("each asks the extension to go there", w.posted.filter((m) => m.type === "goTo").map((m) => m.to), ["main", "head"]);
	w.send({ type: "rows", groups: page.groups(one, undefined, 401 * day), width: 1, github: false, filter: {}, authors: [], more: false, statuses: {} });
	check("with no default branch, Go to main is hidden", button("goMain").hidden, true);
}

{
	// Load older commits says it's loading until rows the filters have placed come
	const m = openPage(html);
	m.send({ type: "rows", groups: [], width: 0, github: true, filter: { signature: "verified" }, authors: [], more: true, base: "origin/main", statuses: {} });
	const button = m.doc.getElementById("more");
	const state = () => [button.hidden, button.disabled, button.textContent, button.classList.contains("loading")];
	check("with more to load, Load older commits is offered", state(), [false, false, "Load 100 older commits", false]);
	fire(button, "click");
	check("clicked, it asks for more and says it's loading", [m.posted.filter((x) => x.type === "more").length, ...state()], [1, false, true, "Loading commits…", true]);
	m.send({ type: "rows", groups: [], width: 0, github: true, filter: { signature: "verified" }, authors: [], more: true, loading: true, base: "origin/main", statuses: {} });
	check("and keeps saying so while the extension waits on GitHub", state(), [false, true, "Loading commits…", true]);
	m.send({ type: "rows", groups: [], width: 0, github: true, filter: { signature: "verified" }, authors: [], more: true, base: "origin/main", statuses: {} });
	check("until the answer comes", state(), [false, false, "Load 100 older commits", false]);
	const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
	check("the loading button spins in a theme colour", /#more\.loading::before \{[^}]*var\(--vscode-progressBar-background/.test(css), true);
}

{
	// Left-out commits' rows across the 300-commit window: only the ones among
	// the commits drawn, and a day cut at the top keeps its dotted lane
	const count = 320;
	const kept = Array.from({ length: count }, (_, i) => commit(`k${i}`, 400 * day - i * 3 * 3600, i + 1 < count ? [`h${i}`] : []));
	const lines = kept.flatMap((c, i) => (i + 1 < count ? [[c.sha, `h${i}`], [`h${i}`, `k${i + 1}`]] : [[c.sha]]));
	const history = { parents: new Map(lines.map(([sha, ...up]) => [sha, up])), order: new Map(lines.map(([sha], i) => [sha, i])) };
	const joined = page.joinHidden(kept, history);
	const gaps = joined.gaps.map((g) => ({ key: g.key, count: g.hidden.length, more: g.more, before: g.before }));
	const w = openPage(html);
	w.send({ type: "rows", groups: page.groups(joined.commits, undefined, 401 * day, undefined, { gaps }), width: 1, github: false, filter: { query: "change" }, authors: [], more: false, base: "origin/main", statuses: {} });
	const hiddenKeys = () => w.doc.querySelectorAll(".hidden-commits").map((n) => n.querySelector("button") && n.querySelector("button").text);
	const drawn = () => w.doc.querySelectorAll(".commit").map((n) => n.dataset.sha);
	check("the window draws 300 commits and the 299 rows of left-out commits between them, none past its last", [drawn().length, hiddenKeys().length], [300, 299]);
	fire(w.doc.getElementById("more"), "click", {});
	const firstHeading = w.doc.querySelector(".heading");
	check(
		"moved down, it draws the rows among its commits, the one just above its first too, and the day cut at its top keeps the dotted lane",
		[drawn()[0], drawn().length, hiddenKeys().length, firstHeading.querySelectorAll("line.dotted").length > 0],
		["k20", 300, 300, true],
	);
}

{
	// The overlay puts the keys on its selected row once; Load older commits,
	// which drops the focus to the page while it loads, doesn't send the list
	// back to the top
	const many = (count) => Array.from({ length: count }, (_, i) => commit(`s${i}`, 400 * day - i * 3600, i + 1 < count ? [`s${i + 1}`] : []));
	const overlayHtml = page.pageHtml({ cspSource: "x", nonce: "n", script: "s", style: "c", overlay: true });
	const o = openPage(overlayHtml);
	const send = (count) => o.send({ type: "rows", groups: page.groups(many(count), undefined, 401 * day), width: 1, github: false, filter: {}, authors: [], more: true, base: "origin/main", statuses: {} });
	send(300);
	check("the overlay starts with the keys on its first row", o.doc.activeElement && o.doc.activeElement.dataset.sha, "s0");
	const more = o.doc.getElementById("more");
	more.focus();
	fire(more, "click");
	// The button is disabled while it loads, and the browser drops its focus to the page
	o.doc.activeElement = o.doc.body;
	send(350);
	check("after Load older commits the keys aren't put back on a row, which would scroll the list to the top", o.doc.activeElement === o.doc.body, true);
}

{
	// Up, Down and Enter act from the row the keys are on, not the one picked
	// last, so a window moved down stays where it is
	const many = (count) => Array.from({ length: count }, (_, i) => commit(`s${i}`, 400 * day - i * 3600, i + 1 < count ? [`s${i + 1}`] : []));
	const k = openPage(html);
	const send = (count) => k.send({ type: "rows", groups: page.groups(many(count), undefined, 401 * day), width: 1, github: false, filter: {}, authors: [], more: true, base: "origin/main", statuses: {} });
	const drawn = () => k.doc.querySelectorAll(".commit").map((n) => n.dataset.sha);
	const rowOf = (sha) => k.doc.querySelector(`.commit[data-sha="${sha}"]`);
	send(300);
	fire(rowOf("s0").querySelector(".card"), "click", { shiftKey: false, metaKey: false, ctrlKey: false });
	fire(k.doc.getElementById("more"), "click");
	send(350);
	rowOf("s50").focus();
	fire(rowOf("s50"), "keydown", { key: "ArrowDown", shiftKey: false, preventDefault() {} });
	const picked = () => k.posted.filter((m) => m.type === "select").at(-1).shas;
	check("Down on the first drawn row picks the one below it and leaves the window where it is", [picked(), drawn()[0], k.doc.activeElement && k.doc.activeElement.dataset.sha], [["s51"], "s50", "s51"]);
	rowOf("s60").focus();
	fire(rowOf("s60"), "keydown", { key: "Enter", preventDefault() {} });
	check("Enter opens the row the keys are on", k.posted.filter((m) => m.type === "open").at(-1).sha, "s60");
}

{
	// A commit written before the ones around it, as a cherry-pick or rebase
	// leaves it, stays under their day and says the day it was written
	const noon = (d) => d * day + 12 * 3600;
	const list = [commit("w", noon(9), ["x"]), commit("x", noon(4), ["y"]), commit("y", noon(9) - 60, ["z"]), commit("z", noon(4) - 60, [])];
	const drawn = page.groups(list, undefined, noon(10));
	check(
		"the headings run newest first without repeating a day, and only the out-of-order commit names its own day",
		[drawn.map((g) => [g.heading, g.commits.map((c) => c.sha)]), drawn.flatMap((g) => g.commits).map((c) => c.written)],
		[
			[
				[page.dayHeading(noon(9)), ["w", "x", "y"]],
				[page.dayHeading(noon(4)), ["z"]],
			],
			[undefined, new Date(noon(4) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" }), undefined, undefined],
		],
	);
	const d = openPage(html);
	d.send({ type: "rows", groups: drawn, width: 1, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
	const note = d.doc.querySelector('.commit[data-sha="x"]').querySelector(".written");
	check("its row says when it was written", note && note.text, ` · written ${drawn[0].commits[1].written}`);
}

{
	// The branch docs/one checked out, with pull request #5, and side, with
	// pull request #7, beside it off main; main's own m came in by #3
	const list = [
		commit("c", 5 * day, ["b"], [{ name: "HEAD", kind: "head" }, { name: "docs/one", kind: "local" }]),
		commit("b", 5 * day - 60, ["a"]),
		commit("a", 5 * day - 120, ["m"]),
		commit("s", 5 * day - 180, ["m"], [{ name: "side", kind: "local" }]),
		{ ...commit("m", 2 * day, [], [{ name: "origin/main", kind: "remote" }]), subject: "landed (#3)" },
	];
	const pulls = new Map([
		["docs/one", 5],
		["side", 7],
	]);
	const drawn = page.groups(list, undefined, 6 * day, new Set(["c", "b", "a"]), { trunk: { sha: "m", name: "main" }, solid: (sha) => sha !== "s", pulls, pullStates: new Map([[5, "OPEN"], [7, "OPEN"], [3, "MERGED"]]) });
	const flat = drawn.flatMap((g) => g.commits);
	const of = (sha) => flat.find((c) => c.sha === sha);
	check("a commit whose pull request is still open says so, and one whose pull request merged doesn't", ["c", "s", "m"].map((sha) => !!of(sha).pullOpen), [true, true, false]);
	check(
		"a branch other than the focused one is faint, its line too, and main and the focused branch aren't",
		[["c", "b", "a", "s", "m"].map((sha) => !!of(sha).dim), of("s").graph.bottom.map((l) => !!l[5]), of("a").graph.bottom.map((l) => !!l[5]), of("m").graph.colour],
		[[false, false, false, true, false], [false, true], [false], "main"],
	);
	check(
		"each commit carries its pull request: the one its subject names, else its branch's, which shows as a label once, on the branch's newest commit, when the subject doesn't name it",
		["c", "b", "a", "s", "m"].map((sha) => [of(sha).pull, of(sha).branchPull]),
		[[5, 5], [5, undefined], [5, undefined], [7, 7], [3, undefined]],
	);

	const f = openPage(page.pageHtml({ cspSource: "x", nonce: "n", script: "s", style: "c", overlay: true }));
	f.send({ type: "rows", groups: drawn, width: 2, github: true, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
	const rowOf = (sha) => f.doc.querySelector(`.commit[data-sha="${sha}"]`);
	check(
		"the faint branch's row, dot and line draw faint; the others don't",
		[rowOf("s").classList.contains("dim"), rowOf("s").querySelectorAll("circle.dim").length, rowOf("s").querySelectorAll("line.dim").length > 0, rowOf("c").classList.contains("dim"), rowOf("c").querySelectorAll("line.dim, circle.dim").length],
		[true, 1, true, false, 0],
	);
	{
		const faint = () => f.doc.querySelectorAll("line.dim, circle.dim").filter((n) => n.getAttribute("data-branch") === "side");
		const litIn = (sha) => rowOf(sha).querySelectorAll("line.lit, circle.lit").length;
		const before = faint().filter((n) => n.classList.contains("lit")).length;
		fire(rowOf("s"), "mouseenter");
		const hovered = [faint().length > 1, faint().every((n) => n.classList.contains("lit")), litIn("s") > 0, litIn("m") > 0];
		fire(rowOf("s"), "mouseleave");
		const left = faint().filter((n) => n.classList.contains("lit")).length;
		fire(rowOf("s"), "focus");
		const focused = faint().every((n) => n.classList.contains("lit"));
		fire(rowOf("s"), "blur");
		check(
			"hovering a faint branch's row, or the arrow keys being on it, draws that branch's lines and dot at full strength in every row, and leaving it fades them again",
			[before, hovered, left, focused, faint().filter((n) => n.classList.contains("lit")).length],
			[0, [true, true, true, true], 0, true, 0],
		);
		fire(rowOf("s"), "mouseenter");
		f.send({ type: "statuses", statuses: { c: { state: "SUCCESS" } } });
		const redrawn = faint().length > 1 && faint().every((n) => n.classList.contains("lit"));
		fire(rowOf("s"), "mouseleave");
		check("a redraw while the pointer is on a faint branch's row, as checks coming in make, keeps that branch lit", [redrawn, faint().filter((n) => n.classList.contains("lit")).length], [true, 0]);
		fire(rowOf("s"), "focus");
		fire(rowOf("s"), "mouseenter");
		fire(rowOf("s"), "mouseleave");
		const stillFocused = faint().every((n) => n.classList.contains("lit"));
		fire(rowOf("s"), "blur");
		check("the pointer leaving a faint branch's row leaves it lit while the keys are still on that branch", [stillFocused, faint().filter((n) => n.classList.contains("lit")).length], [true, 0]);
		const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
		check("a lit faint line or dot takes its lane's full colour", /\.graph line\.dim\.lit,\s*\.graph circle\.dim\.lit \{\s*stroke: var\(--lane\);\s*\}/.test(css), true);
	}
	check("the page opens scrolled so HEAD's row is in the middle", [f.doc.scrolledTo && f.doc.scrolledTo.node.dataset.sha, f.doc.scrolledTo && f.doc.scrolledTo.options], ["c", { block: "center" }]);
	{
		const g = openPage(page.pageHtml({ cspSource: "x", nonce: "n", script: "s", style: "c", overlay: true }));
		const rows = (centre) => g.send({ type: "rows", groups: drawn, width: 2, github: true, filter: {}, authors: [], more: false, base: "origin/main", statuses: {}, centre });
		rows(1);
		g.doc.scrolledTo = undefined;
		rows(1);
		const again = g.doc.scrolledTo;
		rows(2);
		check("the page scrolls to HEAD once per checkout: not on a redraw, again after a new one", [again, g.doc.scrolledTo && g.doc.scrolledTo.node.dataset.sha], [undefined, "c"]);
	}
	const posted = (type) => f.posted.filter((m) => m.type === type);
	check(
		"the overlay opens with the keys on HEAD's row, picking no commit",
		[f.doc.activeElement && f.doc.activeElement.dataset.sha, posted("select").length, f.doc.querySelectorAll(".commit.selected").length],
		["c", 0, 0],
	);
	{
		const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
		const bright = (css.match(/([^{}]*)\{\s*opacity: 1;\s*\}/g) || []).join(" ");
		check(
			"a picked row of a faint branch stays faint; hovering it or the arrow keys being on it brings it up",
			[/\.commit\.dim:hover \.card/.test(bright), /\.commit\.dim:focus \.card/.test(bright), /\.dim\.selected/.test(bright)],
			[true, true, false],
		);
	}
	const sideChip = rowOf("s").querySelectorAll(".ref").find((r) => r.text === "side");
	fire(sideChip, "click", { shiftKey: false, metaKey: false, ctrlKey: false });
	check("clicking a branch's label focuses it, and doesn't open the commit", [posted("focus").at(-1), posted("open").length], [{ type: "focus", branch: "side" }, 0]);
	{
		const opensBefore = posted("open").length;
		check("a branch's label is reached with Tab, as a button", [sideChip.tabIndex, sideChip.getAttribute("role")], [0, "button"]);
		sideChip.focus();
		const enter = fire(sideChip, "keydown", { key: "Enter" });
		check("Enter on it focuses that branch and opens no commit", [posted("focus").at(-1), posted("open").length - opensBefore, enter.defaultPrevented], [{ type: "focus", branch: "side" }, 0, true]);
		fire(sideChip, "keydown", { key: " ", preventDefault() {} });
		check("so does Space", [posted("focus").at(-1), posted("open").length - opensBefore], [{ type: "focus", branch: "side" }, 0]);
		const copy = rowOf("c").querySelector(".copy");
		copy.focus();
		fire(copy, "keydown", { key: "Enter" });
		check("Enter on a button inside a row works that button alone, opening no commit", posted("open").length - opensBefore, 0);
		const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
		check("a label reached with Tab shows a focus ring", /\.ref\.focusable:focus-visible[^{]*\{[^}]*outline: 1px solid var\(--vscode-focusBorder\)/.test(css), true);
	}
	const hit = rowOf("a").querySelectorAll("line.hit")[0];
	fire(hit, "click", {});
	check("clicking a branch's line focuses it", posted("focus").at(-1), { type: "focus", branch: hit.dataset.tip.split(".")[0] });
	const pullChip = rowOf("c").querySelector(".pull");
	const focusesBefore = posted("focus").length;
	fire(pullChip, "click", { preventDefault() {} });
	check(
		"a commit on a pull request's branch shows its number, which focuses that branch rather than opening anything",
		[pullChip.text, posted("focus").slice(focusesBefore), posted("pullRequest").length, posted("open").length],
		["#5", [{ type: "focus", branch: of("c").graph.branch }], 0, 0],
	);
	const sidePull = rowOf("s").querySelector(".pull");
	fire(sidePull, "click", { preventDefault() {} });
	check("the faint branch's number focuses that branch", posted("focus").at(-1), { type: "focus", branch: of("s").graph.branch });
	check("a subject naming its pull request shows no label beside it", rowOf("m").querySelectorAll(".pull").length, 0);
	check(
		"the right-click menu knows each commit's pull request",
		["s", "m", "b"].map((sha) => JSON.parse(rowOf(sha).querySelector(".card").dataset.vscodeContext).betterGitPull),
		[7, 3, 5],
	);
	check(
		"and whether it's still open, or merged or closed",
		["s", "m", "b"].map((sha) => {
			const context = JSON.parse(rowOf(sha).querySelector(".card").dataset.vscodeContext);
			return [context.betterGitPullOpen, context.betterGitPullEnded];
		}),
		[
			[true, false],
			[false, true],
			[true, false],
		],
	);
	{
		// A pull request GitHub hasn't said the state of is neither
		const unknown = page.groups(list, undefined, 6 * day, new Set(["c", "b", "a"]), { trunk: { sha: "m", name: "main" }, pulls, pullStates: new Map([[5, "OPEN"]]) });
		const s = unknown.flatMap((g) => g.commits).find((c) => c.sha === "s");
		check("a commit whose pull request's state isn't known is taken for neither open nor ended", [s.pull, s.pullOpen, s.pullEnded], [7, undefined, undefined]);
	}
	f.send({ type: "rows", groups: drawn, width: 2, github: true, filter: {}, authors: [], more: false, base: "origin/main", statuses: {}, focus: "side" });
	check("the page doesn't scroll back to HEAD once it has", f.doc.scrolledTo.node === rowOf("c") || f.doc.scrolledTo.node.dataset.sha === "c", true);
	const before = posted("focus").length;
	const back = fire(f.doc, "keydown", { key: "Escape", preventDefault() {} });
	check("with another branch focused, Escape gives the focus back to the one checked out and keeps the overlay open, going no further", [posted("focus").slice(before), posted("close").length, back.stopped], [[{ type: "focus" }], 0, true]);
	fire(f.doc, "keydown", { key: "Escape", preventDefault() {} });
	check("then Escape closes the overlay", posted("close").length, 1);
}

{
	// HEAD further down than the 300 commits the page draws at once
	const many = Array.from({ length: 400 }, (_, i) => commit(`h${i}`, 500 * day - i * 3600, i + 1 < 400 ? [`h${i + 1}`] : [], i === 350 ? [{ name: "HEAD", kind: "head" }] : []));
	const h = openPage(html);
	h.send({ type: "rows", groups: page.groups(many, undefined, 501 * day), width: 1, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
	const drawn = h.doc.querySelectorAll(".commit").map((n) => n.dataset.sha);
	check("with HEAD past the commits drawn at first, the page draws the ones around it and scrolls to it", [drawn.includes("h350"), h.doc.scrolledTo && h.doc.scrolledTo.node.dataset.sha], [true, "h350"]);
	// A focused branch's newest commit, loaded for it, far from HEAD
	h.send({ type: "rows", groups: page.groups(many, undefined, 501 * day), width: 1, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {}, focus: "topic", reveal: "h20" });
	const after = h.doc.querySelectorAll(".commit").map((n) => n.dataset.sha);
	check("the commit the extension says to show is drawn and scrolled to, after HEAD was", [after.includes("h20"), h.doc.scrolledTo && h.doc.scrolledTo.node.dataset.sha], [true, "h20"]);
}

{
	const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
	check(
		"a faint branch's lines and dots take a colour mixed into the page's, and only a lane's own line takes a click",
		[
			/\.graph line\.dim,\s*\.graph circle\.dim \{\s*stroke: color-mix\(in srgb, var\(--lane\) 35%, var\(--graph-background\)\);\s*\}/.test(css),
			/\.graph line\.hit \{[^}]*pointer-events: stroke;[^}]*cursor: pointer;/.test(css),
		],
		[true, true],
	);
	// A see-through faint line is drawn darker where two rows' pieces of it
	// meet, as a dot along it, and shows through a faint commit's dot
	const faintRules = [...css.matchAll(/([^{}]*\.dim[^{}]*)\{([^}]*)\}/g)].filter(([, selector]) => /\.graph/.test(selector)).map(([, , body]) => body);
	check("no faint part of the graph is see-through", faintRules.some((body) => /opacity/.test(body)), false);
	check(
		"the page sets the colour faint lines mix into, the side bar's or, in the overlay, the editor's, and dots are filled with it",
		[
			/body \{[^}]*--graph-background: var\(--vscode-sideBar-background, var\(--vscode-editor-background\)\);/.test(css),
			/body\.overlay \{[^}]*--graph-background: var\(--vscode-editor-background\);/.test(css),
			/\.graph circle \{[^}]*fill: var\(--graph-background\);/.test(css),
		],
		[true, true, true],
	);
	// A merged or closed branch's grey is a solid colour too: the theme's
	// disabled colour is see-through in some themes, as Dark Modern's is
	const ended = (css.match(/\.lane-ended \{([^}]*)\}/) || [])[1] || "";
	check(
		"a merged or closed branch's grey is the text colour mixed into the page's, not a see-through one",
		[/--lane: color-mix\(in srgb, var\(--vscode-foreground\) \d+%, var\(--graph-background\)\);/.test(ended), /disabledForeground|rgba/.test(ended)],
		[true, false],
	);
}

{
	// The graph beside a commit is no part of it: only the card points, lights
	// up, opens the commit's menu and drags
	const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
	const rule = (selector) => (css.match(new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`)) || [])[2] || "";
	check(
		"the pointer cursor and the hover colour are on the card, not on the row the graph shares",
		[/cursor/.test(rule(".commit")), /cursor: pointer/.test(rule(".card")), /\.commit:hover/.test(css), /\.commit \.card:hover/.test(css)],
		[false, true, false, true],
	);
	const g = openPage(html);
	g.send({ type: "rows", groups, width: 2, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
	const row = g.doc.querySelector('.commit[data-sha="b"]');
	const card = row.querySelector(".card");
	check(
		"the commit's menu and its drag belong to the card, so a right-click or drag in the graph beside it finds no commit",
		[row.dataset.vscodeContext, card.dataset.vscodeContext && JSON.parse(card.dataset.vscodeContext).sha, row.draggable, card.draggable],
		[undefined, "b", undefined, true],
	);
	const selects = () => g.posted.filter((m) => m.type === "select");
	fire(row.querySelector(".graph"), "contextmenu", {});
	check("a right-click in the graph picks nothing", selects(), []);
	fire(card, "contextmenu", {});
	check("a right-click on the card picks its commit", selects().at(-1) && selects().at(-1).shas, ["b"]);
}
{
	// The All files popup near the right edge, wider once the files it
	// matches come back
	const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
	const rulesWith = (selector) => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].split(",").map((s) => s.trim()).includes(selector)).map((m) => m[2]);
	check(
		"a matching file's row keeps its height when more match than fit, so the list scrolls instead of drawing them on top of each other",
		rulesWith("#pathMatches > *").some((body) => /flex-shrink: 0/.test(body)),
		true,
	);
	check("the popup has its width from the start, so it's kept inside the view before any file matches", rulesWith("#paths").some((body) => /(^|\s)width:/.test(body)), true);
	const f = openPage(html);
	f.send({ type: "rows", groups, width: 2, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
	const paths = f.doc.getElementById("paths");
	const matches = f.doc.getElementById("pathMatches");
	const left = () => parseFloat(paths.style.left || "0");
	paths.getBoundingClientRect = () => ({ left: 500 + left(), right: (matches.children.length ? 1000 : 700) + left(), top: 0, bottom: 0 });
	fire(f.doc.getElementById("pathButton"), "click", {});
	const input = f.doc.getElementById("path");
	input.value = "mmi";
	f.send({ type: "files", files: ["docs/stories/commitment-one.md", "docs/stories/commitment-two.md"] });
	check("once the matching files widen it, the popup moves left to stay inside the view", [matches.children.length, 1000 + left() <= 800 - 8], [2, true]);
}
{
	// Escape typed in the File or folder box of the overlay, which reaches
	// VS Code unless the page keeps it, and VS Code closes the overlay on it
	const o = openPage(page.pageHtml({ cspSource: "x", nonce: "n", script: "s", style: "c", overlay: true }));
	o.send({ type: "rows", groups, width: 2, github: false, filter: {}, authors: [], more: false, base: "origin/main", statuses: {} });
	fire(o.doc.getElementById("pathButton"), "click", {});
	const input = o.doc.getElementById("path");
	const closes = () => o.posted.filter((m) => m.type === "close").length;
	const first = fire(input, "keydown", { key: "Escape" });
	check(
		"the first Escape in the file box closes only its popup, and goes no further, so VS Code doesn't close the overlay too",
		[o.doc.getElementById("paths").hidden, first.stopped, closes()],
		[true, true, 0],
	);
	fire(input, "keydown", { key: "Escape" });
	check("a second Escape closes the overlay", closes(), 1);
}

(async () => {
	// A commit's hover card, on docs/one's c, with pull request #5
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const list = [commit("c", 5 * day, ["m"], [{ name: "HEAD", kind: "head" }, { name: "docs/one", kind: "local" }]), commit("m", 2 * day, [], [{ name: "origin/main", kind: "remote" }])];
	const drawn = page.groups(list, undefined, 6 * day, new Set(["c"]), { trunk: { sha: "m", name: "main" }, pulls: new Map([["docs/one", 5]]) });
	const h = openPage(html);
	const statuses = { c: { state: "success", passed: 3, total: 3, verified: true, signed: true, signer: { name: "Sam Lee", email: "sam@example.com" } } };
	h.send({ type: "rows", groups: drawn, width: 2, github: true, filter: {}, authors: [], more: false, base: "origin/main", statuses });
	const card = () => h.doc.querySelector('.commit[data-sha="c"]').querySelector(".card");
	const hover = () => h.doc.getElementById("hovercard");
	const asked = () => h.posted.filter((m) => m.type === "details");
	const text = () => hover().querySelectorAll(".field").map((f) => `${f.querySelector(".label").text}: ${f.querySelector(".value").text}`);
	fire(card(), "mouseenter");
	await sleep(300);
	check("hovering a commit shows nothing before half a second", [hover().hidden, asked().length], [true, 0]);
	await sleep(300);
	check("then its card shows, asking the extension for the rest once", [hover().hidden, asked()], [false, [{ type: "details", sha: "c", pull: 5 }]]);
	check(
		"before the extension answers, the card says what the page knows: subject, full SHA, signature and pull request with its checks",
		[hover().querySelector(".subject").text, hover().querySelector(".full-sha").text, text()],
		["change c", "c", ["Signature: Verified · signed by Sam Lee", "Pull request: #5 · checks 3/3"]],
	);
	const message = ["change c", "", ...Array.from({ length: 9 }, (_, i) => `line ${i + 1}`)].join("\n");
	h.send({
		type: "details",
		sha: "c",
		message,
		author: { name: "Ana Diaz", email: "ana@example.com", time: 5 * day, when: "6 Jan 1970, 01:00" },
		committer: { name: "Sam Lee", email: "sam@example.com", time: 5 * day + 60, when: "6 Jan 1970, 01:01" },
		branches: ["main", "docs/one"],
		pull: { number: 5, title: "Add the docs", state: "OPEN" },
	});
	const shown = hover().querySelector(".message").querySelectorAll("div").map((d) => d.text);
	check("the extension's answer fills in the whole message, to 8 lines and then …", [shown.length, shown[0], shown[7], shown[8]], [9, "change c", "line 6", "…"]);
	check(
		"and who wrote it and committed it, with their emails and when, the drawn branches holding it, and the pull request's title and state",
		text(),
		[
			"Signature: Verified · signed by Sam Lee",
			"Authored: Ana Diaz <ana@example.com> · 6 Jan 1970, 01:00",
			"Committed: Sam Lee <sam@example.com> · 6 Jan 1970, 01:01",
			"On: main · docs/one",
			"Pull request: #5 Add the docs · open · checks 3/3",
		],
	);
	fire(card(), "mouseleave");
	check("leaving the commit hides its card", hover().hidden, true);
	fire(card(), "mouseenter");
	await sleep(600);
	check("hovering it again asks the extension nothing more", [hover().hidden, asked().length], [false, 1]);
	h.send({ type: "details", sha: "c", message: "change c", author: { name: "Sam Lee", email: "sam@example.com", time: 5 * day }, committer: { name: "Sam Lee", email: "sam@example.com", time: 5 * day }, branches: [], pull: { number: 5 } });
	check("a commit its author committed at once names no committer", text().some((t) => t.startsWith("Committed")), false);
	const before = h.posted.length;
	const escape = fire(h.doc, "keydown", { key: "Escape" });
	check("Escape hides the card and does nothing else, going no further so VS Code doesn't close the overlay", [hover().hidden, escape.defaultPrevented, escape.stopped, h.posted.length - before], [true, true, true, 0]);
	fire(card(), "mouseenter");
	await sleep(600);
	h.send({ type: "rows", groups: drawn, width: 2, github: true, filter: {}, authors: [], more: false, base: "origin/main", statuses });
	check("a redraw hides it", hover().hidden, true);
	fire(card(), "mouseenter");
	await sleep(600);
	fire(h.doc, "mouseleave");
	check("the pointer leaving the page hides it", hover().hidden, true);
	const css = require("fs").readFileSync(require("path").join(__dirname, "..", "media", "commits.css"), "utf8");
	check(
		"the card sits over the list, takes no clicks, and uses the theme's hover colours",
		[/\.hovercard \{[^}]*position: fixed;[^}]*pointer-events: none;/.test(css), /\.hovercard \{[^}]*var\(--vscode-editorHoverWidget-background/.test(css)],
		[true, true],
	);
	check.done();
})();
