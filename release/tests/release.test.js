const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "release.")));
process.env.HOME = path.join(scratch, "home");
fs.mkdirSync(process.env.HOME);

let esbuild;
try {
	esbuild = require("../node_modules/esbuild");
	require.resolve("../node_modules/@vscode/vsce/package.json");
} catch {
	check.ok("esbuild and vsce are installed in release", false, "run npm ci --ignore-scripts in release, as package-all does");
	check.done();
}
const { RELEASED, EXTENSIONS, packageAll, bundleEntry, placed } = require("../build");

const sourceOf = (name) => JSON.parse(fs.readFileSync(path.join(EXTENSIONS, name, "package.json"), "utf8"));
const filesUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

(async () => {
	const out = path.join(scratch, "out");
	const before = childProcess.execFileSync("git", ["-C", EXTENSIONS, "status", "--porcelain", "--untracked-files=all", "."], { encoding: "utf8" });
	const made = await packageAll({ outDir: out });
	const after = childProcess.execFileSync("git", ["-C", EXTENSIONS, "status", "--porcelain", "--untracked-files=all", "."], { encoding: "utf8" });

	check("builds every released extension and the extension pack", made.map((m) => m.extension), [...RELEASED, "extension-pack"]);
	check("writes nothing beside the source, which the linked extensions still run", after, before);
	check(
		"and every source manifest still starts its own extension.js",
		RELEASED.map((name) => sourceOf(name).main),
		RELEASED.map(() => "./extension.js"),
	);

	for (const { extension, stage, outputs, vsix } of made.filter((m) => m.extension !== "extension-pack")) {
		const manifest = JSON.parse(fs.readFileSync(path.join(stage, "package.json"), "utf8"));
		const bundle = fs.readFileSync(path.join(stage, "extension.js"), "utf8");
		check(`${extension}: its manifest starts the bundle and names no npm dependency`, [manifest.main, manifest.dependencies, fs.existsSync(path.join(stage, "extension.js"))], ["./extension.js", undefined, true]);
		check(`${extension}: the bundle reaches no file of the source tree`, bundle.match(/require\("\.{1,2}\/[^"]*"\)/g), null);
		const missing = [];
		for (const output of outputs) {
			const text = fs.readFileSync(path.join(stage, output), "utf8");
			for (const [, relative] of text.matchAll(/__mapPath\("([^"]+\.js)"\)/g)) if (!fs.existsSync(path.join(stage, placed(extension, relative)))) missing.push(relative);
		}
		check(`${extension}: each job, runner and worker a bundle starts by its path is there`, missing, []);
		const listed = childProcess.execFileSync("unzip", ["-Z1", vsix], { encoding: "utf8" }).split("\n").filter(Boolean);
		check(
			`${extension}: its .vsix holds the manifests and the bundle, and no source tests or node_modules of its own`,
			[listed.includes("extension.vsixmanifest"), listed.includes("[Content_Types].xml"), listed.includes("extension/package.json"), listed.includes("extension/extension.js"), listed.some((f) => /\/tests\//.test(f))],
			[true, true, true, true, false],
		);
	}

	for (const { extension, stage, vsix } of made) {
		const manifest = JSON.parse(fs.readFileSync(path.join(stage, "package.json"), "utf8"));
		const listed = childProcess.execFileSync("unzip", ["-Z1", vsix], { encoding: "utf8" }).split("\n");
		const xml = childProcess.execFileSync("unzip", ["-p", vsix, "extension.vsixmanifest"], { encoding: "utf8" });
		check(
			`${extension}: it is MIT licensed, names its repository, and its .vsix carries its README and the license for the Marketplace page`,
			[manifest.license, !!(manifest.repository && manifest.repository.url), listed.includes("extension/readme.md"), listed.includes("extension/LICENSE.txt"), /Content\.Details" Path="extension\/readme\.md"/.test(xml), /<License>extension\/LICENSE\.txt<\/License>/.test(xml)],
			["MIT", true, true, true, true, true],
		);
	}

	const markdown = made.find((m) => m.extension === "markdown-diff").stage;
	check("Markdown Diff carries Mermaid's script where it looks for it", fs.existsSync(path.join(markdown, "vendor", "mermaid", "mermaid.min.js")), true);
	const pullRequests = made.find((m) => m.extension === "pull-requests").stage;
	check(
		"Pull Requests carries the PDF Viewer's page script and PDF.js for its PDF page",
		["_/pdf-viewer/media/diff.js", "_/pdf-viewer/vendor/pdfjs/pdf.min.mjs", "_/pdf-viewer/vendor/pdfjs/pdf.worker.min.mjs"].map((file) => fs.existsSync(path.join(pullRequests, file))),
		[true, true, true],
	);
	const packed = (name) => childProcess.execFileSync("unzip", ["-Z1", made.find((m) => m.extension === name).vsix], { encoding: "utf8" }).split("\n");
	check(
		"vsce packs the files each page loads, which the build places outside node_modules",
		[packed("markdown-diff").includes("extension/vendor/mermaid/mermaid.min.js"), packed("pdf-viewer").includes("extension/vendor/pdfjs/pdf.worker.min.mjs"), packed("pull-requests").includes("extension/_/pdf-viewer/vendor/pdfjs/pdf.min.mjs")],
		[true, true, true],
	);
	check(
		"Disk Space and Cleanup carries the scripts and cache list it runs when nothing else is set",
		["disk-usage", "vscode-storage-prune", "clearable-caches.json"].map((name) => packed("disk-cleanup").includes(`extension/scripts/${name}`)),
		[true, true, true],
	);
	const pack = JSON.parse(fs.readFileSync(path.join(made.find((m) => m.extension === "extension-pack").stage, "package.json"), "utf8"));
	check("the extension pack lists every released extension", pack.extensionPack, RELEASED.map((name) => `justinkek.${sourceOf(name).name}`));
	check(
		"the extensions whose names other publishers hold on the Marketplace end in -kek, and the rest keep theirs",
		[...RELEASED.map((name) => sourceOf(name).name), pack.name].sort(),
		["better-git", "better-search-kek", "disk-cleanup", "extension-pack-kek", "fold-levels", "html-preview-kek", "layout-modes", "markdown-diff-kek", "markdown-lists", "open-project-kek", "pdf-viewer-kek", "pull-requests", "review-comments-kek", "terminal-image-paste-kek"],
	);
	const sharedStorage = ["justinkek.github-limit", "justinkek.overlay", "justinkek.review-seen"];
	const named = new Set([...RELEASED.map((name) => `justinkek.${sourceOf(name).name}`), ...sharedStorage]);
	const code = [...RELEASED, "shared", "test-support"].flatMap((name) => childProcess.execFileSync("git", ["-C", EXTENSIONS, "ls-files", "-z", name], { encoding: "utf8" }).split("\0")).filter((file) => file.endsWith(".js") && !file.includes("/tests/"));
	check(
		"every extension the code names by its ID is one of these",
		code.flatMap((file) => [...fs.readFileSync(path.join(EXTENSIONS, file), "utf8").matchAll(/(?<![\w.])justinkek\.[a-z-]+/g)].map(([id]) => id).filter((id) => !named.has(id)).map((id) => `${file}: ${id}`)),
		[],
	);
	const workflow = path.join(EXTENSIONS, ".github", "workflows", "release.yml");
	if (fs.existsSync(workflow)) {
		const order = fs.readFileSync(workflow, "utf8").match(/order=\(([^)]*)\)/)[1].split(" ");
		check("the release workflow publishes every package, Review Comments first and the extension pack last", [[...order].sort(), order[0], order.at(-1)], [[...RELEASED.map((name) => sourceOf(name).name), pack.name].sort(), "review-comments-kek", "extension-pack-kek"]);
		check(
			"and each name in its order is the name of one built .vsix",
			[...order].sort(),
			made.map(({ vsix }) => path.basename(vsix).match(/^justinkek\.(.+)-\d+\.\d+\.\d+\.vsix$/)[1]).sort(),
		);
	}
	check(
		"every released extension and the pack is named with (Kek) after its name",
		[...RELEASED.map((name) => sourceOf(name).displayName), pack.displayName].filter((name) => !/^\S.* \(Kek\)$/.test(name)),
		[],
	);
	const otherEditors = /IntelliJ|JetBrains|as GitHub draws|GitHub's rich diff|Claude Code|\bpi\b,/i;
	check(
		"no released manifest or README names another editor or tool to compare with",
		[...RELEASED.map((name) => path.join(EXTENSIONS, name)), path.join(__dirname, "..", "pack")].flatMap((dir) =>
			["package.json", "README.md"].filter((file) => otherEditors.test(fs.readFileSync(path.join(dir, file), "utf8"))).map((file) => path.relative(EXTENSIONS, path.join(dir, file))),
		),
		[],
	);

	for (const { extension, stage } of made.filter((m) => m.extension !== "extension-pack")) {
		const fake = fakeVscode({ folders: [] });
		fake.vscode.window.registerWebviewViewProvider = fake.vscode.window.registerWebviewViewProvider || (() => ({ dispose() {} }));
		let started;
		try {
			const bundled = load(stage, fake.vscode);
			const context = Object.assign(fakeContext({ globalStorage: path.join(scratch, "storage", extension) }), { extensionMode: 3, extensionUri: fake.vscode.Uri.file(stage), extensionPath: stage });
			await bundled.activate(context);
			await settle();
			started = fake.registered().length > 0;
			if (bundled.deactivate) await bundled.deactivate();
		} catch (err) {
			started = err.message;
		}
		check(`${extension}: the bundle activates and registers its commands`, started, true);
	}

	const shared = path.join(scratch, "shared");
	fs.mkdirSync(shared);
	const limit = path.join(EXTENSIONS, "shared", "github-limit.js");
	for (const name of ["first", "second"]) fs.writeFileSync(path.join(shared, `${name}.js`), `module.exports = require(${JSON.stringify(limit)});\n`);
	await bundleEntry(esbuild, "first", path.join(shared, "first.js"), path.join(shared, "first-out"));
	await bundleEntry(esbuild, "second", path.join(shared, "second.js"), path.join(shared, "second-out"));
	const builtFile = (dir) => filesUnder(dir).find((file) => file.endsWith(".js"));
	const first = require(builtFile(path.join(shared, "first-out")));
	const second = require(builtFile(path.join(shared, "second-out")));
	check("two extensions bundled apart each carry their own copy of a shared module", first.limitedUntil === second.limitedUntil, false);
	const reset = Math.floor(Date.now() / 1000) + 600;
	await first.noteLimit("API rate limit exceeded", async () => String(reset));
	check("and what one notes in a Symbol.for store the other sees", second.limitedUntil(), reset * 1000);

	fs.rmSync(scratch, { recursive: true, force: true });
	check.done();
})();
