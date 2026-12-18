// A repository's CODEOWNERS file, read as GitHub reads it: the first of
// .github/CODEOWNERS, CODEOWNERS and docs/CODEOWNERS that exists, each line a
// path pattern and its owners, and the last line whose pattern matches a file
// naming that file's owners. A line with a pattern and no owners leaves the
// file with none.

const LOCATIONS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];

// A pattern's segment as a regular expression: * and ? within one folder,
// ** across folders
function segmentsRegex(pattern) {
	let out = "";
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === "*" && pattern[i + 1] === "*") {
			const slash = pattern[i + 2] === "/";
			out += slash ? "(?:.*/)?" : ".*";
			i += slash ? 2 : 1;
		} else if (c === "*") out += "[^/]*";
		else if (c === "?") out += "[^/]";
		else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return out;
}

// { test(path) } for one pattern. A pattern ending in / names a folder and
// everything under it; a pattern with a / before its end is from the
// repository's top, and one without matches at any depth. A pattern whose
// last part has no wildcard also matches everything under a folder of that
// name, while docs/* matches only the files directly in docs.
function compile(raw) {
	let pattern = raw;
	const folderOnly = pattern.endsWith("/");
	if (folderOnly) pattern = pattern.replace(/\/+$/, "");
	const anchored = pattern.startsWith("/") || pattern.includes("/");
	pattern = pattern.replace(/^\/+/, "");
	if (!pattern) return { test: () => true };
	const body = segmentsRegex(pattern);
	const regex = new RegExp(anchored ? `^${body}$` : `^(?:.*/)?${body}$`);
	const last = pattern.split("/").at(-1);
	const coversFolder = folderOnly || pattern.endsWith("**") || !/[*?]/.test(last);
	return {
		test(filePath) {
			if (!folderOnly && regex.test(filePath)) return true;
			if (!coversFolder) return false;
			const parts = filePath.split("/");
			for (let n = parts.length - 1; n > 0; n--) if (regex.test(parts.slice(0, n).join("/"))) return true;
			return false;
		},
	};
}

// The rules of a CODEOWNERS file's text, in order: { pattern, owners, match }
function parse(text) {
	const rules = [];
	for (const line of String(text || "").split(/\r?\n/)) {
		const content = line.replace(/(^|\s)#.*$/, "").trim();
		if (!content) continue;
		const [pattern, ...rest] = content.split(/\s+/);
		const owners = rest.filter((o) => o.includes("@"));
		rules.push({ pattern, owners, match: compile(pattern) });
	}
	return rules;
}

// The owners of `filePath`: the last matching rule's, or none
function ownersFor(rules, filePath) {
	for (let i = rules.length - 1; i >= 0; i--) if (rules[i].match.test(filePath)) return rules[i].owners;
	return [];
}

// Whether `login` is named among `owners` itself; a team (@org/team) isn't
// counted, as who's in it isn't known here
function ownedBy(owners, login) {
	if (!login) return false;
	const me = `@${login}`.toLowerCase();
	return owners.some((o) => o.toLowerCase() === me);
}

module.exports = { LOCATIONS, parse, ownersFor, ownedBy };
