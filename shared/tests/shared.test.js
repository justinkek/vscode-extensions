// The extensions' shared git and GitHub helpers, on a real git repository in
// a temporary folder
const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { git, gitOk, parseWorktrees, worktrees } = require("../git");
const github = require("../github");
const { withToolDirs, addToolDirs } = require("../tool-path");

let failed = 0;
async function check(name, body) {
	try {
		await body();
		console.log(`PASS ${name}`);
	} catch (err) {
		failed++;
		console.log(`FAIL ${name}\n${err.stack}`);
	}
}

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shared.")));
const repo = path.join(root, "repo");
const env = { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com", GIT_CONFIG_NOSYSTEM: "1", HOME: root };
const run = (...args) => childProcess.execFileSync("git", ["-C", repo, ...args], { env, stdio: "ignore" });
fs.mkdirSync(repo);
run("init", "-q", "-b", "main");
run("commit", "-q", "--allow-empty", "-m", "first");
run("worktree", "add", "-q", "-b", "feature", path.join(root, "feature"));
run("worktree", "add", "-q", "--detach", path.join(root, "detached"));

(async () => {
	await check("the comment box script brings Write and Preview, Attach File… and Suggest Change only to the boxes asked for", async () => {
		const { commentBoxScript, WRITE_TABS, PREVIEW, ATTACH_BUTTON, SUGGEST_BUTTON } = require("../comment-box");
		const plain = commentBoxScript("textarea");
		const tooled = commentBoxScript("textarea", "#text");
		assert.strictEqual(/function showTab|function attachFile|function insertSuggestion/.test(plain), false);
		assert.deepStrictEqual(["function showTab", "function attachFile", "function insertSuggestion", 'const uploadBoxes = "#text"'].map((s) => tooled.includes(s)), [true, true, true, true]);
		new Function(tooled);
		assert.deepStrictEqual([WRITE_TABS.includes(">Write<"), WRITE_TABS.includes(">Preview<"), PREVIEW.includes('class="preview"'), ATTACH_BUTTON.includes("Attach File…"), SUGGEST_BUTTON.includes("Suggest Change")], [true, true, true, true, true]);
	});
	await check("git resolves trimmed output", async () => {
		assert.strictEqual(await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]), "main");
	});
	await check("git keeps the output whole with trim false", async () => {
		assert.strictEqual(await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"], { trim: false }), "main\n");
	});
	await check("git rejects with git's message", async () => {
		await assert.rejects(git(repo, ["rev-parse", "--verify", "no-such-ref"]), /no-such-ref|Needed a single revision/);
	});
	await check("git with quiet resolves an empty string on failure", async () => {
		assert.strictEqual(await git(repo, ["rev-parse", "--verify", "no-such-ref"], { quiet: true }), "");
	});
	await check("git passes extra environment variables", async () => {
		assert.strictEqual(await git(repo, ["var", "GIT_AUTHOR_IDENT"], { env: { GIT_AUTHOR_NAME: "Other", GIT_AUTHOR_DATE: "@0 +0000" } }).then((out) => out.split(" <")[0]), "Other");
	});
	await check("gitOk says whether git succeeded", async () => {
		assert.strictEqual(await gitOk(repo, ["rev-parse", "HEAD"]), true);
		assert.strictEqual(await gitOk(repo, ["rev-parse", "--verify", "no-such-ref"]), false);
	});
	await check("worktrees lists each worktree with its branch", async () => {
		assert.deepStrictEqual(await worktrees(repo), [
			{ dir: repo, branch: "main" },
			{ dir: path.join(root, "detached"), branch: undefined },
			{ dir: path.join(root, "feature"), branch: "feature" },
		]);
	});
	await check("worktrees is empty outside a repository", async () => {
		assert.deepStrictEqual(await worktrees(root), []);
	});
	await check("parseWorktrees reads nothing from empty output", () => {
		assert.deepStrictEqual(parseWorktrees(""), []);
	});
	await check("parseRemote reads ssh and https addresses", () => {
		assert.deepStrictEqual(github.parseRemote("git@github.com:Owner/Repo.git\n"), { owner: "Owner", repo: "Repo" });
		assert.deepStrictEqual(github.parseRemote("https://github.com/owner/repo"), { owner: "owner", repo: "repo" });
		assert.deepStrictEqual(github.parseRemote("https://github.com/owner/repo.git/"), { owner: "owner", repo: "repo" });
	});
	await check("parseRemote is undefined off GitHub", () => {
		assert.strictEqual(github.parseRemote("git@gitlab.com:owner/repo.git"), undefined);
		assert.strictEqual(github.parseRemote(""), undefined);
		assert.strictEqual(github.parseRemote(undefined), undefined);
	});
	await check("the addresses are built from either form of repository", () => {
		const repoObject = { owner: "o", repo: "r" };
		assert.strictEqual(github.repoUrl("o/r"), "https://github.com/o/r");
		assert.strictEqual(github.commitUrl(repoObject, "abc"), "https://github.com/o/r/commit/abc");
		assert.strictEqual(github.pullUrl("o/r", 7), "https://github.com/o/r/pull/7");
		assert.strictEqual(github.fileUrl(repoObject, "main", "docs/a.md"), "https://github.com/o/r/blob/main/docs/a.md");
		assert.strictEqual(github.fileUrl(repoObject, "fix/one", "docs/c# 100%?.md"), "https://github.com/o/r/blob/fix/one/docs/c%23%20100%25%3F.md");
	});
	await check("a PATH without Homebrew's folders gets them at the end", () => {
		assert.strictEqual(withToolDirs("/usr/bin:/bin"), "/usr/bin:/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin");
	});
	await check("a PATH that has them keeps its own order", () => {
		assert.strictEqual(withToolDirs("/opt/homebrew/bin:/usr/bin:/usr/local/bin"), "/opt/homebrew/bin:/usr/bin:/usr/local/bin:/opt/homebrew/sbin");
	});
	await check("an empty PATH gets just them", () => {
		assert.strictEqual(withToolDirs(undefined), "/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin");
	});
	await check("adding them twice changes nothing the second time", () => {
		const env = { PATH: "/usr/bin" };
		addToolDirs(env);
		const once = env.PATH;
		addToolDirs(env);
		assert.strictEqual(env.PATH, once);
	});
	await check("on Windows, whose PATH is split by semicolons, PATH is left as it is", () => {
		const env = { PATH: "C:\\Windows;C:\\Tools" };
		addToolDirs(env, "win32");
		assert.strictEqual(env.PATH, "C:\\Windows;C:\\Tools");
	});
	await check("Pull Requests takes nothing from Markdown Diff's own folder", () => {
		const dir = path.join(__dirname, "..", "..", "pull-requests");
		const reach = fs.readdirSync(dir).filter((name) => name.endsWith(".js") && /require(?:\.resolve)?\("\.\.\/markdown-diff\//.test(fs.readFileSync(path.join(dir, name), "utf8")));
		assert.deepStrictEqual(reach, []);
	});
	fs.rmSync(root, { recursive: true, force: true });
	process.exit(failed ? 1 : 0);
})();
