// The Files list's name filter: words split by spaces or commas, several in
// double quotes taken as one, a file
// listed when any word matches its path. A word with * or ? is a glob, over
// the whole path when it has a / and over the file's name otherwise; any
// other word is found anywhere in the path. Case is ignored.

function globRegex(glob) {
	let out = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*" && glob[i + 1] === "*") {
			const slash = glob[i + 2] === "/";
			out += slash ? "(?:.*/)?" : ".*";
			i += slash ? 2 : 1;
		} else if (c === "*") out += "[^/]*";
		else if (c === "?") out += "[^/]";
		else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${out}$`, "i");
}

// A test of paths for the filter's text; undefined when there's no word
function fileFilter(text) {
	const words = [...String(text || "").matchAll(/"([^"]*)"?|[^\s,"]+/g)].map(([word, quoted]) => (quoted === undefined ? word : quoted.trim())).filter(Boolean);
	if (!words.length) return undefined;
	const tests = words.map((word) => {
		if (!/[*?]/.test(word)) {
			const lower = word.toLowerCase();
			return (p) => p.toLowerCase().includes(lower);
		}
		const regex = globRegex(word.replace(/^\/+/, ""));
		return word.includes("/") ? (p) => regex.test(p) : (p) => regex.test(p.split("/").at(-1));
	});
	return (p) => tests.some((t) => t(p));
}

module.exports = { fileFilter };
