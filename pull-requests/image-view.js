// An image file's change drawn as GitHub draws it: an added one its new image,
// a deleted one its old image, and a changed one both side by side, the old
// outlined red and the new green, each with its size in pixels and bytes.
// Both sides are read from git, or the new one from the worktree, as the
// file's diff would read them. An SVG is drawn as an image too, from a data
// URI, so nothing in it runs, with Show Text Diff for its text.
const { TIP_CSS, TIP_SCRIPT } = require("../shared/tooltip");

const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", ico: "image/x-icon", avif: "image/avif", svg: "image/svg+xml" };
// A side bigger than this isn't loaded into the page
const MAX_BYTES = 20 * 1024 * 1024;

const extension = (file) => (/\.([^./]+)$/.exec(file) || [])[1];
const typeOf = (file) => IMAGE_TYPES[(extension(file) || "").toLowerCase()];
const isImage = (file) => !!typeOf(file);
const isSvg = (file) => typeOf(file) === "image/svg+xml";

function sizeText(bytes) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// git's output as bytes, from execFile asked for a buffer
function gitBytes(execFile, dir, args) {
	return new Promise((resolve) =>
		execFile("git", ["-C", dir, ...args], { encoding: "buffer", maxBuffer: MAX_BYTES + 1024 * 1024 }, (err, out) => {
			if (err) return resolve(undefined);
			resolve(Buffer.isBuffer(out) ? out : Buffer.from(String(out || ""), "latin1"));
		}),
	);
}

// A file kept in Git LFS, as git has it: a pointer naming its size
const POINTER = "version https://git-lfs.github.com/spec/";
const pointerSize = (data) => {
	if (!data || data.length > 1024 || !data.subarray(0, POINTER.length).equals(Buffer.from(POINTER))) return undefined;
	return Number((/^size (\d+)$/m.exec(data.toString("utf8")) || [])[1]) || 0;
};

// One side: { bytes, data } with the file's bytes, { bytes, large } when it's
// past MAX_BYTES, { bytes, lfs } for one in Git LFS not downloaded here, or
// { missing } when git or the worktree hasn't it.
// source: { dir, ref, file } read from git, or { uri } from the worktree
// through VS Code's file system
async function readSide(source, { execFile, files }) {
	if (!source) return undefined;
	if (source.uri) {
		try {
			const { size } = await files.stat(source.uri);
			if (size > MAX_BYTES) return { bytes: size, large: true };
			const data = Buffer.from(await files.readFile(source.uri));
			const kept = pointerSize(data);
			return kept === undefined ? { bytes: data.length, data } : { bytes: kept, lfs: true };
		} catch {
			return { missing: true };
		}
	}
	const spec = `${source.ref}:${source.file}`;
	const size = await gitBytes(execFile, source.dir, ["cat-file", "-s", spec]);
	const bytes = size ? Number(size.toString("utf8").trim()) : NaN;
	if (bytes > MAX_BYTES) return { bytes, large: true };
	const data = await gitBytes(execFile, source.dir, ["show", spec]);
	if (!data) return { missing: true };
	const kept = pointerSize(data);
	if (kept > MAX_BYTES) return { bytes: kept, large: true };
	if (kept !== undefined) {
		// Git LFS's own filter gives the file itself
		const file = await gitBytes(execFile, source.dir, ["cat-file", "--filters", spec]);
		return file && pointerSize(file) === undefined ? { bytes: file.length, data: file } : { bytes: kept, lfs: true };
	}
	return { bytes: data.length, data };
}

// One side's box: the image with its size, or why it isn't shown
function sideHtml(side, which, file) {
	const label = which === "old" ? "Deleted" : "Added";
	if (!side) return "";
	let body;
	if (side.missing) body = `<p class="note">This version isn't in this worktree's git.</p>`;
	else if (side.lfs) body = `<p class="note">Kept in Git LFS, and not downloaded here.</p>`;
	else if (side.large) body = `<p class="note">${escape(sizeText(side.bytes))} is too large to show here. Open the file to see it.</p>`;
	else body = `<img alt="${escape(`${label} version of ${file}`)}" src="data:${typeOf(file)};base64,${side.data.toString("base64")}">`;
	const size = side.missing ? "" : `<span class="dimensions"></span><span class="bytes">${escape(sizeText(side.bytes))}</span>`;
	return `<figure class="side ${which}"><figcaption><span class="label">${label}</span>${size}</figcaption><div class="frame">${body}</div></figure>`;
}

// The page: the file's path, its sides, Show Text Diff for an SVG, and Open
// File when there is one to open
function imageHtml({ file, change, left, right, nonce, canOpen = change !== "DELETED" }) {
	const sides = change === "ADDED" ? [sideHtml(right, "new", file)] : change === "DELETED" ? [sideHtml(left, "old", file)] : [sideHtml(left, "old", file), sideHtml(right, "new", file)];
	const text = isSvg(file) ? `<button id="text" data-tip="Open this SVG's text as a diff">Show Text Diff</button>` : "";
	const open = !canOpen ? "" : `<button id="open" data-tip="Open the image in VS Code's image preview">Open File</button>`;
	return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); padding: 16px 24px; }
header { display: flex; align-items: center; gap: 8px; margin-bottom: 16px; }
h2 { font-size: 14px; font-weight: 600; margin: 0; flex: 1; overflow-wrap: anywhere; }
button { font: inherit; padding: 4px 12px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 2px; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); cursor: pointer; }
button:hover { background: var(--vscode-button-secondaryHoverBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
.sides { display: flex; flex-wrap: wrap; gap: 24px; justify-content: center; }
.side { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 8px; min-width: 0; flex: 1 1 0; max-width: 100%; }
figcaption { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 12px; font-size: 12px; color: var(--vscode-descriptionForeground); }
figcaption span { white-space: nowrap; }
.label { font-weight: 600; }
.old .label { color: var(--vscode-gitDecoration-deletedResourceForeground, #f85149); }
.new .label { color: var(--vscode-gitDecoration-addedResourceForeground, #3fb950); }
.frame { padding: 2px; max-width: 100%; box-sizing: border-box; background-color: #fff; background-image: linear-gradient(45deg, #ddd 25%, transparent 25%), linear-gradient(-45deg, #ddd 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #ddd 75%), linear-gradient(-45deg, transparent 75%, #ddd 75%); background-size: 16px 16px; background-position: 0 0, 0 8px, 8px -8px, -8px 0; }
.old .frame { outline: 2px solid var(--vscode-gitDecoration-deletedResourceForeground, #f85149); }
.new .frame { outline: 2px solid var(--vscode-gitDecoration-addedResourceForeground, #3fb950); }
.frame img { display: block; max-width: 100%; height: auto; }
.note { margin: 12px; color: #333; }
${TIP_CSS}
</style></head>
<body><header><h2>${escape(file)}</h2>${text}${open}</header><div class="sides">${sides.join("")}</div>
<script nonce="${nonce}">(() => {
	const vscode = acquireVsCodeApi();
	for (const img of document.querySelectorAll("img")) {
		const shown = () => {
			const box = img.closest(".side").querySelector(".dimensions");
			if (box && img.naturalWidth) box.textContent = img.naturalWidth + " × " + img.naturalHeight + " px";
		};
		const broken = () => {
			const note = document.createElement("p");
			note.className = "note";
			note.textContent = "This version can't be drawn as an image.";
			img.replaceWith(note);
		};
		if (!img.complete) {
			img.addEventListener("load", shown);
			img.addEventListener("error", broken);
		} else if (img.naturalWidth) shown();
		else broken();
	}
	for (const id of ["text", "open"]) {
		const button = document.getElementById(id);
		if (button) button.addEventListener("click", () => vscode.postMessage({ type: id }));
	}
})();</script><script nonce="${nonce}">${TIP_SCRIPT}</script></body></html>`;
}

module.exports = { isImage, isSvg, typeOf, readSide, imageHtml, sizeText, pointerSize, MAX_BYTES };
