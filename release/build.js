const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const EXTENSIONS = path.join(__dirname, "..");
const RELEASED = ["better-git", "better-search", "disk-cleanup", "fold-levels", "html-preview", "layout-modes", "markdown-diff", "markdown-lists", "open-project", "pdf-viewer", "pull-requests", "review-comments", "terminal-image-paste"];
const PDFJS_FILES = ["pdf.min.mjs", "pdf.worker.min.mjs"].map((name) => [`pdf-viewer/node_modules/pdfjs-dist/legacy/build/${name}`, `pdf-viewer/vendor/pdfjs/${name}`]);
const EXTRA_FILES = {
	"markdown-diff": [["markdown-diff/node_modules/mermaid/dist/mermaid.min.js", "markdown-diff/vendor/mermaid/mermaid.min.js"]],
	"pdf-viewer": PDFJS_FILES,
	"pull-requests": [["pdf-viewer/media", "pdf-viewer/media"], ...PDFJS_FILES],
};
const VSCE = path.join(__dirname, "node_modules", "@vscode", "vsce", "vsce");
const LEFT_OUT = new Set(["tests", "node_modules", "package-lock.json", ".vscodeignore"]);
const PACK = path.join(__dirname, "pack");
const VSCODEIGNORE = ".vscodeignore\n**/*.map\n**/.DS_Store\n";

const posix = (p) => p.split(path.sep).join("/");
const relativeOf = (file) => posix(path.relative(EXTENSIONS, file));
const insideExtensions = (file) => !relativeOf(file).startsWith("..") && !file.split(path.sep).includes("node_modules");

function placed(extension, relative) {
	const parts = relative.split("/");
	return parts[0] === extension ? parts.slice(1).join("/") : ["_", ...parts].join("/");
}

function resolved(from, spec) {
	return require.resolve(path.resolve(path.dirname(from), spec));
}

function rewritten(file, text) {
	const relative = relativeOf(file);
	return text
		.replace(/require\.resolve\(\s*"([^"]+)"\s*\)/g, (_, spec) => `__mapPath(${JSON.stringify(relativeOf(resolved(file, spec)))})`)
		.replace(/\b__dirname\b/g, `__mapPath(${JSON.stringify(path.posix.dirname(relative))})`)
		.replace(/\b__filename\b/g, `__mapPath(${JSON.stringify(relative)})`);
}

function splitPoints(file) {
	if (!insideExtensions(file)) return [];
	const text = fs.readFileSync(file, "utf8");
	const found = [];
	for (const [, spec] of text.matchAll(/require\.resolve\(\s*"([^"]+)"\s*\)/g)) found.push(relativeOf(resolved(file, spec)));
	for (const [, name] of text.matchAll(/path\.join\(__dirname, "([^"]+\.js)"\)/g)) found.push(relativeOf(path.join(path.dirname(file), name)));
	if (/new Worker\(__filename\b/.test(text)) found.push(relativeOf(file));
	return found;
}

function banner(extension, output) {
	const up = path.posix.relative(path.posix.dirname(`/${output}`), "/") || ".";
	return `var __mapPath = ((root) => (relative) => { const parts = relative.split("/"); return require("path").join(root, ...(parts[0] === ${JSON.stringify(extension)} ? parts.slice(1) : ["_", ...parts])); })(require("path").join(__dirname, ${JSON.stringify(up)}));`;
}

const pathsPlugin = {
	name: "extension-paths",
	setup(build) {
		build.onLoad({ filter: /\.js$/ }, async (args) => {
			if (!insideExtensions(args.path)) return undefined;
			return { contents: rewritten(args.path, await fs.promises.readFile(args.path, "utf8")), loader: "js", resolveDir: path.dirname(args.path) };
		});
	},
};

async function bundleEntry(esbuild, extension, entry, stage) {
	const relative = relativeOf(entry);
	const output = relative.startsWith("..") ? path.basename(entry) : placed(extension, relative);
	const result = await esbuild.build({
		entryPoints: [entry],
		bundle: true,
		platform: "node",
		format: "cjs",
		target: "node16",
		external: ["vscode"],
		outfile: path.join(stage, output),
		banner: { js: banner(extension, output) },
		plugins: [pathsPlugin],
		metafile: true,
		logLevel: "silent",
		legalComments: "none",
		absWorkingDir: EXTENSIONS,
	});
	return { output, inputs: Object.keys(result.metafile.inputs).map((input) => path.resolve(EXTENSIONS, input)) };
}

async function bundleExtension(esbuild, extension, stage) {
	const entries = new Set([path.join(EXTENSIONS, extension, "extension.js")]);
	const built = new Map();
	const inputs = new Set();
	for (let pending = [...entries]; pending.length; pending = [...entries].filter((entry) => !built.has(entry))) {
		for (const entry of pending) {
			const result = await bundleEntry(esbuild, extension, entry, stage);
			built.set(entry, result.output);
			for (const input of result.inputs) {
				inputs.add(input);
				for (const point of splitPoints(input)) entries.add(path.join(EXTENSIONS, point));
			}
		}
	}
	return { outputs: [...built.values()], inputs };
}

function copyInto(from, to, skip) {
	const stat = fs.statSync(from);
	if (stat.isDirectory()) {
		for (const name of fs.readdirSync(from)) if (!LEFT_OUT.has(name) && !name.startsWith(".")) copyInto(path.join(from, name), path.join(to, name), skip);
		return;
	}
	if (skip.has(from)) return;
	fs.mkdirSync(path.dirname(to), { recursive: true });
	fs.copyFileSync(from, to);
}

function releaseManifest(source) {
	const manifest = JSON.parse(fs.readFileSync(source, "utf8"));
	delete manifest.dependencies;
	delete manifest.devDependencies;
	delete manifest.scripts;
	if (manifest.main) manifest.main = "./extension.js";
	return manifest;
}

async function stageExtension(esbuild, extension, stageRoot) {
	const stage = path.join(stageRoot, extension);
	fs.rmSync(stage, { recursive: true, force: true });
	const { outputs, inputs } = await bundleExtension(esbuild, extension, stage);
	const skip = new Set([...inputs, path.join(EXTENSIONS, extension, "package.json")]);
	copyInto(path.join(EXTENSIONS, extension), stage, skip);
	for (const [from, to] of EXTRA_FILES[extension] || []) copyInto(path.join(EXTENSIONS, from), path.join(stage, placed(extension, to)), new Set());
	fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify(releaseManifest(path.join(EXTENSIONS, extension, "package.json")), null, "\t") + "\n");
	fs.writeFileSync(path.join(stage, ".vscodeignore"), VSCODEIGNORE);
	return { stage, outputs };
}

function stagePack(stageRoot) {
	const stage = path.join(stageRoot, "extension-pack");
	fs.rmSync(stage, { recursive: true, force: true });
	copyInto(PACK, stage, new Set());
	fs.writeFileSync(path.join(stage, ".vscodeignore"), VSCODEIGNORE);
	return { stage, outputs: [] };
}

function shareRootFiles(stage) {
	const license = path.join(EXTENSIONS, "LICENSE");
	if (fs.existsSync(license)) fs.copyFileSync(license, path.join(stage, "LICENSE.txt"));
}

function packVsix(stage, outDir) {
	const manifest = JSON.parse(fs.readFileSync(path.join(stage, "package.json"), "utf8"));
	const vsix = path.join(outDir, `${manifest.publisher}.${manifest.name}-${manifest.version}.vsix`);
	fs.rmSync(vsix, { force: true });
	execFileSync(process.execPath, [VSCE, "package", "--no-dependencies", "--out", vsix], { cwd: stage, stdio: ["ignore", "ignore", "inherit"] });
	return vsix;
}

async function packageAll({ outDir = path.join(__dirname, "out"), only = RELEASED, vsix = true } = {}) {
	const esbuild = require("esbuild");
	const stageRoot = path.join(outDir, "stage");
	fs.mkdirSync(stageRoot, { recursive: true });
	const made = [];
	for (const extension of only) {
		const { stage, outputs } = await stageExtension(esbuild, extension, stageRoot);
		shareRootFiles(stage);
		made.push({ extension, stage, outputs, vsix: vsix ? packVsix(stage, outDir) : undefined });
	}
	if (only === RELEASED) {
		const { stage } = stagePack(stageRoot);
		shareRootFiles(stage);
		made.push({ extension: "extension-pack", stage, outputs: [], vsix: vsix ? packVsix(stage, outDir) : undefined });
	}
	return made;
}

module.exports = { RELEASED, EXTENSIONS, packageAll, bundleEntry, placed, pathsPlugin };

if (require.main === module) {
	const outDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, "out");
	packageAll({ outDir }).then(
		(made) => {
			for (const { extension, vsix } of made) console.log(`${extension}: ${path.relative(process.cwd(), vsix)}`);
		},
		(err) => {
			console.error(err.message || err);
			process.exit(1);
		},
	);
}
