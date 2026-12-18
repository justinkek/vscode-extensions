// What every extension does the same way: how long ago a time was, and its
// hover
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const extensions = path.join(__dirname, "..", "..");
const sources = (function walk(dir) {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		if (e.name === "node_modules" || e.name === "tests" || e.name === "test-support") return [];
		const full = path.join(dir, e.name);
		return e.isDirectory() ? walk(full) : e.name.endsWith(".js") ? [full] : [];
	});
})(extensions);
const read = (file) => fs.readFileSync(file, "utf8");

let failed = 0;
function check(name, body) {
	try {
		body();
		console.log(`PASS ${name}`);
	} catch (err) {
		failed++;
		console.log(`FAIL ${name}\n${err.message}`);
	}
}

const { ago, at } = require("../ago");
const now = Date.parse("2026-11-11T12:00:00Z");
const before = (seconds) => new Date(now - seconds * 1000).toISOString();

check("how long ago reads as GitHub words it", () => {
	assert.deepStrictEqual(
		[10, 60, 5 * 60, 3600, 2.5 * 3600, 86400 + 60, 3 * 86400, 8 * 86400, 20 * 86400].map((s) => ago(before(s), now)),
		["just now", "1 minute ago", "5 minutes ago", "1 hour ago", "2 hours ago", "yesterday", "3 days ago", "last week", "2 weeks ago"],
	);
});
check("past 30 days it's the date, with the year when it isn't this one", () => {
	assert.deepStrictEqual([ago("2026-10-03T12:00:00Z", now), ago("2025-11-03T12:00:00Z", now)], ["on 3 Oct", "on 3 Nov 2025"]);
});
check("milliseconds read the same as an ISO time, and nothing reads as nothing", () => {
	assert.deepStrictEqual([ago(now - 3600 * 1000, now), ago(undefined, now), ago("", now), at(undefined)], ["1 hour ago", "", "", ""]);
});
check("the hover is the date and time", () => {
	const time = new Date(2026, 10, 3, 14, 6).getTime();
	assert.strictEqual(at(time), "3 Nov 2026, 14:06");
});
check("ago() carries no outside name, so a page's script can hold its source", () => {
	const copy = new Function(`return (${ago.toString()})`)();
	assert.strictEqual(copy(before(120), now), "2 minutes ago");
});
check("no extension words how long ago on its own", () => {
	const own = sources.filter((file) => !file.endsWith(path.join("shared", "ago.js")) && /RelativeTimeFormat|`\$\{[^}]+\}(m|h|d|mo| min| h| d) ago`/.test(read(file)));
	assert.deepStrictEqual(own.map((f) => path.relative(extensions, f)), []);
});

const manifests = fs
	.readdirSync(extensions)
	.filter((name) => fs.existsSync(path.join(extensions, name, "package.json")))
	.map((name) => ({ name, json: JSON.parse(read(path.join(extensions, name, "package.json"))) }))
	.filter(({ json }) => json.contributes);
const titleOf = (json, command) => ((json.contributes.commands || []).find((c) => c.command === command) || {}).title || "";
const order = (group) => Number((String(group).match(/@(-?\d+)$/) || [, 0])[1]);
const buttons = (menu) =>
	manifests.flatMap(({ name, json }) =>
		(((json.contributes || {}).menus || {})[menu] || [])
			.filter((e) => String(e.group || "").startsWith("navigation"))
			.map((e) => ({ name, json, ...e, title: titleOf(json, e.command), view: ((e.when || "").match(/view == ([\w.]+)/) || [])[1] })),
	);

check("Refresh is the last button in every view's title bar", () => {
	const late = [];
	for (const refresh of buttons("view/title").filter((b) => b.title === "Refresh" && b.view)) {
		const after = buttons("view/title").filter((b) => b.view === refresh.view && b.title !== "Refresh" && order(b.group) >= order(refresh.group));
		if (after.length) late.push(`${refresh.view}: ${after.map((b) => b.title).join(", ")}`);
	}
	assert.deepStrictEqual(late, []);
});

check("each view has one funnel and no button of its own to clear a filter", () => {
	const views = {};
	for (const b of buttons("view/title").filter((b) => b.view && /^(Filter|Clear|Search)/.test(b.title) && !/\(on\)$/.test(b.title)))
		(views[b.view] = views[b.view] || []).push(b.title);
	const extra = Object.entries(views).filter(([view, titles]) => titles.length > 1 || titles.some((t) => /^Clear/.test(t) || (/^Search/.test(t) && view !== "pullRequests.list")));
	assert.deepStrictEqual(extra, []);
});
check("a command that opens a menu or a box ends in one character of ellipsis, never three dots", () => {
	const dots = manifests.flatMap(({ name, json }) => (json.contributes.commands || []).filter((c) => /\.\.\./.test(c.title || "")).map((c) => `${name}: ${c.title}`));
	assert.deepStrictEqual(dots, []);
});
check("Sort has its own icon, not the funnel", () => {
	const sorts = manifests.flatMap(({ json }) => (json.contributes.commands || []).filter((c) => /^Sort/.test(c.title || "")).map((c) => c.icon));
	assert.deepStrictEqual([sorts.length > 0, sorts.filter((icon) => icon !== "$(sort-precedence)")], [true, []]);
});

check("the open-a-file icon means Open File in Editor only, every command titled so carries it, and Open Text Diff has the diff icon", () => {
	const commands = manifests.flatMap(({ json }) => json.contributes.commands || []);
	assert.deepStrictEqual(
		[commands.filter((c) => c.icon === "$(go-to-file)").map((c) => c.title).filter((t) => t !== "Open File in Editor"), commands.filter((c) => c.title === "Open File").map((c) => c.command), commands.filter((c) => c.title === "Open Text Diff").map((c) => c.icon)],
		[[], [], ["$(diff)"]],
	);
});

const filesMenu = (kind) => {
	const anyTitle = (command) => manifests.map(({ json }) => titleOf(json, command)).find(Boolean) || command;
	const rows = manifests.flatMap(({ json }) =>
		((json.contributes.menus || {})["view/item/context"] || [])
			.filter((m) => /view == pullRequests\.files/.test(m.when || "") && m.when.includes("pullRequestFolder") === (kind === "folder") && !/^(inline|7_export)/.test(String(m.group)))
			.map((m) => ({ group: String(m.group).split("@")[0], order: order(m.group), title: anyTitle(m.command) })),
	);
	const groups = [...new Set(rows.map((r) => r.group))].sort();
	return groups.map((g) => [g, rows.filter((r) => r.group === g).sort((a, b) => a.order - b.order).map((r) => r.title)]);
};
check("a Files row's right-click menu reads Open, Reveal, Copy, Compare, Comment, each its own group in that order", () => {
	assert.deepStrictEqual(filesMenu("file"), [
		["0_open", ["Open File in Editor", "Open File on GitHub", "Open Diff on GitHub", "Open Original File"]],
		["1_reveal", ["Reveal in Finder", "Reveal in Explorer View"]],
		["2_copy", ["Copy File", "Copy Path", "Copy Relative Path", "Copy File Name", "Copy Link", "Copy Link in Pull Request"]],
		["3_diff", ["Compare Pull Request Head with Local"]],
		["4_comment", ["Comment on File"]],
	]);
});
check("a Files folder's right-click menu keeps the same order", () => {
	assert.deepStrictEqual(filesMenu("folder"), [
		["0_open", ["Open Folder on GitHub"]],
		["1_reveal", ["Reveal in Finder", "Reveal in Explorer View"]],
		["2_copy", ["Copy Path", "Copy Relative Path", "Copy Link"]],
	]);
});

{
	const confirm = require("../confirm");
	const asked = [];
	const fake = (answer) => ({ window: { showWarningMessage: async (...args) => (asked.push(args), answer) } });
	(async () => {
		const yes = [
			await confirm.confirmDiscardReview(fake("Discard Review"), 2),
			await confirm.confirmDiscardReview(fake("Discard Review"), 1),
		];
		check("a confirmation names the thing, says it can't be undone and its button repeats the verb", () => {
			assert.deepStrictEqual(
				[yes, asked.map(([question, options, button]) => [question, options.detail, button])],
				[
					[true, true],
					[
						["Discard your pending review and its 2 comments?", "This can't be undone.", "Discard Review"],
						["Discard your pending review and its 1 comment?", "This can't be undone.", "Discard Review"],
					],
				],
			);
		});
		check("no delete, discard or remove question in an extension goes without saying what it costs", () => {
			const own = sources.filter((file) => /showWarningMessage\([^\n]*\{ modal: true \},\s*"(Delete|Discard|Remove)/.test(read(file)));
			assert.deepStrictEqual(own.map((f) => path.relative(extensions, f)), []);
		});
		process.exit(failed ? 1 : 0);
	})();
}
