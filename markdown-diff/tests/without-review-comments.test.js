const fs = require("fs");
const os = require("os");
const path = require("path");
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "without-review-comments."));
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const pkg = require("../package.json");
const asked = [];
const child_process = {
	execFile: (file, args, options, done) => {
		if (file === "gh") asked.push(args);
		setImmediate(() => (done || options)(new Error("not in tests"), "", "not in tests"));
	},
	spawn: () => {
		throw new Error("not in tests");
	},
};
const TEXTS = { before: "# Soup\n\nAdd salt.\n", after: "# Soup\n\nAdd pepper.\n" };

function extensionOn(fake) {
	const { vscode } = fake;
	for (const [scheme, text] of [["old", TEXTS.before], ["new", TEXTS.after]]) vscode.workspace.registerTextDocumentContentProvider(scheme, { provideTextDocumentContent: () => text });
	vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => TEXTS.after });
	fake.commandResults["markdown.api.render"] = (text) => `<p>[${text}]</p>`;
	return load(path.join(__dirname, ".."), vscode, { child_process }, { alone: true });
}
const withComments = (fake) => fake.executed.filter((e) => e[0] === "setContext" && e[1] === "markdownDiff.withComments").map((e) => e[2]);

(async () => {
	check("VS Code installs and starts Markdown Diff with no other extension", pkg.extensionDependencies, undefined);
	{
		const fake = fakeVscode({ appRoot: "/app", folders: ["/repo"] });
		const { vscode } = fake;
		let failed;
		try {
			await extensionOn(fake).activate(fakeContext());
		} catch (err) {
			failed = err.message;
		}
		check("with Review Comments absent it starts", failed, undefined);
		check(
			"and registers every command it contributes",
			pkg.contributes.commands.map((c) => c.command).filter((id) => !fake.registered().includes(id)),
			[],
		);
		check("and says the pages have no comments", withComments(fake), [false]);
		fake.fireTabsChanged({
			opened: [{ label: "soup.md (Working Tree)", input: new vscode.TabInputTextDiff(vscode.Uri.parse("old:/repo/soup.md"), vscode.Uri.parse("new:/repo/soup.md")), group: { viewColumn: 1 } }],
		});
		for (let i = 0; i < 5; i++) await settle();
		check("a Markdown diff still opens as its rendered page", [fake.panels.length, /pepper/.test(fake.panels[0] && fake.panels[0].webview.html)], [1, true]);
		const panel = await fake.openCustomEditor("markdownDiff.file", vscode.Uri.file("/repo/soup.md"));
		for (let i = 0; i < 5; i++) await settle();
		check("and so does a Markdown file", /pepper/.test(panel.webview.html), true);
		for (const page of [fake.panels[0], panel]) {
			await page.receive({ type: "ready" });
			await page.receive({ type: "refresh", request: "q1" });
		}
		for (let i = 0; i < 5; i++) await settle();
		check("no page is sent a thread, and GitHub isn't asked for any", [[fake.panels[0], panel].flatMap((p) => p.posted.filter((m) => m.type === "threads" && (m.threads || []).length)), asked], [[], []]);
		check("and no error shows", fake.messages.filter((m) => m.level === "error"), []);
		fake.panels[0].dispose();
	}
	{
		const entries = Object.entries(pkg.contributes.menus).flatMap(([menu, items]) => items.filter((m) => /^markdownDiff\.(hide|show)Comments$/.test(m.command)).map((m) => [menu, m.command, / && markdownDiff\.withComments && /.test(m.when)]));
		check("Hide Comments and Show Comments wait for Review Comments", entries, [
			["editor/title", "markdownDiff.hideComments", true],
			["editor/title", "markdownDiff.showComments", true],
			["commandPalette", "markdownDiff.hideComments", true],
			["commandPalette", "markdownDiff.showComments", true],
		]);
	}
	{
		const fake = fakeVscode({ appRoot: "/app", folders: ["/repo"] });
		const reviews = load(path.join(__dirname, "..", "..", "review-comments"), fake.vscode, { child_process });
		let starts = 0;
		const there = { isActive: false };
		there.activate = async () => {
			starts++;
			there.exports = reviews.activate(fakeContext());
			there.isActive = true;
			return there.exports;
		};
		fake.installed["justinkek.review-comments-kek"] = there;
		await extensionOn(fake).activate(fakeContext());
		check("with Review Comments installed and not started yet, it's started first and the pages have comments", [starts, withComments(fake), fake.registered().includes("markdownDiff.show")], [1, [true], true]);
	}
	{
		const fake = fakeVscode({ appRoot: "/app", folders: ["/repo"] });
		fake.installed["justinkek.review-comments-kek"] = { isActive: false, activate: async () => Promise.reject(new Error("broken")) };
		await extensionOn(fake).activate(fakeContext());
		check("and when it can't start, the pages open with no comments", [withComments(fake), fake.registered().includes("markdownDiff.show")], [[false], true]);
	}
	await settle();
	fs.rmSync(process.env.HOME, { recursive: true, force: true });
	check.done();
})();
