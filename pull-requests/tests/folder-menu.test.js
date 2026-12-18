// Checks the right-click menu of a folder in the Files view: which entries
// each folder offers, its links, and the zip of it as the pull request's head
// has it, made by real git in a repository of its own.
const { execFile, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "folder-menu."));
const home = path.join(root, "home");
const downloads = path.join(home, "Downloads");
const shop = path.join(root, "shop");
fs.mkdirSync(downloads, { recursive: true });
process.env.HOME = home;
process.env.TMPDIR = path.join(root, "tmp");
fs.mkdirSync(process.env.TMPDIR);

const git = (...args) => execFileSync("git", ["-C", shop, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (name, text) => {
	fs.mkdirSync(path.dirname(path.join(shop, name)), { recursive: true });
	fs.writeFileSync(path.join(shop, name), text);
};
fs.mkdirSync(shop);
git("init", "--quiet");
write("app/lib/a.txt", "committed\n");
write("app/lib/deep/b.txt", "b\n");
write("other/c.txt", "c\n");
write("away/d.txt", "d\n");
git("add", "--all");
git("commit", "--quiet", "--message", "one");
const headOid = git("rev-parse", "HEAD");
write("app/lib/a.txt", "not committed\n");
write("app/lib/secret.env", "x\n");
fs.rmSync(path.join(shop, "away"), { recursive: true });

const fake = fakeVscode({ folders: [shop] });
load(path.join(__dirname, ".."), fake.vscode);
const { ThisPullRequest, fileTree } = require("../this-pull-request");

const file = (name, change = "MODIFIED") => ({ path: name, change });
const run = (command, args) => new Promise((resolve) => execFile(command, args, (err, out, stderr) => resolve({ err: err && (stderr.trim() || err.message), out })));
const owner = { dir: shop, repo: "owner/shop", shown: { number: 7, branch: "fix/one" } };
const view = new ThisPullRequest(fakeContext({ globalState: {}, globalStorage: path.join(root, "storage") }), owner, run);
view.detail = { number: 7, headOid, baseOid: headOid, files: [file("app/lib/a.txt"), file("away/d.txt"), file("gone/e.txt", "DELETED"), file("other/c.txt")] };
const rows = fileTree(view.detail.files);
const row = (name) => rows.find((r) => r.name === name);
const entries = (extension) => require(`../../${extension}/package.json`).contributes.menus["view/item/context"];
const offered = (name) =>
	[...entries("pull-requests"), ...entries("open-project")]
		.filter((m) => {
			const rx = m.when.match(/viewItem =~ \/(.+?)\/( |$)/);
			return rx && m.when.includes("pullRequests.files") && new RegExp(rx[1]).test(view.fileItem(row(name)).contextValue || "");
		})
		.map((m) => m.command.split(".")[1]);
const zips = () => fs.readdirSync(downloads).sort();
const unzip = (...args) => execFileSync("unzip", args, { encoding: "utf8" });

(async () => {
	const links = ["openFolderOnGitHub", "copyGitHubFolderLink", "exportFolderZip"];
	const reveal = ["revealPullRequestFileInOS", "revealPullRequestFileInExplorer"];
	const copy = ["copyPullRequestFilePath", "copyPullRequestFileRelativePath"];
	check("a folder in the worktree, one row for app and lib, offers everything", offered("app/lib"), [...links, ...reveal, ...copy]);
	check("one only in the pull request's head can't be revealed", offered("away"), [...links, ...copy]);
	check("one the pull request deletes whole only has its path to copy", offered("gone"), copy);
	fs.mkdirSync(path.join(shop, "gone"));
	fs.writeFileSync(path.join(shop, "gone", "ignored.log"), "x\n");
	check("one it deletes that is still on disk, holding ignored files, can be revealed but has no link or zip", offered("gone"), [...reveal, ...copy]);
	fs.rmSync(path.join(shop, "gone"), { recursive: true });
	if (!view.exportFolderZip) {
		check("Export Folder as Zip is there", false, true);
		return check.done();
	}

	await view.copyGitHubFolderLink(row("app/lib"));
	check("Copy Link is the folder on the pull request's branch", fake.clipboardText, "https://github.com/owner/shop/tree/fix/one/app/lib");

	await Promise.all([view.exportFolderZip(row("app/lib")), view.exportFolderZip(row("app/lib"))]);
	check("asked twice, one zip is saved, named after the folder", zips(), ["lib.zip"]);
	const zip = path.join(downloads, "lib.zip");
	const names = unzip("-Z1", zip).trim().split("\n").filter((n) => !n.endsWith("/")).sort();
	check("it holds the folder as committed, without files that aren't committed", names, ["lib/a.txt", "lib/deep/b.txt"]);
	check("and the committed text, not the worktree's", unzip("-p", zip, "lib/a.txt"), "committed\n");
	check("no work files are left", fs.readdirSync(process.env.TMPDIR), []);

	await view.exportFolderZip(row("app/lib"));
	check("asked again later, it's saved beside the first", zips(), ["lib (1).zip", "lib.zip"]);

	view.detail = { ...view.detail, headOid: "d".repeat(40) };
	await view.exportFolderZip(row("other"));
	check("a head that can't be fetched says so and leaves no zip", [zips().length, fake.messages.at(-1).text], [2, "Export Folder as Zip failed: ddddddd, the pull request's last commit, couldn't be fetched."]);
	view.detail = { ...view.detail, headOid };
	await view.exportFolderZip({ kind: "folder", name: "gone", path: "gone" });
	check("a folder the head doesn't have says so and leaves no zip", [zips().length, fake.messages.at(-1).text], [2, "Export Folder as Zip failed: gone isn't in the pull request's last commit."]);
	await view.exportFolderZip(row("other"));
	check("a failed export doesn't stop the next", zips().includes("other.zip"), true);

	git("config", "filter.fake.smudge", "sed s/pointer/content/");
	git("config", "filter.fake.clean", "cat");
	write(".gitattributes", "*.big filter=fake\nskip.txt export-ignore\n");
	for (const [name, text] of [["a.big", "pointer\n"], ["skip.txt", "x\n"], ["deep/c.txt", "c\n"]]) write(`pics [v1] *é/${name}`, text);
	git("add", "--all");
	git("commit", "--quiet", "--message", "two");
	view.detail = { ...view.detail, headOid: git("rev-parse", "HEAD") };
	await view.exportFolderZip({ kind: "folder", name: "pics [v1] *é", path: "pics [v1] *é" });
	const pics = path.join(downloads, "pics [v1] *é.zip");
	check(
		"the repository's .gitattributes count: export-ignore files are left out, whatever the folder's name",
		fs.existsSync(pics) && unzip("-Z1", pics).split("\n").filter((n) => n && !n.endsWith("/")).map((n) => n.slice(n.indexOf("/") + 1)).sort(),
		["a.big", "deep/c.txt"],
	);
	check("and a file kept as a pointer, as by Git LFS, has its content", fs.existsSync(pics) && unzip("-p", pics, "*a.big"), "content\n");
	check("no work files are left by it", fs.readdirSync(process.env.TMPDIR), []);

	owner.viewing = { number: 7 };
	fake.clipboardText = "";
	await view.copyGitHubFolderLink(row("app/lib"));
	check("a merged pull request's folder has no branch to link to", fake.clipboardText, "");
	await settle(10);
	fs.rmSync(root, { recursive: true, force: true });
	check.done();
})();
