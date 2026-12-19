const fs = require("fs");
const os = require("os");
const path = require("path");
const { contributes } = require("./package.json");

const SECTION = "diskCleanup";
const FORMER_SECTION = "openProject";
const SHIPPED = {
	clearableCachesFile: path.join(__dirname, "scripts", "clearable-caches.json"),
	diskUsageScript: path.join(__dirname, "scripts", "disk-usage"),
	storagePruneScript: path.join(__dirname, "scripts", "vscode-storage-prune"),
};
const SHIPPED_CACHES = JSON.parse(fs.readFileSync(SHIPPED.clearableCachesFile, "utf8"));
const DEFAULTS = Object.fromEntries(
	Object.entries(contributes.configuration.properties).map(([key, { default: value }]) => [
		key.slice(SECTION.length + 1),
		value,
	]),
);

function expandHome(p) {
	return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
}

function tilde(p) {
	const home = os.homedir();
	return p === home ? "~" : p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p;
}

const given = (value) => value !== undefined && value !== null;

function chosen(configuration, key) {
	const seen = configuration.inspect ? configuration.inspect(key) : undefined;
	if (seen) return [seen.workspaceFolderValue, seen.workspaceValue, seen.globalValue].find(given);
	return configuration.get(key);
}

function setting(vscode, key) {
	const own = chosen(vscode.workspace.getConfiguration(SECTION), key);
	if (given(own)) return own;
	const former = vscode.workspace.getConfiguration(FORMER_SECTION).get(key);
	if (given(former)) return former;
	return key in SHIPPED ? SHIPPED[key] : DEFAULTS[key];
}

function pathSetting(vscode, key) {
	const value = String(setting(vscode, key) || "").trim();
	return value ? expandHome(value) : "";
}

const isShipped = (file) => Object.values(SHIPPED).includes(file);

module.exports = { DEFAULTS, SHIPPED, SHIPPED_CACHES, expandHome, tilde, setting, pathSetting, isShipped };
