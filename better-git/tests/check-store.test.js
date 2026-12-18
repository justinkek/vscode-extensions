// The file of finished commit checks: what loads, the cap, the age limit and
// the empty file deleted
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
const { CheckStore, read, MAX, MAX_AGE_MS } = require("../check-store");

const check = checker();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-store."));
const file = path.join(dir, "nested", "commit-checks.json");
const repo = { owner: "example", repo: "project" };
const done = { state: "success", passed: 1, total: 1, final: true };
const now = Date.now();

{
	const store = new CheckStore(file);
	store.save(repo, { a1: done, p1: { state: "pending", final: false } }, now);
	const again = new CheckStore(file);
	check("a finished answer saved is there when the page opens again", again.get(repo, "a1", now + 1000), done);
	check("a pending answer is never saved", again.get(repo, "p1", now + 1000), undefined);
	check("another repository's commit of the same sha isn't the same entry", again.get({ owner: "other", repo: "project" }, "a1", now), undefined);
}
{
	const store = new CheckStore(file);
	check("an answer older than a day is dropped and asked again", store.get(repo, "a1", now + MAX_AGE_MS), undefined);
	store.save(repo, { b1: done }, now + MAX_AGE_MS);
	check("and leaves the file on the next write", Object.keys(read(file, now + MAX_AGE_MS)), ["example/project b1"]);
}
{
	fs.rmSync(file, { force: true });
	const store = new CheckStore(file);
	const many = {};
	for (let i = 0; i < MAX + 10; i++) many[`s${i}`] = done;
	store.save(repo, many, now);
	store.save(repo, { newest: done }, now + 1);
	const kept = read(file, now + 2);
	check(`at most ${MAX} answers are kept, the most recently saved`, [Object.keys(kept).length, "example/project newest" in kept], [MAX, true]);
	console.log(`  ${MAX} answers take ${fs.statSync(file).size} bytes`);
}
{
	const store = new CheckStore(file);
	store.tidy(now + MAX_AGE_MS + 10);
	check("a file left with nothing young enough is deleted as the extension starts", fs.existsSync(file), false);
}
{
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, "{ not json");
	const store = new CheckStore(file);
	check("a file that can't be read counts as empty", store.get(repo, "a1", now), undefined);
	store.save(repo, { c1: done }, now);
	check("and is replaced on the next write", Object.keys(read(file, now)), ["example/project c1"]);
	check("the write leaves no temporary file behind", fs.readdirSync(path.dirname(file)), ["commit-checks.json"]);
}

fs.rmSync(dir, { recursive: true, force: true });
check.done();
