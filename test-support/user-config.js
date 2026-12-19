const fs = require("fs");
const path = require("path");

function userFile(...names) {
	const folder = process.env.VSCODE_USER_CONFIG_FOLDER;
	if (!folder) return undefined;
	const file = path.join(folder, ...names);
	return fs.existsSync(file) ? file : undefined;
}

module.exports = { userFile };
