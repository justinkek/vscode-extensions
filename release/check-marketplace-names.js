const fs = require("fs");
const path = require("path");
const { publisher: OURS } = require("./pack/package.json");

const QUERY_URL = "https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery";
const PUBLISH_ORDER = path.join(__dirname, "publish-order.txt");
const FILTER_TARGET = 8;
const FILTER_SEARCH_TEXT = 10;
const PAGE_SIZE = 100;
const TIMEOUT_MS = 30000;

const same = (a, b) => a.toLowerCase() === b.toLowerCase();

async function searchPage(name, pageNumber) {
	let response;
	let body;
	try {
		response = await fetch(QUERY_URL, {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json;api-version=7.1-preview.1" },
			body: JSON.stringify({
				filters: [
					{
						criteria: [
							{ filterType: FILTER_TARGET, value: "Microsoft.VisualStudio.Code" },
							{ filterType: FILTER_SEARCH_TEXT, value: name },
						],
						pageNumber,
						pageSize: PAGE_SIZE,
					},
				],
				flags: 0,
			}),
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		body = await response.text();
	} catch (err) {
		throw new Error(`Could not reach the Marketplace to look up "${name}": ${(err.cause && err.cause.message) || err.message}`);
	}
	if (!response.ok) throw new Error(`The Marketplace answered HTTP ${response.status} when looking up "${name}"`);

	try {
		const result = JSON.parse(body).results[0];
		const total = result.resultMetadata.find((entry) => entry.metadataType === "ResultCount").metadataItems.find((item) => item.name === "TotalCount").count;
		const extensions = result.extensions.map((extension) => ({ name: extension.extensionName, publisher: extension.publisher.publisherName }));
		if (!Number.isInteger(total) || extensions.some((extension) => typeof extension.name !== "string" || typeof extension.publisher !== "string")) throw new Error();
		return { total, extensions };
	} catch {
		throw new Error(`The Marketplace gave an unexpected answer when looking up "${name}"`);
	}
}

async function otherPublishersOf(name) {
	const publishers = new Set();
	let seen = 0;
	for (let pageNumber = 1; ; pageNumber++) {
		const { total, extensions } = await searchPage(name, pageNumber);
		for (const extension of extensions) if (same(extension.name, name) && !same(extension.publisher, OURS)) publishers.add(extension.publisher);
		seen += extensions.length;
		if (seen >= total) return [...publishers];
		if (!extensions.length) throw new Error(`The Marketplace listed only ${seen} of ${total} results when looking up "${name}"`);
	}
}

async function main(names) {
	if (!names.length) throw new Error("There are no names to check");
	const taken = [];
	for (const name of names) {
		const publishers = await otherPublishersOf(name);
		if (publishers.length) taken.push(`  ${name}: ${publishers.join(", ")}`);
	}
	if (taken.length) throw new Error(`Other publishers already have these names on the Marketplace:\n${taken.join("\n")}`);
	console.log(`No other publisher was found with any of the ${names.length} names.`);
}

const given = process.argv.slice(2);
main(given.length ? given : fs.readFileSync(PUBLISH_ORDER, "utf8").split("\n").filter(Boolean)).catch((err) => {
	console.error(`${err.message}\nNothing should be published until this check passes.`);
	process.exitCode = 1;
});
