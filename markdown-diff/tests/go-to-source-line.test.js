const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, manifest, settle, checker } = require("../../test-support/fake-vscode");
const { htmlRows, FrameServer } = require("../html-page");
const { pageHtml } = require("../page");
const { launch } = require("./page-window");

const check = checker();
const pkg = manifest(path.join(__dirname, ".."));
const child_process = {
	execFile: (file, args, options, answer) => setImmediate(() => (answer || options)(new Error("not in tests"), "", "")),
	spawn: () => {
		throw new Error("not in tests");
	},
};

function start({ before, after, tab = false }) {
	const fake = fakeVscode({ appRoot: "/app", folders: ["/repo"] });
	const { vscode } = fake;
	fake.extension = load(path.join(__dirname, ".."), vscode, { child_process });
	fake.extension.activate(fakeContext());
	vscode.workspace.registerTextDocumentContentProvider("old", { provideTextDocumentContent: () => before });
	vscode.workspace.registerTextDocumentContentProvider("new", { provideTextDocumentContent: () => after });
	fake.commandResults["markdown.api.render"] = (text) => `<p>[${text}]</p>`;
	return fake;
}

const opened = (fake, from) =>
	fake.executed
		.slice(from)
		.filter((e) => Array.isArray(e) && ["vscode.openWith", "htmlPreview.openSource"].includes(e[0]))
		.map(([id, uri, ...rest]) => {
			const options = rest.find((r) => r && typeof r === "object") || {};
			return [id, String(uri), options.selection && options.selection.start.line, options.preview];
		});

const FILE = `<!doctype html>
<html><head><style>
body { margin: 0; font: 14px sans-serif; padding: 40px; }
p { margin: 0 0 20px; height: 40px; width: 300px; }
</style></head>
<body>
<p>Paragraph 1.</p>
<p>Paragraph 2.</p>
</body></html>`;

const HEAD = `<head><style>body { background: #1f1f1f; color: #ccc; }</style><script>acquireVsCodeApi = () => ({ postMessage() {}, setState(s) { window.__state = s }, getState() { return window.__state } }); window.__menus = []; addEventListener("contextmenu", (e) => { let context = {}; for (let el = e.target; el && (el = el.closest("[data-vscode-context]")); el = el.parentElement) context = { ...JSON.parse(el.dataset.vscodeContext), ...context }; window.__menus.push({ context, x: e.clientX, y: e.clientY, prevented: e.defaultPrevented }); });</script>`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;

(async () => {
	{
		const menu = pkg.contributes.menus["webview/context"].find((m) => m.command === "markdownDiff.goToSourceLine");
		const command = pkg.contributes.commands.find((c) => c.command === "markdownDiff.goToSourceLine");
		const palette = pkg.contributes.menus.commandPalette.find((m) => m.command === "markdownDiff.goToSourceLine");
		check(
			"the page's right-click menu offers Go to Source Line on a block that says where it came from, at the top, and the command palette doesn't",
			[menu && menu.when, menu && menu.group, command && command.title, palette && palette.when],
			["(webviewId == 'markdownDiff.page' || webviewId == 'markdownDiff.file') && markdownDiffSource", "navigation@0", "Go to Source Line", "false"],
		);
	}
	{
		const fake = start({ before: "<body>\n  <p>Old</p>\n</body>", after: "<body>\n  <p>New</p>\n  <p>More</p>\n</body>" });
		const { vscode } = fake;
		fake.fireTabsChanged({
			opened: [{ label: "page.html (Working Tree)", input: new vscode.TabInputTextDiff(vscode.Uri.parse("old:/repo/page.html"), vscode.Uri.parse("new:/repo/page.html")), group: { viewColumn: 1 } }],
		});
		await settle();
		check("an HTML diff opens as its page", fake.panels.length, 1);
		let from = fake.executed.length;
		await fake.run("markdownDiff.goToSourceLine", { webview: "markdownDiff.page", markdownDiffPage: "diff", markdownDiffSource: true, markdownDiffSourceLine: 3 });
		check(
			"Go to Source Line on an HTML element opens the file's new side as text, its cursor on the element's line, the page left open",
			[opened(fake, from), fake.panels[0].disposed || false],
			[[["vscode.openWith", String(vscode.Uri.parse("new:/repo/page.html")), 2, false]], false],
		);
		fake.installed["justinkek.html-preview-kek"] = {};
		from = fake.executed.length;
		await fake.run("markdownDiff.goToSourceLine", { webview: "markdownDiff.page", markdownDiffSource: true, markdownDiffSourceLine: 2 });
		check("with HTML Preview installed, it opens through HTML Preview's own text editor, which keeps it as text", opened(fake, from), [["htmlPreview.openSource", String(vscode.Uri.parse("new:/repo/page.html")), 1, false]]);
		fake.panels[0].dispose();
	}
	{
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "go-to-source-line."));
		const file = path.join(dir, "notes.md");
		const text = "# Title\n\nFirst paragraph.\n\nSecond paragraph.\n";
		fs.writeFileSync(file, text);
		const fake = start({ before: text, after: text });
		const { vscode } = fake;
		vscode.workspace.registerTextDocumentContentProvider("file", { provideTextDocumentContent: () => text });
		const panel = await fake.openCustomEditor("markdownDiff.file", vscode.Uri.file(file));
		await settle();
		const cells = [...panel.webview.html.matchAll(/data-line="(\d+)" data-vscode-context='\{"markdownDiffSource": true, "markdownDiffSourceRow": (\d+)\}'[^>]*>[\s\S]*?<p>\[([^\]]*)\]/g)].map((m) => [Number(m[2]), Number(m[1]), m[3]]);
		const second = cells.find((c) => /Second/.test(c[2]));
		check("each block of a Markdown page tells the right-click menu its row", [cells.length >= 3, !!second], [true, true]);
		const from = fake.executed.length;
		await fake.run("markdownDiff.goToSourceLine", { webview: "markdownDiff.file", markdownDiffPage: "file", markdownDiffSource: true, markdownDiffSourceRow: second && second[0] });
		check(
			"Go to Source Line on a Markdown block opens the file on disk as text at the block's first line",
			opened(fake, from),
			[["vscode.openWith", String(vscode.Uri.file(file)), second ? second[1] - 1 : -1, false]],
		);
		fs.rmSync(dir, { recursive: true, force: true });
	}
	{
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "go-to-source-line-frame."));
		fs.writeFileSync(path.join(dir, "page.html"), FILE);
		const server = new FrameServer();
		const entry = await server.serve({ root: dir, file: path.join(dir, "page.html"), text: () => FILE });
		const html = pageHtml({ css: (n) => n, title: "page.html", rows: htmlRows(FILE), frame: { url: entry.url, origin: new URL(entry.url).origin } })
			.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
			.replace("<head>", HEAD);
		const page = path.join(dir, "review.html");
		fs.writeFileSync(page, html);
		let app;
		const timeout = setTimeout(() => {
			console.log("  KO  the frame right-click tests finished within 60 seconds");
			(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
		}, 60000);
		try {
			app = await launch(page);
			await app.open();
			await app.page(wait(`Object.keys(frameLines).length`));
			const at = await app.page(`const f = document.getElementById("frame").getBoundingClientRect(); return [Math.round(f.left), Math.round(f.top)];`);
			const second = await app.page(`return frameLines["8"];`);
			const x = at[0] + second[0] + 10;
			const y = at[1] + second[1] + 10;
			await app.rightClick(x, y);
			await app.page(wait(`window.__menus.length`));
			const menus = await app.page(`return window.__menus;`);
			check(
				"a right-click on an element in the frame reaches the review page, where VS Code shows its menu, at the same place, saying the element's line",
				menus.map((m) => [m.context.markdownDiffSource, m.context.markdownDiffSourceLine, m.context.markdownDiffPage, Math.abs(m.x - x) <= 1 && Math.abs(m.y - y) <= 1, m.prevented]),
				[[true, 8, "diff", true, false]],
			);
		} finally {
			clearTimeout(timeout);
			if (app) await app.finish();
			entry.dispose();
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}
	check.done();
})();
