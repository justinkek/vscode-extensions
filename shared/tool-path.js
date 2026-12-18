// Where Homebrew and hand installs put gh, rg and the rest. VS Code started
// from the Dock reads PATH from a login shell, and when that shell is slow
// it gives up and leaves PATH without these, so each is added at the end of
// PATH when it's missing
const TOOL_DIRS = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"];

function withToolDirs(current) {
	const dirs = (current || "").split(":").filter(Boolean);
	return [...dirs, ...TOOL_DIRS.filter((dir) => !dirs.includes(dir))].join(":");
}

function addToolDirs(env = process.env, platform = process.platform) {
	if (platform === "win32") return;
	env.PATH = withToolDirs(env.PATH);
}

module.exports = { TOOL_DIRS, withToolDirs, addToolDirs };
