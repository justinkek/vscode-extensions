const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();
const RELEASE = path.join(__dirname, "..");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "marketplace-names."));
const stub = path.join(scratch, "stub-fetch.js");
fs.writeFileSync(
	stub,
	`const { listed = [], answer, unreachable, missing = 0 } = JSON.parse(process.env.MARKETPLACE);
globalThis.fetch = async (url, { body }) => {
	if (unreachable) throw Object.assign(new TypeError("fetch failed"), { cause: new Error("no route to the host") });
	if (answer) return new Response(answer.body, { status: answer.status });
	const { criteria, pageNumber } = JSON.parse(body).filters[0];
	const text = criteria.find((one) => one.filterType === 10).value.toLowerCase();
	const found = listed.map((id) => id.split(".")).filter(([, name]) => name.toLowerCase().includes(text));
	const extensions = found.slice((pageNumber - 1) * 2, pageNumber * 2).map(([publisherName, extensionName]) => ({ extensionName, publisher: { publisherName } }));
	const resultMetadata = [{ metadataType: "ResultCount", metadataItems: [{ name: "TotalCount", count: found.length + missing }] }];
	return new Response(JSON.stringify({ results: [{ extensions, resultMetadata }] }));
};
`,
);

function run(marketplace, names = []) {
	const { status, stdout, stderr } = spawnSync(process.execPath, ["--require", stub, path.join(RELEASE, "check-marketplace-names.js"), ...names], { encoding: "utf8", env: { ...process.env, MARKETPLACE: JSON.stringify(marketplace) } });
	return { status, stdout, stderr };
}
const STOP = "Nothing should be published until this check passes.\n";
const failed = (message) => ({ status: 1, stdout: "", stderr: `${message}\n${STOP}` });
const passed = (count) => ({ status: 0, stdout: `No other publisher was found with any of the ${count} names.\n`, stderr: "" });

check("names nobody has pass", run({}, ["sample-one", "sample-two"]), passed(2));
check("a name only we have passes, whatever the case", run({ listed: ["JustinKek.Sample-One"] }, ["sample-one"]), passed(1));
check("a name that only contains ours passes", run({ listed: ["acme.sample-one-plus", "acme.my-sample-one"] }, ["sample-one"]), passed(1));
check(
	"every taken name is listed with its publishers, ignoring case and reading past the first page",
	run({ listed: ["acme.sample-one-a", "acme.sample-one-b", "acme.Sample-One", "justinkek.sample-one", "globex.sample-one", "initech.sample-three"] }, ["sample-one", "sample-two", "sample-three"]),
	failed("Other publishers already have these names on the Marketplace:\n  sample-one: acme, globex\n  sample-three: initech"),
);
check("an unreachable Marketplace fails", run({ unreachable: true }, ["sample-one"]), failed('Could not reach the Marketplace to look up "sample-one": no route to the host'));
check("an HTTP error fails", run({ answer: { status: 503, body: "busy" } }, ["sample-one"]), failed('The Marketplace answered HTTP 503 when looking up "sample-one"'));
for (const body of ["<html></html>", "{}", '{"results":[{"extensions":[]}]}', '{"results":[{"extensions":[{}],"resultMetadata":[{"metadataType":"ResultCount","metadataItems":[{"name":"TotalCount","count":1}]}]}]}']) {
	check(`an unexpected answer fails: ${body.slice(0, 40)}`, run({ answer: { status: 200, body } }, ["sample-one"]), failed('The Marketplace gave an unexpected answer when looking up "sample-one"'));
}
check("results that stop short of the total fail", run({ listed: ["acme.sample-one-a"], missing: 1 }, ["sample-one"]), failed('The Marketplace listed only 1 of 2 results when looking up "sample-one"'));

const order = fs.existsSync(path.join(RELEASE, "publish-order.txt")) ? fs.readFileSync(path.join(RELEASE, "publish-order.txt"), "utf8").trim().split("\n") : [];
check("with no names given it checks the whole publish order", run({ listed: order.map((name) => `acme.${name}`) }), failed(`Other publishers already have these names on the Marketplace:\n${order.map((name) => `  ${name}: acme`).join("\n")}`));

const workflow = fs.readFileSync(path.join(RELEASE, "..", ".github", "workflows", "release.yml"), "utf8");
const steps = ["run: ./package-all", "run: node release/check-marketplace-names.js", "mapfile -t order < release/publish-order.txt", "publish --oidc"].map((step) => workflow.indexOf(step));
check("the workflow builds, checks the names, then publishes in the same order", [steps.includes(-1), steps], [false, [...steps].sort((a, b) => a - b)]);

fs.rmSync(scratch, { recursive: true, force: true });
check.done();
