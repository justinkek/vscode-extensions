// Every page the extensions draw in a VS Code tab or view shows its controls'
// titles on hover, since VS Code's page frame draws none: each one loads the
// shared tooltip, unless it has no control a title is set on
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

// Pages with no titled control, or not shown in VS Code's page frame
const WITHOUT = {
	"markdown-diff/export.js": "saved to a file and opened in a browser, which draws titles itself",
	"markdown-diff/extension.js": "only the Loading line",
	"better-search/extension.js": "only the Finding references line and the reference list, with no titles",
	"pull-requests/this-pull-request.js": "only the No changes line and its link",
};

let failed = 0;
const pages = sources.filter((file) => /<!DOCTYPE html>/i.test(fs.readFileSync(file, "utf8")));
for (const file of pages) {
	const name = path.relative(extensions, file);
	if (WITHOUT[name]) continue;
	const text = fs.readFileSync(file, "utf8");
	const ok = text.includes("${TIP_SCRIPT}") && text.includes("${TIP_CSS}");
	if (!ok) failed++;
	console.log(`${ok ? "PASS" : "FAIL"} ${name} loads the shared tooltip, so its titles show on hover`);
}
for (const name of Object.keys(WITHOUT)) {
	const ok = pages.some((file) => path.relative(extensions, file) === name);
	if (!ok) failed++;
	console.log(`${ok ? "PASS" : "FAIL"} ${name}, let off loading the tooltip, still draws a page`);
}
console.log(`\n${failed ? `${failed} failed` : "all passed"}`);
process.exit(failed ? 1 : 0);
