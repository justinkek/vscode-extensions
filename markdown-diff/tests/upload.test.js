// Checks that a file pasted into a comment is uploaded as github.com uploads
// it: GitHub gives a place, the file goes there, GitHub is told, and the
// comment gets the file's link
const { uploadFile } = require("../../shared/upload");
const { checker } = require("../../test-support/fake-vscode");
const check = checker();

(async () => {
	const calls = [];
	const answers = [
		{ ok: true, status: 201, json: async () => ({ form: { key: "k1" }, upload_url: "https://storage.example/up", asset_upload_url: "/upload/assets/9", asset: { name: "shot.png", href: "https://github.com/user-attachments/assets/abc" } }) },
		{ ok: true, status: 204 },
		{ ok: true, status: 200 },
	];
	const fetch = async (url, options) => {
		calls.push([String(url), options.method, options.body instanceof FormData ? [...options.body.keys()] : options.body && JSON.parse(options.body)]);
		return answers.shift();
	};
	const markdown = await uploadFile({ token: "t", repositoryId: 42, name: "shot.png", type: "image/png", bytes: Buffer.from("png") }, fetch);
	check("an image comes back as an image link to GitHub's copy", markdown, "![shot.png](https://github.com/user-attachments/assets/abc)");
	check("GitHub is asked for a place, the file goes there, and GitHub is told", calls, [
		["https://api.github.com/mobile/upload/policy", "POST", { name: "shot.png", size: 3, content_type: "image/png", repository_id: 42 }],
		["https://storage.example/up", "POST", ["key", "file"]],
		["https://api.github.com/upload/assets/9", "PUT", undefined],
	]);
	const refused = await uploadFile({ token: "t", repositoryId: 42, name: "a.png", type: "image/png", bytes: Buffer.from("x") }, async () => ({ ok: false, status: 403 })).catch((e) => e.message);
	check("a refusal says so", refused, "GitHub gave no place to upload a.png (403)");
	const { withUploadedImages, withUploadedMarkdownImages } = require("../../shared/upload");
	const kept = `data:image/png;base64,${Buffer.from("png").toString("base64")}`;
	check(
		"an uploaded image shows in a rendered preview from the copy kept when it was uploaded, and any other image is left as it is",
		withUploadedImages('<p><img src="https://github.com/user-attachments/assets/abc" alt="shot.png"><img src="https://github.com/user-attachments/assets/other"></p>'),
		`<p><img src="${kept}" alt="shot.png"><img src="https://github.com/user-attachments/assets/other"></p>`,
	);
	const fs = require("fs");
	const inMarkdown = withUploadedMarkdownImages("sorted ![shot.png](https://github.com/user-attachments/assets/abc) and [notes](https://github.com/user-attachments/assets/abc)");
	const [, linked] = inMarkdown.match(/^sorted !\[shot\.png\]\((file:[^)\s]+\.png)\) and \[notes\]\(https:\/\/github\.com\/user-attachments\/assets\/abc\)$/) || [];
	check("an uploaded image in Markdown links to a file of the copy kept when it was uploaded", linked && fs.readFileSync(new URL(linked), "utf8"), "png");
	check("a file only its owner can read, for a private image", linked && (fs.statSync(new URL(linked)).mode & 0o777).toString(8), "600");
	const { keepUploaded } = require("../../shared/upload");
	keepUploaded("![big.png](https://github.com/user-attachments/assets/big)", "image/png", Buffer.alloc(400 * 1024, 1));
	const long = withUploadedMarkdownImages("![big.png](https://github.com/user-attachments/assets/big)");
	check("a large screenshot's preview stays under the 100,000 characters VS Code cuts a comment's Markdown at", long.length < 1000, true);
	const big = long.match(/\((file:[^)]+)\)/);
	if (big) fs.rmSync(new URL(big[1]));
	check("a file cleared from the temporary folder is written again", withUploadedMarkdownImages("![big.png](https://github.com/user-attachments/assets/big)") === long && !!big && fs.existsSync(new URL(big[1])), true);
	for (const n of [1, 2]) keepUploaded(`![${n}.png](https://github.com/user-attachments/assets/fill${n})`, "image/png", Buffer.alloc(25 * 1024 * 1024));
	check("and goes when the copy does, past 50 MB kept", !!big && fs.existsSync(new URL(big[1])), false);
	const left = require("child_process").execFileSync(process.execPath, [
		"-e",
		`const u = require(${JSON.stringify(require.resolve("../../shared/upload"))});
		u.keepUploaded("![a.png](https://github.com/user-attachments/assets/a)", "image/png", Buffer.from("a"));
		process.stdout.write(u.withUploadedMarkdownImages("![a.png](https://github.com/user-attachments/assets/a)"));`,
	]);
	const gone = String(left).match(/\((file:[^)]+)\)/);
	check("a process writes one, and leaves none once it ends", [!!gone, !!gone && fs.existsSync(new URL(gone[1]))], [true, false]);
	const pdf = [
		{ ok: true, status: 201, json: async () => ({ form: {}, upload_url: "https://storage.example/up", asset_upload_url: "/upload/assets/2", asset: { name: "a.pdf", href: "https://github.com/user-attachments/files/2/a.pdf" } }) },
		{ ok: true, status: 204 },
		{ ok: true, status: 200 },
	];
	await uploadFile({ token: "t", repositoryId: 42, name: "a.pdf", type: "application/pdf", bytes: Buffer.from("pdf") }, async () => pdf.shift());
	check("a file that isn't an image isn't kept", withUploadedMarkdownImages("![a](https://github.com/user-attachments/files/2/a.pdf)"), "![a](https://github.com/user-attachments/files/2/a.pdf)");
	const { signedImages } = require("../../shared/review/comments");
	check(
		"an uploaded image shows from GitHub's signed address",
		signedImages(
			'<p><img src="https://github.com/user-attachments/assets/abc" alt="shot.png"></p>',
			'<p><a href="x"><img src="https://private-user-images.githubusercontent.com/1/2-abc.png?jwt=a&amp;b" alt="shot.png"></a></p>',
		),
		'<p><img src="https://private-user-images.githubusercontent.com/1/2-abc.png?jwt=a&amp;b" alt="shot.png"></p>',
	);
	check.done();
})();
