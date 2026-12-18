// Checks that a picture attached to a comment, uploaded in a process of its
// own, shows in this window's previews: gh and fetch are stand-ins
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
delete globalThis[Symbol.for("dotfiles.shared.jobsInline")];
const { Jobs } = require("../../shared/background-jobs");
const { sendsOf } = require("../../shared/review/sends");
const { ghExec } = require("../../shared/gh");
const { withUploadedMarkdownImages } = require("../../shared/upload");

const check = checker();
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sends-attach.")));
fs.mkdirSync(path.join(home, "bin"));
fs.writeFileSync(
	path.join(home, "bin", "gh"),
	`#!/usr/bin/env node
process.stdout.write(process.argv.includes("--jq") ? "42" : JSON.stringify({ data: { addPullRequestReviewThreadReply: { comment: { id: "C2" } } } }));
`,
	{ mode: 0o755 },
);
const stub = path.join(home, "fetch.js");
fs.writeFileSync(
	stub,
	`globalThis.fetch = async () => ({ ok: true, status: 201, json: async () => ({ form: {}, asset: { name: "cart.png", href: "https://github.com/user-attachments/assets/1" }, upload_url: "https://uploads.test", asset_upload_url: "/done" }) });
`,
);
Object.assign(process.env, { PATH: `${path.join(home, "bin")}:${process.env.PATH}`, NODE_OPTIONS: `--require ${stub}` });

(async () => {
	const run = Object.assign((args) => ghExec(args, home), { folder: home });
	const sends = sendsOf(new Jobs(path.join(home, "storage", "ext", "jobs")));
	const bytes = Buffer.from("picture");
	const attach = { name: "cart.png", type: "image/png", bytes, repo: { owner: "acme", repo: "shop" }, token: async () => "sekret-token-123" };
	await sends.reply(run, { id: "PR9" }, { pr: { owner: "acme", repo: "shop", number: 9 }, thread: "T1", body: "Look", attach });
	check(
		"an attached picture is kept for the window's previews",
		fs.readFileSync(new URL(withUploadedMarkdownImages("![cart.png](https://github.com/user-attachments/assets/1)").match(/\((.+)\)$/)[1]), "utf8"),
		"picture",
	);
	const file = { name: "cart.png", type: "image/png", bytes, token: "sekret-token-123" };
	const markdown = "![cart.png](https://github.com/user-attachments/assets/1)";
	check("a file is uploaded by shared/upload-job.js in a process of its own", await sends.upload(run, { owner: "acme", repo: "shop" }, file), markdown);
	const old = await new Jobs(path.join(home, "storage", "ext", "jobs")).run({
		module: require.resolve("../send-job"),
		job: "upload",
		params: { folder: home, owner: "acme", repo: "shop", name: file.name, type: file.type },
		lane: "upload:old",
		repo: home,
		label: "Uploading cart.png",
		files: { data: bytes },
		secret: file.token,
		brief: true,
		poll: 5,
	});
	check("a window that loaded its code before the move still uploads", old, markdown);
	fs.rmSync(home, { recursive: true, force: true });
	check.done();
})();
