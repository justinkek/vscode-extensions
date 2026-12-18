// The Commits page in the Electron that ships inside VS Code, laid out for
// real in a window nobody sees: the overlay's search box, filters and Go to
// buttons sit on one line, a filter that's on looks unlike one at its
// default, eight branches each get a column of their own, and a commit's
// files list under its row. SHOTS=<folder> saves a picture of each. Skipped
// when VS Code isn't installed. Run by test-better-git.sh.
const fs = require("fs");
const os = require("os");
const path = require("path");
const page = require("../commits-page");
const { checker } = require("../../test-support/fake-vscode");
const { APP, BINARY, launch } = require("../../markdown-diff/tests/page-window");

if (!fs.existsSync(BINARY)) {
	console.log("  SKIP  VS Code isn't installed at " + APP);
	process.exit(0);
}

const check = checker();
const shots = process.env.SHOTS;
const media = path.join(__dirname, "..", "media");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "better-git-layout-"));
const file = path.join(dir, "page.html");
// The colours VS Code's Dark Modern theme gives the variables the page reads
const theme = {
	"--vscode-font-family": "-apple-system, BlinkMacSystemFont, sans-serif",
	"--vscode-font-size": "13px",
	"--vscode-editor-font-family": "Menlo, monospace",
	"--vscode-foreground": "#cccccc",
	"--vscode-descriptionForeground": "#9d9d9d",
	"--vscode-editor-background": "#1f1f1f",
	"--vscode-sideBar-background": "#181818",
	"--vscode-panel-border": "#2b2b2b",
	"--vscode-focusBorder": "#0078d4",
	"--vscode-input-background": "#313131",
	"--vscode-input-foreground": "#cccccc",
	"--vscode-input-border": "#3c3c3c",
	"--vscode-inputOption-activeBorder": "#2488db",
	"--vscode-inputOption-activeBackground": "rgba(36, 137, 219, 0.51)",
	"--vscode-inputOption-activeForeground": "#ffffff",
	"--vscode-button-background": "#0078d4",
	"--vscode-button-foreground": "#ffffff",
	"--vscode-button-hoverBackground": "#026ec1",
	"--vscode-toolbar-hoverBackground": "rgba(90, 93, 94, 0.31)",
	"--vscode-list-hoverBackground": "#2a2d2e",
	"--vscode-list-activeSelectionBackground": "#04395e",
	"--vscode-list-inactiveSelectionBackground": "#37373d",
	"--vscode-textLink-foreground": "#4daafc",
	"--vscode-charts-blue": "#3794ff",
	"--vscode-charts-green": "#89d185",
	"--vscode-charts-orange": "#d18616",
	"--vscode-charts-purple": "#b180d7",
	"--vscode-charts-yellow": "#cca700",
	"--vscode-charts-red": "#f14c4c",
	"--vscode-gitDecoration-addedResourceForeground": "#81b88b",
	"--vscode-gitDecoration-modifiedResourceForeground": "#e2c08d",
	"--vscode-gitDecoration-deletedResourceForeground": "#c74e39",
	"--vscode-gitDecoration-renamedResourceForeground": "#73c991",
};
const themed = `<script>for (const [k, v] of Object.entries(${JSON.stringify(theme)})) document.documentElement.style.setProperty(k, v); document.documentElement.style.background = "#1f1f1f";</script>`;
const stub =
	"<script>window.posted = []; window.acquireVsCodeApi = () => ({ postMessage(m) { window.posted.push(m); }, getState: () => undefined, setState() {} });</script>";
fs.writeFileSync(
	file,
	page
		.pageHtml({
			cspSource: "x",
			nonce: "n",
			script: `file://${media}/commits.js`,
			style: `file://${media}/commits.css`,
			overlay: true,
		})
		.replace(/<meta http-equiv[^>]*>/, "")
		.replace("<script nonce", `${themed}${stub}<script nonce`),
);

// main, then eight branches off it each one commit ahead, HEAD on the sixth
const day = 86400;
const now = 500 * day;
const ref = (name, kind = "local") => ({ name, kind });
const tips = Array.from({ length: 8 }, (_, i) => ({
	sha: `t${i}`,
	short: `t${i}abcd`,
	subject: `topic ${i}: change the part ${i} needs`,
	author: "Sam",
	email: "sam@example.com",
	time: now - 600 - i * 600,
	parents: ["m1"],
	pushed: true,
	refs: i === 5 ? [ref("HEAD", "head"), ref(`topic-${i}`)] : [ref(`topic-${i}`)],
}));
const trunk = [
	{
		sha: "m1",
		short: "m1abcdef",
		subject: "main: the newest commit on main",
		author: "Mo",
		email: "mo@example.com",
		time: now - 7200,
		parents: ["m0"],
		pushed: true,
		refs: [ref("origin/main", "remote")],
	},
	{
		sha: "m0",
		short: "m0abcdef",
		subject: "main: the commit before",
		author: "Mo",
		email: "mo@example.com",
		time: now - day,
		parents: [],
		pushed: true,
		refs: [],
	},
];
const commits = [...tips, ...trunk];
const laid = page.lanes(commits, page.LANES, { trunk: { sha: "m1", name: "main" } });
const rows = (extra = {}) =>
	JSON.stringify({
		type: "rows",
		groups: page.groups(commits, undefined, now + 60, new Set(["t5"]), { trunk: { sha: "m1", name: "main" } }),
		width: laid.width,
		github: true,
		filter: {},
		authors: [],
		more: false,
		base: "origin/main",
		statuses: {},
		...extra,
	});
const frame = "await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 200))));";
const save = async (w, name) => {
	if (!shots) return;
	fs.mkdirSync(shots, { recursive: true });
	fs.writeFileSync(path.join(shots, name), await w.capture());
};

(async () => {
	const w = await launch(file);
	try {
		await w.open();
		await w.resize(1100, 760);
		await w.page(`window.postMessage(${rows()}, "*"); ${frame}`);
		const dots = await w.page(
			`return [...document.querySelectorAll(".commit")].slice(0, 8).map((n) => Math.round(n.querySelector(".graph circle").getBoundingClientRect().left));`,
		);
		check("eight branches side by side each draw their dot in a column of their own", new Set(dots).size, 8);
		await save(w, "graph-eight-branches.png");

		// "All branches" picked: the filters on one line, the one that's on
		// in VS Code's colours for a toggle that's on, and Clear a button to press
		await w.page(`window.postMessage(${rows({ filter: { branch: "all" } })}, "*"); ${frame}`);
		const bar = await w.page(`
			const shown = [...document.querySelectorAll("#filters > *")].filter((n) => n.offsetParent !== null);
			const tops = new Set(shown.map((n) => Math.round(n.getBoundingClientRect().top)));
			const look = (n) => { const s = getComputedStyle(n); return [s.backgroundColor, s.borderTopColor, s.color].join(" "); };
			return { lines: tops.size, on: look(document.getElementById("branch")), off: look(document.getElementById("author")), clear: !document.getElementById("clearFilters").hidden, clearLook: getComputedStyle(document.getElementById("clearFilters")).backgroundColor };`);
		check("the overlay's search box, filters, Clear and Go to buttons sit on one line", bar.lines, 1);
		check(
			"a filter that's on looks unlike one at its default",
			[bar.on !== bar.off, bar.on.startsWith("rgba(36, 137, 219, 0.51) rgb(36, 136, 219)")],
			[true, true],
		);
		check(
			"Clear shows while a filter is on, as a button to press",
			[bar.clear, bar.clearLook],
			[true, "rgb(0, 120, 212)"],
		);
		await save(w, "filter-applied.png");
		await w.page(`window.postMessage(${rows()}, "*"); ${frame}`);
		const clearOff = await w.page(`return document.getElementById("clearFilters").offsetParent === null;`);
		check("with every filter at its default, Clear is gone", clearOff, true);
		await save(w, "filter-default.png");

		// One click on a commit lists its files under its row
		await w.page(`document.querySelector('.commit[data-sha="t2"] .card').click(); ${frame}`);
		const asked = await w.page(`return window.posted.filter((m) => m.type === "changes").map((m) => m.sha);`);
		check("a click on a commit asks for its files", asked, ["t2"]);
		const files = [
			{ status: "M", path: "src/parts/part-2.js", added: 12, deleted: 3 },
			{ status: "A", path: "src/parts/part-2.test.js", added: 40, deleted: 0 },
			{ status: "R", path: "docs/part-2.md", from: "docs/old-part.md", added: 1, deleted: 1 },
			{ status: "D", path: "src/legacy.js", added: 0, deleted: 25 },
		];
		await w.page(`window.postMessage(${JSON.stringify({ type: "changes", sha: "t2", files })}, "*"); ${frame}`);
		const listed = await w.page(`
			const row = document.querySelector('.commit[data-sha="t2"]');
			const next = document.querySelector('.commit[data-sha="t3"]');
			const box = row.querySelector(".changes").getBoundingClientRect();
			const card = row.querySelector(".card").getBoundingClientRect();
			return { names: [...row.querySelectorAll(".change .name")].map((n) => n.textContent), inside: box.left >= card.left && box.right <= card.right && box.bottom <= card.bottom, below: next.getBoundingClientRect().top >= box.bottom };`);
		check("its files list across its row, under the commit and above the next one", listed, {
			names: ["part-2.js", "part-2.test.js", "part-2.md", "legacy.js"],
			inside: true,
			below: true,
		});
		await save(w, "commit-files.png");
	} finally {
		await w.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	check.done();
})();
