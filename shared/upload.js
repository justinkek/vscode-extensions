// A file pasted or dropped into a comment, uploaded as github.com uploads it,
// for a Markdown link to put in the comment: GitHub is asked where to put the
// file, the file goes there, and GitHub is told it arrived. The same steps as
// the GitHub Pull Requests extension's Upload File, on an endpoint GitHub
// doesn't document. GitHub shows the file to whoever can see the repository.
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const POLL_MS = 5;
const API = "https://api.github.com";
const MAX_BYTES = 25 * 1024 * 1024;

// The images uploaded since VS Code started, by GitHub's link to each, kept
// so a comment's Preview can show them before GitHub has a signed address:
// a GitHub image link opens only when signed in to GitHub, which a preview
// isn't. The oldest go once they pass 50 MB together.
const KEPT_BYTES = 50 * 1024 * 1024;
const STORE = Symbol.for("dotfiles.shared.uploadedImages");
const kept = (globalThis[STORE] = globalThis[STORE] || { uploaded: new Map(), folder: undefined });
const { uploaded } = kept;
function keep(href, type, bytes) {
	if (!/^image\/(png|jpeg|gif|webp)$/.test(type) || bytes.length > KEPT_BYTES) return;
	drop(href);
	uploaded.set(href, { type, bytes, size: bytes.length });
	let total = [...uploaded.values()].reduce((sum, image) => sum + image.size, 0);
	for (const [key, image] of uploaded) {
		if (total <= KEPT_BYTES) break;
		drop(key);
		total -= image.size;
	}
}
function drop(href) {
	const { file } = uploaded.get(href) || {};
	uploaded.delete(href);
	if (file) fs.rmSync(file, { force: true });
}

const dataUrl = ({ type, bytes }) => `data:${type};base64,${bytes.toString("base64")}`;

// A kept image's file, written the first time a preview shows it: VS Code
// cuts a comment's Markdown at 100,000 characters, which the bytes of an
// image over about 75 KB go past. The files go when the process ends.
function fileUrl(href, image) {
	try {
		if (!image.file || !fs.existsSync(image.file)) {
			if (!kept.folder) process.once("exit", () => kept.folder && fs.rmSync(kept.folder, { recursive: true, force: true }));
			if (!kept.folder || !fs.existsSync(kept.folder)) kept.folder = fs.mkdtempSync(path.join(os.tmpdir(), "comment-images-"));
			const name = crypto.createHash("sha1").update(href).digest("hex");
			const file = path.join(kept.folder, `${name}.${image.type.split("/")[1]}`);
			fs.writeFileSync(file, image.bytes, { mode: 0o600 });
			image.file = file;
		}
		return pathToFileURL(image.file).href.replace(/\(/g, "%28").replace(/\)/g, "%29");
	} catch {
		return href;
	}
}

// Rendered HTML with each image uploaded since VS Code started shown from
// the copy kept here; any other image is left as it is
const UPLOADED_IMAGE = /(<img [^>]*src=")(https:\/\/github\.com\/user-attachments\/assets\/[^"]+)"/g;
const withUploadedImages = (html) => String(html).replace(UPLOADED_IMAGE, (all, start, src) => (uploaded.has(src) ? `${start}${dataUrl(uploaded.get(src))}"` : all));

// Markdown with each image uploaded since VS Code started linked to a
// file of the copy kept here; any other image is left as it is
const UPLOADED_MARKDOWN_IMAGE = /(!\[[^\]]*\]\(\s*|<img [^>]*src=")(https:\/\/github\.com\/user-attachments\/assets\/[^)"\s]+)/g;
const withUploadedMarkdownImages = (markdown) => String(markdown).replace(UPLOADED_MARKDOWN_IMAGE, (all, start, src) => (uploaded.has(src) ? start + fileUrl(src, uploaded.get(src)) : all));

// The Markdown for the uploaded file: an image as ![name](href), anything
// else as [name](href). token is a GitHub sign-in's, repositoryId the
// repository's number, bytes a Buffer.
async function uploadFile({ token, repositoryId, name, type, bytes }, fetch = globalThis.fetch) {
	if (bytes.length > MAX_BYTES) throw new Error(`${name} is over GitHub's 25 MB limit`);
	const headers = { authorization: `Bearer ${token}`, accept: "application/json" };
	const asked = await fetch(`${API}/mobile/upload/policy`, {
		method: "POST",
		headers: { ...headers, "content-type": "application/json" },
		body: JSON.stringify({ name, size: bytes.length, content_type: type, repository_id: repositoryId }),
	});
	if (!asked.ok) throw new Error(`GitHub gave no place to upload ${name} (${asked.status})`);
	const policy = await asked.json();
	const form = new FormData();
	for (const [key, value] of Object.entries(policy.form)) form.append(key, value);
	form.append("file", new Blob([bytes], { type }), policy.asset.name);
	const sent = await fetch(policy.upload_url, { method: "POST", body: form });
	if (![200, 201, 204].includes(sent.status)) throw new Error(`Uploading ${name} failed (${sent.status})`);
	const done = await fetch(new URL(policy.asset_upload_url, API), { method: "PUT", headers });
	if (!done.ok) throw new Error(`GitHub didn't take ${name} (${done.status})`);
	keep(policy.asset.href, type, bytes);
	const label = name.replace(/([\\[\]`])/g, "\\$1");
	return type.startsWith("image/") ? `![${label}](${policy.asset.href})` : `[${label}](${policy.asset.href})`;
}

// Kept as just uploaded, when another process uploaded it
const keepUploaded = (markdown, type, bytes) => {
	const href = (String(markdown).match(/\((https:[^)]+)\)$/) || [])[1];
	if (href) keep(href, type, bytes);
};

async function uploadHere(run, { owner, repo }, file) {
	const repositoryId = Number((await run(["api", `repos/${owner}/${repo}`, "--jq", ".id"])).trim());
	return uploadFile({ ...file, repositoryId });
}

// A file's upload, in a process of its own, so a window reloading or closing
// doesn't stop it
async function uploadInBackground(jobs, { run, folder, repo, name, type, bytes, token }) {
	const here = () => uploadHere(run, { owner: repo.owner, repo: repo.repo }, { name, type, bytes, token });
	if (!jobs || !folder) return here();
	const digest = crypto.createHash("sha1").update(bytes).digest("hex");
	const markdown = await jobs.run({
		module: require.resolve("./upload-job"),
		job: "upload",
		params: { folder, owner: repo.owner, repo: repo.repo, name, type },
		lane: `upload:${digest}:${crypto.randomBytes(4).toString("hex")}`,
		repo: folder,
		label: `Uploading ${name}`,
		files: { data: bytes },
		secret: token,
		brief: true,
		inline: here,
		poll: POLL_MS,
	});
	keepUploaded(markdown, type, bytes);
	return markdown;
}

module.exports = { POLL_MS, uploadInBackground, uploadHere, uploadFile, keepUploaded, withUploadedImages, withUploadedMarkdownImages };
