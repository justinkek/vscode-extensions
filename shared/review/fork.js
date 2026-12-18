const { exec } = require("../gh");

// Where the branch left its pull request's base, as the This Pull Request
// side bar takes it for its diffs: from the base commit GitHub has, else
// from origin's copy of the base, else GitHub's commit itself when this clone has it,
// for a branch sharing no commit with either once its base was rewritten
async function forkOf(root, info) {
	for (const ref of [info.baseOid, `origin/${info.base}`]) {
		if (!ref) continue;
		const fork = await exec("git", ["merge-base", ref, "HEAD"], root).then((out) => out.trim(), () => "");
		if (fork) return fork;
	}
	const here = info.baseOid && (await exec("git", ["cat-file", "-e", `${info.baseOid}^{commit}`], root).then(() => true, () => false));
	if (here) return info.baseOid;
	throw new Error(`no commit where the branch left ${info.base}`);
}

module.exports = { forkOf };
