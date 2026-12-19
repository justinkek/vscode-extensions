// Checks Review Comments beside Markdown Diff: what each contributes, that
// the state Markdown Diff had is carried over, and that Review Comments works
// with no rendered pages
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const extensions = path.join(__dirname, "..", "..");
const manifest = (name) => JSON.parse(fs.readFileSync(path.join(extensions, name, "package.json"), "utf8"));
const reviews = manifest("review-comments");
const pages = require("../../markdown-diff/package.json");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "two-extensions."));
const ids = ({ contributes }) => contributes.commands.map((c) => c.command);
const menus = ({ contributes }) => Object.values(contributes.menus).flat().map((m) => m.command);
const source = (name) =>
	fs
		.readdirSync(path.join(extensions, name))
		.filter((f) => f.endsWith(".js"))
		.map((f) => fs.readFileSync(path.join(extensions, name, f), "utf8"))
		.join("\n");

function activate(name, { globalState, storage }) {
	const fake = fakeVscode({ folders: [home] });
	const exports = load(path.join(extensions, name), fake.vscode).activate(fakeContext({ globalState, globalStorage: path.join(storage, `justinkek.${manifest(name).name}`) }));
	return { fake, exports };
}

(async () => {
	check("neither needs the other installed", [pages.extensionDependencies, reviews.extensionDependencies], [undefined, undefined]);
	check("no command is contributed by both", ids(reviews).filter((id) => ids(pages).includes(id)), []);
	for (const own of [reviews, pages])
		check(`every command in a menu of ${own.displayName} is one it contributes`, [...new Set(menus(own))].filter((id) => !ids(own).includes(id)), []);
	for (const name of ["review-comments", "markdown-diff"]) {
		const other = name === "review-comments" ? pages : reviews;
		const registered = new Set([...source(name).matchAll(/"((?:markdownDiff|reviewComments)\.[\w.]+)"/g)].map((m) => m[1]));
		check(`${name} carries the code of the commands it contributes`, ids(manifest(name)).filter((id) => !registered.has(id) && !/copyGitHub/.test(id)), []);
		check(`  and an icon for each that has one`, manifest(name).contributes.commands.flatMap((c) => (c.icon && c.icon.light ? [c.icon.light, c.icon.dark] : [])).filter((f) => !fs.existsSync(path.join(extensions, name, f))), []);
		check(`  and ${other.displayName} contributes none of them`, ids(other).filter((id) => ids(manifest(name)).includes(id)), []);
	}
	{
		const named = JSON.stringify(reviews).match(/markdownDiff[\w.]*/g) || [];
		const theirs = new Set(JSON.stringify(pages).match(/markdownDiff[\w.]*/g));
		check("Review Comments names its commands, views, setting and keys reviewComments.*, and markdownDiff.* only for what Markdown Diff contributes or sets", [...new Set(named)].filter((id) => !theirs.has(id)), []);
		check("  and its code too", [...new Set(source("review-comments").match(/"markdownDiff\.[\w.]+"/g) || [])].filter((id) => !theirs.has(id.slice(1, -1))), []);
	}
	check("the list, its panel and the setting keep their names", [reviews.contributes.views, Object.keys(reviews.contributes.configuration.properties), pages.contributes.views], [{ reviewComments: [{ id: "reviewComments.comments", name: "Review Comments" }] }, ["reviewComments.textComments"], undefined]);
	{
		// Each with its own saved state, as VS Code keeps it
		const storage = fs.mkdtempSync(path.join(home, "storage."));
		const { exports, fake } = activate("review-comments", { storage });
		const before = exports.commentFilter();
		await exports.usePages({ isRendered: () => false, openComment() {}, inFront() {} }, { filter: { resolved: true, unresolved: false } });
		check("the filter Markdown Diff kept is carried over, and its button turned blue", [before, exports.commentFilter(), fake.executed.filter(([id, key]) => id === "setContext" && key === "reviewComments.commentsFiltered").at(-1)[2]], [{ resolved: false, unresolved: true }, { resolved: true, unresolved: false }, true]);
		await exports.usePages({ isRendered: () => false, openComment() {}, inFront() {} }, { filter: { resolved: true, unresolved: true } });
		check("once, so a choice made since stays", exports.commentFilter(), { resolved: true, unresolved: false });
	}
	{
		const storage = fs.mkdtempSync(path.join(home, "storage."));
		const pr = { owner: "acme", repo: "shop", number: 9 };
		const { reviewsOf } = require("../../shared/review/reviews");
		const saved = reviewsOf({ storageDir: path.join(storage, "justinkek.markdown-diff-kek") });
		saved.writeCache("review", saved.reviewKey(pr), { threads: [1] });
		await saved.cacheWritten();
		const { exports } = activate("review-comments", { storage });
		check("a review Markdown Diff saved is drawn from where it put it", exports.reviews.savedReview(pr), { threads: [1] });
	}
	{
		const storage = fs.mkdtempSync(path.join(home, "storage."));
		const { fake } = activate("review-comments", { storage });
		await fake.run("reviewComments.openComment", { root: home, path: "a.md", line: 3, side: "right" });
		check("with no Markdown Diff a Markdown file's comment opens in the text editor", fake.executed.filter(([id]) => id === "vscode.open").map(([, uri]) => path.basename(uri.fsPath)), ["a.md"]);
	}
	await settle();
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
