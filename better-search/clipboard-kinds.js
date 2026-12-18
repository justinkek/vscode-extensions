// Whether the clipboard holds only text, so writing text back after a copy
// loses nothing. VS Code can read and write only text, so a picture or files
// copied in Finder would be lost. On macOS the clipboard's kinds are read with
// JavaScript for Automation, without reading what they hold.
const { execFile } = require("child_process");

const TYPES = `ObjC.import("AppKit");
JSON.stringify(ObjC.deepUnwrap($.NSPasteboard.generalPasteboard.types) || []);`;

const NOT_TEXT = /png|tiff|jpe?g|heic|gif|bmp|image|pdf|file-url|filenames|promised|finder|movie|video|audio|mpeg/i;

const textOnly = (types) => types.every((type) => !NOT_TEXT.test(type));

// Anything that can't be checked counts as more than text
function onlyText({ platform = process.platform, run = execFile } = {}) {
	if (platform !== "darwin") return Promise.resolve(true);
	return new Promise((resolve) => {
		run("osascript", ["-l", "JavaScript", "-e", TYPES], { timeout: 2000 }, (err, out) => {
			if (err) return resolve(false);
			try {
				const types = JSON.parse(String(out).trim());
				resolve(Array.isArray(types) && textOnly(types));
			} catch {
				resolve(false);
			}
		});
	});
}

module.exports = { onlyText, textOnly, TYPES };
