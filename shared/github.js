// GitHub web addresses for the extensions, from origin's address or a
// repository named "owner/repo" or { owner, repo }

// origin's address as { owner, repo }, or undefined when it isn't on GitHub
function parseRemote(remote) {
	const match = String(remote || "")
		.trim()
		.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
	return match ? { owner: match[1], repo: match[2] } : undefined;
}

const slug = (repo) => (typeof repo === "string" ? repo : `${repo.owner}/${repo.repo}`);
const repoUrl = (repo) => `https://github.com/${slug(repo)}`;
const commitUrl = (repo, sha) => `${repoUrl(repo)}/commit/${sha}`;
const pullUrl = (repo, number) => `${repoUrl(repo)}/pull/${number}`;
// A # or ? in a name would otherwise end the path
const encoded = (p) => p.split("/").map(encodeURIComponent).join("/");
const fileUrl = (repo, ref, file) => `${repoUrl(repo)}/blob/${encoded(ref)}/${encoded(file)}`;

module.exports = { parseRemote, slug, repoUrl, commitUrl, pullUrl, fileUrl };
