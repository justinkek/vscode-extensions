// Each page opened in the floating overlay has its title-bar buttons under
// modalEditor/editorTitle too: VS Code draws the overlay's title bar from that
// menu and leaves editor/title out of it
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const extensions = path.join(__dirname, "..", "..");

let failed = 0;
function check(name, body) {
	try {
		body();
		console.log(`PASS ${name}`);
	} catch (err) {
		failed++;
		console.log(`FAIL ${name}\n${err.stack}`);
	}
}

const key = (item) => `${item.command} | ${item.when} | ${item.group}`;

const overlays = [];
for (const name of fs.readdirSync(extensions)) {
	const source = path.join(extensions, name, "extension.js");
	const manifest = path.join(extensions, name, "package.json");
	if (!fs.existsSync(source) || !fs.existsSync(manifest)) continue;
	const code = fs.readFileSync(source, "utf8");
	if (!code.includes("inOverlay(")) continue;
	const constants = Object.fromEntries([...code.matchAll(/const (\w+) = "([\w.]+)";/g)].map((m) => [m[1], m[2]]));
	const viewTypes = [...code.matchAll(/inOverlay\(\s*("([\w.]+)"|(\w+))/g)].map((m) => m[2] || constants[m[3]]).filter(Boolean);
	const menus = (JSON.parse(fs.readFileSync(manifest, "utf8")).contributes || {}).menus || {};
	overlays.push({ name, viewTypes, menus });
}

check("the overlays are found", () => {
	assert.ok(overlays.some((o) => o.name === "pull-requests" && o.viewTypes.includes("pullRequests.overlay")), JSON.stringify(overlays.map((o) => [o.name, o.viewTypes])));
});

for (const { name, viewTypes, menus } of overlays) {
	const modal = new Set((menus["modalEditor/editorTitle"] || []).map(key));
	for (const viewType of viewTypes) {
		const buttons = (menus["editor/title"] || []).filter((item) => (item.when || "").includes(`'${viewType}'`));
		check(`${name}: every ${viewType} title button is in the overlay's title bar`, () => {
			assert.deepStrictEqual(buttons.map(key).filter((k) => !modal.has(k)), []);
		});
	}
}

check("the pull request list overlay has Refresh in its title bar", () => {
	const menus = overlays.find((o) => o.name === "pull-requests").menus;
	assert.ok((menus["modalEditor/editorTitle"] || []).some((item) => item.command === "pullRequests.refresh"));
});

process.exit(failed ? 1 : 0);
