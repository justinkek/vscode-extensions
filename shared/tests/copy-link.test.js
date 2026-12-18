// A link is copied under one name: "Copy Link" in VS Code's menus, in Title
// Case as VS Code words its own, and "Copy link" on a page, as GitHub words it
const fs = require("fs");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();
const extensions = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(file, "utf8");
const manifests = fs
	.readdirSync(extensions)
	.filter((name) => fs.existsSync(path.join(extensions, name, "package.json")))
	.map((name) => ({ name, json: JSON.parse(read(path.join(extensions, name, "package.json"))) }));
const titles = manifests.flatMap(({ name, json }) => ((json.contributes || {}).commands || []).map((c) => ({ name, command: c.command, title: c.title || "" })));

const copiesLink = titles.filter((c) => /^Copy\b.*\b(Link|URL|Permalink)\b/i.test(c.title));
check("the link commands are found", copiesLink.length >= 8, true);
check(
	"every command that copies a link starts \"Copy Link\"",
	copiesLink.filter((c) => !/^Copy Link\b/.test(c.title)).map((c) => `${c.name}: ${c.title}`),
	[],
);

const sources = (function walk(dir) {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		if (e.name === "node_modules" || e.name === "tests" || e.name === "test-support") return [];
		const full = path.join(dir, e.name);
		return e.isDirectory() ? walk(full) : e.name.endsWith(".js") ? [full] : [];
	});
})(extensions);
const buttons = sources.flatMap((file) => [...read(file).matchAll(/>(Copy [^<]*\b[Ll]ink)</g)].map((m) => `${path.relative(extensions, file)}: ${m[1]}`));
check("the pages' link buttons are found", buttons.length >= 2, true);
check(
	"every page's button that copies a link reads \"Copy link\"",
	buttons.filter((b) => !b.endsWith(": Copy link")),
	[],
);
check.done();
