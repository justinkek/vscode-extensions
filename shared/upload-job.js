// A file uploaded to GitHub as a background job (background-jobs.js), and what
// every job that asks GitHub shares
const path = require("path");
const { ghExec } = require("./gh");
const { useLimitStore } = require("./github-limit");
const { uploadHere } = require("./upload");

const limits = (dir) => useLimitStore({ globalStorageUri: { fsPath: path.join(dir, "..", "..") } });
const runIn = (folder) => Object.assign((args) => ghExec(args, folder), { folder });

// A send stopped midway may or may not have gone through
const unsure = async () => "It may have reached GitHub, so check there before sending it again.";

async function upload({ folder, owner, repo, name, type }, { dir, secret, file }) {
	limits(dir);
	return uploadHere(runIn(folder), { owner, repo }, { name, type, bytes: file("data"), token: secret });
}
upload.unseen = (markdown, { name }) => ({ text: `${name} uploaded after its window had gone.`, copy: markdown });

module.exports = { limits, runIn, unsure, upload };
