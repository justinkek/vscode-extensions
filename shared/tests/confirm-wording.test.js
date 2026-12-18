// Every question an action asks first goes through shared/confirm.js, and
// reads the one way: the verb and the thing ending "?", what follows in the
// detail, and the question's verb on the button in Title Case
const fs = require("fs");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();
const extensions = path.join(__dirname, "..", "..");
const sources = (function walk(dir) {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		if (e.name === "node_modules" || e.name === "tests" || e.name === "test-support") return [];
		const full = path.join(dir, e.name);
		return e.isDirectory() ? walk(full) : e.name.endsWith(".js") ? [full] : [];
	});
})(extensions);
const read = (file) => fs.readFileSync(file, "utf8");
const relative = (file) => path.relative(extensions, file);

check(
	"no extension opens a modal question of its own: each goes through shared/confirm.js",
	sources.filter((file) => !file.endsWith(path.join("shared", "confirm.js")) && /modal:\s*true/.test(read(file))).map(relative),
	[],
);

// Each literal call of ask(vscode, question, button, detail) or
// choose(vscode, question, detail, ...buttons), read from the source
const calls = sources.flatMap((file) =>
	[...read(file).matchAll(/\b(ask|choose)\(\s*(?:this\.)?vscode,\s*(`[^`]*`|"[^"]*"|\w+),\s*(`[^`]*`|"[^"]*"|\w+)/g)].map((m) => ({ file: relative(file), how: m[1], question: m[2], second: m[3] })),
);
check("the calls are found", calls.length >= 12, true);
check(
	"every question written out ends with a question mark",
	calls.filter((c) => /^[`"]/.test(c.question) && !/\?[`"]$/.test(c.question)).map((c) => `${c.file}: ${c.question}`),
	[],
);
const titleCase = (button) => button.split(" ").every((word) => /^[A-Z0-9#-]/.test(word) || ["a", "to", "the", "in", "of", "and"].includes(word));
check(
	"every button ask() is given written out is in Title Case",
	calls.filter((c) => c.how === "ask" && /^"/.test(c.second) && !titleCase(c.second.slice(1, -1))).map((c) => `${c.file}: ${c.second}`),
	[],
);

const { ask, choose } = require("../confirm");
const asked = [];
const fake = (answer) => ({ window: { showWarningMessage: async (...args) => (asked.push(args), answer) } });
(async () => {
	const picked = await choose(fake("Open Here"), "Open a.md in project \"web\"?", "It belongs to that project.", "Open in That Project", "Open Here");
	const yes = await ask(fake("Merge"), "Merge #12 into main?", "Merge", "GitHub adds a merge commit.");
	check(
		"choose() and ask() put the question, the detail and the buttons in one modal",
		[picked, yes, asked.map(([question, options, ...buttons]) => [question, options, buttons])],
		[
			"Open Here",
			true,
			[
				['Open a.md in project "web"?', { modal: true, detail: "It belongs to that project." }, ["Open in That Project", "Open Here"]],
				["Merge #12 into main?", { modal: true, detail: "GitHub adds a merge commit." }, ["Merge"]],
			],
		],
	);
	check.done();
})();
