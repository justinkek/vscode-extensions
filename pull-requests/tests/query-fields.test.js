// Checks that no query GitHub is sent asks for one field twice in the same
// block without an alias, which GitHub refuses whole as an argument conflict
const fs = require("fs");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();
const source = fs.readFileSync(path.join(__dirname, "..", "source-github.js"), "utf8");

// Each block's field names that carry no alias, as "block > field"
function repeats(text) {
	const found = [];
	const stack = [new Map()];
	const cleaned = text.replace(/\$\{[^}]*\}/g, " ").replace(/\([^()]*\)/g, " ").replace(/\.\.\.\s*on\s+\w+/g, " ");
	const tokens = cleaned.match(/[{}]|[A-Za-z_]\w*\s*:|[A-Za-z_]\w*/g) || [];
	let last = null;
	for (const token of tokens) {
		if (token === "{") {
			stack.push(new Map());
			last = null;
		} else if (token === "}") {
			stack.pop();
			last = null;
		} else if (token.endsWith(":")) {
			last = "alias";
		} else {
			const seen = stack[stack.length - 1];
			if (last !== "alias") {
				if (seen && seen.has(token)) found.push(token);
				if (seen) seen.set(token, true);
			}
			last = null;
		}
	}
	return found;
}

const queries = [...source.matchAll(/const ([A-Z_]+) = `((?:query|mutation)[\s\S]*?)`;/g)].map((m) => [m[1], m[2]]);
check("source-github.js has queries to check", queries.length > 5, true);
for (const [name, text] of queries) check(`${name} asks for no field twice in one block`, repeats(text), []);
check("The check finds a repeated field", repeats("query { a { b(last: 1) { c } b(last: 2) { c } } }"), ["b"]);
check("The check lets an aliased repeat through", repeats("query { a { b(last: 1) { c } d: b(last: 2) { c } } }"), []);

check.done();
