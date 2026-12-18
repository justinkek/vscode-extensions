const os = require("os");
const path = require("path");
const { contributes } = require("./package.json");

const SECTION = "openProject";
const DEFAULTS = Object.fromEntries(Object.entries(contributes.configuration.properties).map(([key, { default: value }]) => [key.slice(SECTION.length + 1), value]));

function expandHome(p) {
	return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
}

function tilde(p) {
	const home = os.homedir();
	return p === home ? "~" : p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p;
}

function setting(vscode, key) {
	const value = vscode.workspace.getConfiguration(SECTION).get(key, DEFAULTS[key]);
	return value === undefined || value === null ? DEFAULTS[key] : value;
}

function pathSetting(vscode, key) {
	const value = String(setting(vscode, key) || "").trim();
	return value ? expandHome(value) : "";
}

module.exports = { DEFAULTS, expandHome, tilde, setting, pathSetting };
