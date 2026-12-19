require("../shared/tool-path").addToolDirs();
const childProcess = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");
const { followLine } = require("./follow-line");
const { Annotations, blameLines, showUri } = require("./blame");
const page = require("./commits-page");
const { CheckStore, FILE: CHECKS_FILE } = require("./check-store");
const shared = require("../shared/git");
const { at } = require("../shared/ago");
const github = require("../shared/github");
const { guardRun, useLimitStore, quiet } = require("../shared/github-limit");
const { inOverlay, revealOverlay, useOverlayStore } = require("../shared/overlay");
const { ask } = require("../shared/confirm");
const { jobsOf, watchJobs } = require("../shared/background-jobs");
const { todoText, rebase } = require("./history-jobs");

const VIEW = "betterGit.view";
// The same page in VS Code's floating overlay, from Cmd+6
const OVERLAY = "betterGit.overlay";
// What the page asks that leaves the list, which closes the overlay first
const LEAVES_LIST = new Set(["open", "openChange", "pullRequest", "browse"]);

// git in the repository, its output trimmed; a failed run rejects with git's
// own message
const git = (cwd, args, env) => shared.git(cwd, args, { env });
const gitOr = (cwd, args, fallback) => git(cwd, args).catch(() => fallback);

// Every ref with its commit, then HEAD's commit and the branch it's on: what
// changes when a commit, checkout, fetch, rebase or stash does, and stays the
// same when only a file is saved. Two git runs against a load's eighteen
const refsPrint = (root) =>
	Promise.all([gitOr(root, ["for-each-ref", "--format=%(refname) %(objectname)"], ""), gitOr(root, ["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"], "")]).then((parts) => parts.join("\n"));

// The open folders on disk, and the one holding a file, if any
const diskFolders = () => (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file");
const folderHolding = (uri) => {
	const folder = uri && uri.scheme === "file" && vscode.workspace.getWorkspaceFolder(uri);
	return folder && folder.uri.scheme === "file" ? folder : undefined;
};

// The branch the current one is compared with: origin's default branch, else
// origin/main or origin/master, else a local main or master
async function baseOf(root) {
	const head = await gitOr(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], "");
	for (const ref of [head, "origin/main", "origin/master", "main", "master"])
		if (ref && (await gitOr(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], ""))) return ref;
	return undefined;
}

// The current branch's commits that aren't on its base, newest first, each
// { sha, short, subject, author, email, coAuthors, time, parents, pushed },
// with the commit they
// start from. A branch with no base, or HEAD on the base itself, has none
async function branchCommits(root) {
	const branch = await gitOr(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], "");
	const base = await baseOf(root);
	if (!base) return { branch, base, commits: [] };
	const from = await gitOr(root, ["merge-base", base, "HEAD"], "");
	if (!from) return { branch, base, commits: [] };
	const log = await git(root, ["log", ...LOG, `${from}..HEAD`]);
	// A commit on any remote branch is pushed, whatever the upstream is
	const unpushed = new Set((await gitOr(root, ["rev-list", "HEAD", "--not", from, "--remotes"], "")).split("\n"));
	const commits = parseLog(log, unpushed);
	// Your name as git would sign a commit
	const me = (await gitOr(root, ["var", "GIT_AUTHOR_IDENT"], "")).replace(/\s*<.*$/, "");
	return { branch, base, from, commits, me };
}

const LOG_FORMAT = "--format=%H%x1f%h%x1f%s%x1f%an%x1f%at%x1f%P%x1f%ae%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1d)%x1f%D%x1f%cn%x1f%ce%x1f%ct";
// %D gives each ref in full, so a local branch, a remote one and a tag tell apart
const LOG = ["--decorate=full", LOG_FORMAT];

function parseLog(log, unpushed) {
	return log
		? log.split("\n").map((line) => {
				const [sha, short, subject, author, time, parents, email, trailers, refs, committerName, committerEmail, committed] = line.split("\x1f");
				return {
					sha,
					short,
					subject,
					author,
					email,
					coAuthors: page.coAuthors(trailers),
					committer: { name: committerName || "", email: committerEmail || "" },
					time: Number(time),
					committed: Number(committed),
					parents: parents ? parents.split(" ") : [],
					pushed: !unpushed.has(sha),
					refs: page.parseRefs(refs),
				};
			})
		: [];
}

async function localSigners(root, shas) {
	const out = await gitOr(root, ["-c", "gpg.ssh.program=ssh-keygen", "log", "--no-walk=unsorted", "--format=%H%x1f%G?%x1f%GS", ...shas, "--"], "");
	const found = {};
	for (const line of out.split("\n")) {
		const [sha, state, signer] = line.split("\x1f");
		if (sha) found[sha] = (state && state !== "N" && page.signerOf(signer)) || null;
	}
	for (const sha of shas) if (!(sha in found)) found[sha] = null;
	return found;
}

// How many commits main, or this branch and main, show before Load older commits
const PAGE = 100;
// How many pages a focused branch's newest commit is looked for under a
// search or filter
const REVEAL_PAGES = 10;

// Every commit these refs reach that no remote branch has, as a set. It is
// read whole: a count would stop in git's own order, which clock skew or a
// search can make differ from the list's, and leave a commit out
async function unpushedOf(root, refs) {
	return new Set((await gitOr(root, ["rev-list", ...refs, "--not", "--remotes"], "")).split("\n"));
}

// `limit` commits reachable from these refs after the newest `skip` of them,
// newest first with each commit after its children, and whether there are
// older ones. The `skip` newer ones come as `above`, { sha, parents, refs,
// subject } each, read without their bodies, for the graph to place its lanes by
async function graphCommits(root, refs, limit, skip = 0) {
	const [log, unpushedOut, aboveOut] = await Promise.all([
		git(root, ["log", "--date-order", `--skip=${skip}`, `--max-count=${limit + 1}`, ...LOG, ...refs, "--"]),
		unpushedOf(root, refs),
		skip ? gitOr(root, ["log", "--date-order", `--max-count=${skip}`, "--decorate=full", "--format=%H%x1f%P%x1f%D%x1f%s", ...refs, "--"], "") : "",
	]);
	const commits = parseLog(log, unpushedOut);
	const above = aboveOut
		? aboveOut.split("\n").map((line) => {
				const [sha, parents, decoration, subject] = line.split("\x1f");
				return { sha, parents: parents ? parents.split(" ") : [], refs: page.parseRefs(decoration), subject };
			})
		: [];
	return { commits: commits.slice(0, limit), more: commits.length > limit, above };
}

// How many commits the walk that joins a filtered list's commits reads
const WALK = 20000;
// With newer commits pushing HEAD, or a branch to go to, below the first
// page, the list loads a window around it: this many commits above it and
// this many from it down
const ABOVE = 50;
const BELOW = 100;
// The workspace state key of each folder's focused branch
const FOCUS_KEY = "betterGit.focus";
// How many left-out commits one click shows in their place
const REVEAL = 50;

// Every commit these refs reach, newest first as the graph lists them, each
// with its parents, at most WALK: { parents: sha to parents, order: sha to
// its place }
async function walkOf(root, refs) {
	const out = await gitOr(root, ["rev-list", "--date-order", "--parents", `--max-count=${WALK}`, ...refs, "--"], "");
	const parents = new Map();
	const order = new Map();
	for (const line of out.split("\n")) {
		const [sha, ...up] = line.split(" ");
		if (!sha) continue;
		order.set(sha, order.size);
		parents.set(sha, up);
	}
	return { parents, order };
}

// These commits, newest first as `shas` lists them
async function commitsOf(root, shas) {
	if (!shas.length) return [];
	const unpushed = new Set((await gitOr(root, ["rev-list", ...shas, "--not", "--remotes"], "")).split("\n"));
	return parseLog(await gitOr(root, ["log", "--no-walk=unsorted", ...LOG, ...shas, "--"], ""), unpushed);
}

// Every filter the page can set, and the values the ones from a menu take
const FILTER_KEYS = ["query", "author", "role", "since", "until", "path", "signature", "checks", "branch"];
const FILTER_CHOICES = { role: ["author", "coauthor", "committer", "signer"], signature: ["verified", "unverified"], checks: ["success", "failure", "pending"], branch: ["all", "ahead", "pull"] };
// Whether a search or filter is set
const filtering = (filter) => !!filter && FILTER_KEYS.some((key) => filter[key] && (key !== "role" || filter.author));
// Whether git is asked for only the commits that match, rather than a page
// of the graph
const searching = (filter) => !!(filter && (filter.query || (filter.author && filter.role !== "signer") || filter.since || filter.until || filter.path));
// Whether the list leaves out commits between the ones it shows, so its graph
// joins each to its nearest shown ancestor: the branch filter only picks
// which refs the graph starts from
const bySigner = (filter) => !!(filter && filter.author && filter.role === "signer");
const leavesOut = (filter) => searching(filter) || bySigner(filter) || !!(filter && (filter.signature || filter.checks));

// The refs the list starts from for the branch filter: this branch alone,
// unless another choice is picked; this branch, the default one and every
// branch beside them, whichever is checked out; this branch's commits not on
// the default one; or a pull request's, { head, base }, its head's commits not
// on its base
function refsFor(filter, base, onBase, branches, pull) {
	if (filter.branch === "pull" && pull) return [pull.head, `^${pull.base}`];
	if (filter.branch === "all") return !base ? ["HEAD"] : ["HEAD", ...(onBase ? [] : [base]), ...branches];
	if (filter.branch === "ahead") return base ? ["HEAD", `^${base}`] : ["HEAD"];
	return ["HEAD"];
}

// Whether a path filter is a pattern such as board/**/*.tsx or *.css
const isGlob = (wanted) => /[*?[]/.test(wanted || "");

// A path filter's pathspec, from the folder VS Code has open: a folder is
// itself, a file is followed through its renames, and a pattern is git's
// own glob, where ** crosses folders
function pathArgs(root, wanted) {
	if (!wanted) return { follow: false, spec: [] };
	if (isGlob(wanted)) return { follow: false, glob: true, spec: [`:(glob)${wanted}`] };
	let folder = /\/$/.test(wanted);
	try {
		folder = folder || fs.statSync(path.join(root, wanted)).isDirectory();
	} catch {
		// A file deleted since is still a file
	}
	return { follow: !folder, spec: [wanted.replace(/\/$/, "") || "."] };
}

// Each commit's name for a followed file, from the repository's top folder,
// by commit, so a commit before a rename opens the file as it was named then
async function namesAt(root, refs, wanted, limit) {
	const out = await gitOr(root, ["log", "--date-order", `--max-count=${limit + 1}`, "--follow", "--diff-merges=first-parent", "--format=%x1e%H", "--name-only", ...refs, "--", wanted], "");
	const names = new Map();
	for (const block of out.split("\x1e")) {
		const [sha, ...files] = block.split("\n").filter(Boolean);
		if (sha && files.length) names.set(sha, shared.listedPath(files[0]));
	}
	return names;
}

// A unix time's day, as "2026-10-30" in local time
const dayOf = (seconds) => {
	const d = new Date(seconds * 1000);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// The newest `limit` commits reachable from these refs that the search and
// filters keep, newest first, and whether there are more. The search matches
// a commit's message, so its pull request number too, or the start of its
// SHA; the author filter matches the author or a co-author by email, or
// only the role the role filter picks, a signer being matched after; the dates
// are days, both ends kept; the path keeps the commits that changed it
async function filteredCommits(root, refs, filter, limit) {
	const query = (filter.query || "").trim();
	const author = filter.role === "signer" ? "" : (filter.author || "").trim();
	// git's --since and --until read the committer date, which a rebase or
	// re-signing moves, so the dates are matched here against the day each
	// commit was written, as its row's heading shows, over every commit up to
	// WALK
	const dated = !!(filter.since || filter.until);
	const inDays = (c) => (!filter.since || dayOf(c.time) >= filter.since) && (!filter.until || dayOf(c.time) <= filter.until);
	let where = pathArgs(root, filter.path);
	// git stops following a file's rename once the search or the author
	// filter leaves out the rename's own commit, so with either set the file
	// is matched by every name it has had instead
	let names;
	if (where.follow && (query || author)) {
		names = await namesAt(root, refs, where.spec[0], WALK);
		where = { follow: false, spec: [...new Set([where.spec[0], ...names.values()])] };
	}
	// A followed file's merge commits count with what they changed in it
	// against their first parent, as their diff opens
	const follow = where.follow ? ["--follow", "--diff-merges=first-parent", "--no-patch"] : [];
	const base = ["log", "--date-order", `--max-count=${dated ? WALK : limit + 1}`, ...LOG, "--regexp-ignore-case", "--fixed-strings", ...follow];
	const words = query ? [`--grep=${query}`] : [];
	// Every address of the person picked: git ORs repeated --author and
	// --committer, but --all-match would need every --grep, so a co-author is
	// looked for once per address
	const emails = author ? (filter.emails && filter.emails.length ? filter.emails : [author]) : [];
	const asAuthor = [...base, ...emails.map((e) => `--author=<${e}>`), ...words, ...refs, "--", ...where.spec];
	// A co-author is an address on a Co-authored-by line, matched as a
	// pattern, so the search words are escaped to match as written
	const literal = (text) => text.replace(/[\\.[\]*^$]/g, "\\$&");
	const patterns = [...base.filter((arg) => arg !== "--fixed-strings"), "--basic-regexp"];
	const asCoAuthor = emails.map((e) => [...patterns, `--grep=^co-authored-by:.*<${literal(e)}>`, ...(query ? [`--grep=${literal(query)}`] : []), "--all-match", ...refs, "--", ...where.spec]);
	const asCommitter = [...base, ...emails.map((e) => `--committer=<${e}>`), ...words, ...refs, "--", ...where.spec];
	const byRole = { author: [asAuthor], coauthor: asCoAuthor, committer: [asCommitter] };
	const runs = author ? byRole[filter.role] || [asAuthor, ...asCoAuthor] : [[...base, ...words, ...refs, "--", ...where.spec]];
	const logs = await Promise.all(runs.map((args) => gitOr(root, args, "")));
	const unpushed = await unpushedOf(root, refs);
	const found = new Map();
	let more = false;
	for (const log of logs) {
		const commits = parseLog(log, unpushed).filter(inDays);
		if (commits.length > limit) more = true;
		for (const c of commits.slice(0, limit)) found.set(c.sha, c);
	}
	// The start of a commit ID, when one of these refs reaches that commit and
	// none of the ones it's left out by does
	if (/^[0-9a-f]{4,40}$/i.test(query)) {
		const sha = await gitOr(root, ["rev-parse", "--verify", "--quiet", `${query}^{commit}`], "");
		const below = (ref) => git(root, ["merge-base", "--is-ancestor", sha, ref]).then(() => true, () => false);
		const reached =
			sha &&
			(await Promise.all(refs.filter((r) => !r.startsWith("^")).map(below))).some(Boolean) &&
			!(await Promise.all(refs.filter((r) => r.startsWith("^")).map((r) => below(r.slice(1))))).some(Boolean);
		if (reached && !found.has(sha)) {
			const [c] = parseLog(await gitOr(root, ["log", "-1", ...LOG, sha, "--"], ""), unpushed);
			const byAuthor = c && (!author || [c.email, ...c.coAuthors.map((p) => p.email)].some((e) => emails.some((w) => (e || "").toLowerCase() === w.toLowerCase())));
			const inDates = c && inDays(c);
			const onPath = c && (!where.spec.length || (await gitOr(root, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "-m", sha, "--", ...where.spec], "")));
			if (byAuthor && inDates && onPath) found.set(c.sha, c);
		}
	}
	if (where.follow) names = await namesAt(root, refs, where.spec[0], limit);
	if (names) for (const c of found.values()) if (names.has(c.sha)) c.pathAt = names.get(c.sha);
	const commits = [...found.values()].sort((a, b) => b.committed - a.committed);
	return { commits: commits.slice(0, limit), more: more || commits.length > limit };
}

// The tracked files under the folder VS Code has open, from it, and every
// folder holding them, each ending in "/", for the path filter's search
async function trackedPaths(root) {
	const files = (await gitOr(root, ["ls-files", "-z"], "")).split("\0").filter(Boolean);
	const folders = new Set();
	for (const file of files) for (let i = file.indexOf("/"); i > 0; i = file.indexOf("/", i + 1)) folders.add(file.slice(0, i + 1));
	return [...folders, ...files];
}

// The branches beside the default branch in its graph: those with an open
// pull request, from GitHub's REST API (its own limit, not GraphQL's), else the remote branches not merged into it, newest
// first, at most OPEN_BRANCHES, each one git can read, as `names`, and each
// open pull request's number by its branch's name, as `pulls`
async function openBranches(root, base, gh, repo) {
	const remote = base.includes("/") ? base.split("/")[0] : "origin";
	let names = [];
	const pulls = new Map();
	const titles = new Map();
	if (gh && repo) {
		const { err, out } = await gh("gh", ["api", page.openPullsPath(repo, OPEN_BRANCHES)], root);
		try {
			if (!err)
				names = JSON.parse(out).map((pr) => {
					const branch = pr.head && pr.head.ref;
					if (pr.number) pulls.set(branch, pr.number);
					if (pr.number && pr.title) titles.set(pr.number, pr.title);
					return `${remote}/${branch}`;
				});
		} catch {
			names = [];
		}
	}
	if (!names.length)
		names = (await gitOr(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", `--no-merged=${base}`, `refs/remotes/${remote}`], ""))
			.split("\n")
			.filter((n) => n && n !== base && n !== `${remote}/HEAD` && n !== remote);
	const real = [];
	for (const name of [...new Set(names)].slice(0, OPEN_BRANCHES))
		if (await gitOr(root, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`], "")) real.push(name);
	return { names: real, pulls, titles };
}

// The local branches not merged into the default branch, newest first
async function localBranches(root, base) {
	return (await gitOr(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", `--no-merged=${base}`, "refs/heads"], "")).split("\n").filter(Boolean);
}

// The branches drawn beside the default branch and the one checked out,
// whichever that is: `names`, in the order given, once each by their name
// without the remote, neither of those two; and `extra`, the other copies of
// one of them, so a local branch's commits its remote copy lacks are drawn too
function besideBranches(names, branch, base) {
	const strip = (name) => withoutRemote(name, base);
	const skip = new Set([branch, base && strip(base)].filter(Boolean));
	const kept = [];
	const extra = [];
	for (const name of names) {
		if (name === base || skip.has(strip(name))) continue;
		if (kept.some((k) => strip(k) === strip(name))) {
			if (!kept.includes(name) && !extra.includes(name)) extra.push(name);
			continue;
		}
		kept.push(name);
	}
	return { names: kept, extra };
}

// Each commit's commit time, by its SHA, which never changes, so a branch
// whose tip hasn't moved costs nothing on the next load
const commitTimes = new Map();

// The OPEN_BRANCHES of these whose newest commit is newest, in the order
// given; `at` is the ref each one is read from. Every branch's tip comes
// from one for-each-ref, and only tips not seen before are asked for their
// time, all in one git log
async function newestBranches(root, names, at = (name) => name) {
	if (names.length <= OPEN_BRANCHES) return names;
	const known = new Map();
	for (const line of (await gitOr(root, ["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads", "refs/remotes"], "")).split("\n")) {
		const [name, sha] = line.split(" ");
		if (name && sha) known.set(name, sha);
	}
	const tipOf = async (ref) => known.get(ref) || (/^[0-9a-f]{40}$/.test(ref) ? ref : (await gitOr(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], "")).trim());
	const tips = await Promise.all(names.map((name) => tipOf(at(name))));
	const unseen = [...new Set(tips.filter((sha) => sha && !commitTimes.has(sha)))];
	if (unseen.length)
		for (const line of (await gitOr(root, ["log", "--no-walk=unsorted", "--format=%H %ct", ...unseen, "--"], "")).split("\n")) {
			const [sha, time] = line.split(" ");
			if (sha) commitTimes.set(sha, Number(time) || 0);
		}
	const times = tips.map((sha) => commitTimes.get(sha) || 0);
	const keep = new Set(
		names
			.map((name, i) => [name, times[i] || 0])
			.sort((a, b) => b[1] - a[1])
			.slice(0, OPEN_BRANCHES)
			.map(([name]) => name),
	);
	return names.filter((name) => keep.has(name));
}

// The remote the default branch is on, else origin
const remoteOf = (base) => (base && base.includes("/") ? base.split("/")[0] : "origin");
// A branch's name without the default branch's remote in front, so a local
// branch named with slashes keeps them all
const withoutRemote = (name, base) => {
	const prefix = `${remoteOf(base)}/`;
	return name.startsWith(prefix) ? name.slice(prefix.length) : name;
};

// Each pull request number a default branch commit's subject names, to the
// newest commit naming it, from `git log` lines of SHA and subject or from
// those pairs already split: the pull request's merge commit when the
// default branch was rewritten after it merged, so GitHub's no longer is
function baseCommitsByPull(log) {
	const pairs = typeof log === "string" ? log.split("\n").filter(Boolean).map((line) => line.split("\x1f")) : log;
	const found = new Map();
	for (const [sha, subject] of pairs) {
		const number = page.pullNumberOf(subject);
		if (number && !found.has(number)) found.set(number, sha);
	}
	return found;
}

// The branches of these merged pull requests, in order, as git here can read
// each: the remote's copy, else the local branch, else the pull request's
// last commit when git here has it, which `tips` maps the remote's name to.
// One already on the default branch, or in `taken`, is left out
async function mergedBranches(root, base, pulls, taken = []) {
	const remote = base.includes("/") ? base.split("/")[0] : "origin";
	const readable = (ref) => gitOr(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], "");
	const onBase = (ref) => git(root, ["merge-base", "--is-ancestor", ref, base]).then(() => true, () => false);
	const names = [];
	const tips = new Map();
	// Each drawn pull request's last commit git here has, which GitHub has too
	const heads = [];
	for (const pull of pulls) {
		const name = `${remote}/${pull.headRefName}`;
		if ([...taken, ...names].some((n) => n === name || n === pull.headRefName)) continue;
		const oid = /^[0-9a-f]{40}$/i.test(pull.headRefOid || "") ? pull.headRefOid : "";
		let ref = "";
		if (await readable(name)) ref = name;
		else if (await readable(`refs/heads/${pull.headRefName}`)) ref = pull.headRefName;
		else if (oid && (await readable(oid))) ref = oid;
		if (!ref || (await onBase(ref))) continue;
		if (ref === oid) tips.set(name, oid);
		if (oid && (await readable(oid))) heads.push(oid);
		names.push(ref === oid ? name : ref);
	}
	return { names, tips, heads };
}

// How many open branches the default branch's graph draws beside it
const OPEN_BRANCHES = 20;
// How long the open pull requests' branches are kept before gh is asked again
const OPEN_BRANCHES_MS = 60 * 1000;

// Why a rewrite can't start now, or undefined when it can. A cherry-pick or
// revert of several commits has only `sequencer` once its conflict is committed
async function blocked(root) {
	const gitPath = async (name) => path.resolve(root, await git(root, ["rev-parse", "--git-path", name]));
	for (const name of ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer"])
		if (fs.existsSync(await gitPath(name)))
			return "A rebase, merge or cherry-pick is in progress. Finish or abort it first.";
	if (await git(root, ["status", "--porcelain", "--untracked-files=no"]))
		return "You have uncommitted changes. Commit or stash them first.";
	return undefined;
}

// Steps for the commits, newest first as listed, put in a new order
const pickAll = (newestFirst) => [...newestFirst].reverse().map((c) => ({ sha: c.sha, action: "pick" }));

// The list with `moved` (in list order) taken out and put just above
// `target`, or just below it with `below`. With no target nothing moves
function reorder(commits, moved, target, below = false) {
	const set = new Set(moved);
	const kept = commits.filter((c) => !set.has(c.sha));
	const going = commits.filter((c) => set.has(c.sha));
	const at = target ? kept.findIndex((c) => c.sha === target) : -1;
	if (at < 0) return commits;
	const place = below ? at + 1 : at;
	return [...kept.slice(0, place), ...going, ...kept.slice(place)];
}

// Steps squashing the selected commits into the oldest of them, in its place,
// with this message
function squashSteps(commits, selected, message) {
	const set = new Set(selected);
	const oldestFirst = [...commits].reverse();
	const chosen = oldestFirst.filter((c) => set.has(c.sha));
	const steps = [];
	for (const c of oldestFirst) {
		if (c.sha === chosen[0].sha) {
			steps.push({ sha: c.sha, action: "pick" });
			for (const other of chosen.slice(1)) steps.push({ sha: other.sha, action: "fixup" });
			steps[steps.length - 1].message = message;
		} else if (!set.has(c.sha)) steps.push({ sha: c.sha, action: "pick" });
	}
	return steps;
}

// Steps giving one commit a new message
function rewordSteps(commits, sha, message) {
	return pickAll(commits).map((s) => (s.sha === sha ? { ...s, message } : s));
}

// The commits a set of steps rewrites: from the first one that changes onwards
function rewritten(commits, steps) {
	const oldestFirst = [...commits].reverse();
	const first = steps.findIndex((s, i) => s.action !== "pick" || s.message !== undefined || !oldestFirst[i] || s.sha !== oldestFirst[i].sha);
	return first < 0 ? [] : oldestFirst.slice(first);
}

// Branches a commit can be cherry-picked onto: every local branch but the
// ones checked out in this or another worktree, whose files would go stale
async function pickableBranches(root) {
	const all = (await gitOr(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads"], "")).split("\n").filter(Boolean);
	const out = new Set(
		(await gitOr(root, ["worktree", "list", "--porcelain"], ""))
			.split("\n")
			.filter((l) => l.startsWith("branch refs/heads/"))
			.map((l) => l.slice("branch refs/heads/".length)),
	);
	return all.filter((b) => !out.has(b));
}

// The commit's page on GitHub, from origin's address, or undefined
function githubUrl(remote, sha) {
	const repo = github.parseRemote(remote);
	return repo ? github.commitUrl(repo, sha) : undefined;
}

// A command's output as { err, out }, which never rejects
function runCommand(command, args, cwd) {
	return new Promise((resolve) =>
		childProcess.execFile(command, args, { cwd, maxBuffer: 16 * 1024 * 1024 }, (err, out) => resolve({ err, out: String(out || "") })),
	);
}

// The files a commit changed, as [file, before, after] for VS Code's
// multi-file diff: the file in the folder, then the file as its parent and as
// it had it, with no before for a file it added and no after for one it
// deleted. `keep`, given the file's name from the repository's top folder
// before and after, leaves out the files it says no to
async function commitChanges(root, commit, keep = () => true) {
	const top = await git(root, ["rev-parse", "--show-toplevel"]);
	const parent = commit.parents && commit.parents[0];
	const out = await shared.git(
		root,
		parent ? ["diff-tree", "-r", "-z", "-M", "--name-status", parent, commit.sha] : ["diff-tree", "-r", "-z", "--root", "--name-status", commit.sha],
		{ trim: false },
	);
	const fields = out.split("\0");
	// --root lists the commit's own ID first
	if (!parent && fields[0] === commit.sha) fields.shift();
	const changes = [];
	for (let i = 0; i < fields.length && fields[i]; ) {
		const status = fields[i++];
		const from = fields[i++];
		const to = /^[RC]/.test(status) ? fields[i++] : from;
		if (!keep(from, to)) continue;
		const before = status === "A" ? undefined : showUri(top, parent, from);
		const after = status === "D" ? undefined : showUri(top, commit.sha, to);
		changes.push([vscode.Uri.file(path.join(top, to)), before, after]);
	}
	return changes;
}

// The files a commit changed, for the list under its row: each one's change
// letter, its name from the repository's top folder, the name it had before
// a rename, whether it was made executable or no longer is, and how many
// lines it added and deleted, undefined for a binary file
async function commitFileList(root, commit) {
	const parent = commit.parents && commit.parents[0];
	const range = parent ? ["-M", parent, commit.sha] : ["--root", commit.sha];
	const [names, numbers] = await Promise.all(
		["--raw", "--numstat"].map((how) => shared.git(root, ["diff-tree", "-r", "-z", how, ...range], { trim: false })),
	);
	// --root lists the commit's own ID first
	const fieldsOf = (out) => {
		const fields = out.split("\0");
		if (!parent && fields[0] === commit.sha) fields.shift();
		return fields;
	};
	const lines = new Map();
	const counts = fieldsOf(numbers);
	for (let i = 0; i < counts.length && counts[i]; ) {
		const [added, deleted, name] = counts[i++].split("\t");
		// A rename's names follow its counts, each a field of its own
		const to = name ? name : (i++, counts[i++]);
		lines.set(to, added === "-" ? {} : { added: Number(added), deleted: Number(deleted) });
	}
	const files = [];
	const fields = fieldsOf(names);
	for (let i = 0; i < fields.length && fields[i]; ) {
		const [was, now, , , status] = fields[i++].slice(1).split(" ");
		const from = fields[i++];
		const renamed = /^[RC]/.test(status);
		const to = renamed ? fields[i++] : from;
		files.push({ status: status[0], path: to, ...(renamed ? { from } : {}), ...(/^100644 100755|^100755 100644/.test(`${was} ${now}`) ? { mode: now === "100755" ? "made executable" : "no longer executable" } : {}), ...(lines.get(to) || {}) });
	}
	return files;
}

class Commits {
	constructor(avatars, memory, checksFile) {
		this.avatars = avatars;
		this.memory = memory;
		// The commits whose checks have finished, kept across reloads
		this.saved = new CheckStore(checksFile);
		this.state = { commits: [] };
		// The commits the page draws: on the default branch, it and the open
		// branches; on any other, it and the default branch
		this.shown = [];
		// The search and filters the page sends: { query, author, since, until,
		// path, signature, checks, branch }
		this.filter = {};
		// Everyone the unfiltered list has shown, for the author filter, by email
		this.people = new Map();
		this.openBranches = { at: 0, root: undefined, names: [] };
		// Each pull request number the list's subjects name, as GitHub answered
		// it, or null with no such pull request, and the branches of the merged
		// ones whose merge commit the list shows
		this.mergedPulls = { root: undefined, pulls: new Map() };
		this.mergedBeside = { root: undefined, base: undefined, names: [], tips: new Map(), heads: [] };
		this.more = false;
		this.limit = PAGE;
		// How many of the newest commits the list leaves above the ones it
		// loaded, and those, read only for the graph's lanes
		this.skip = 0;
		this.above = [];
		// How many commits the refs reach in all, once git has counted them
		this.total = undefined;
		this.selection = [];
		this.statuses = {};
		// The commits a call to GitHub is asking about now
		this.asking = new Set();
		this.signers = {};
		// The left-out commits shown in their place, by the gap they filled
		this.revealed = new Map();
		this.gaps = new Map();
		this.message = undefined;
		this.gh = guardRun(runCommand);
		// How long before the commits whose checks are still running are asked
		// again, while the page shows
		this.recheckMs = 30 * 1000;
		// One redraw however many avatars land together
		this.redraw = () => {
			clearTimeout(this.redrawTimer);
			this.redrawTimer = setTimeout(() => this.draw(), 100);
		};
	}
	// The folder whose repository the list shows: the one it showed while that
	// stays open, else the active editor's file's, else the first
	root() {
		const folders = diskFolders();
		if (!folders.length) return;
		if (this.rootPath && folders.some((f) => f.uri.fsPath === this.rootPath)) return this.rootPath;
		const editor = vscode.window.activeTextEditor;
		this.rootPath = (folderHolding(editor && editor.document && editor.document.uri) || folders[0]).uri.fsPath;
		return this.rootPath;
	}
	// Another folder's repository, from the first page of commits with no
	// filter; loaded now while the list shows, else when it next does
	switchRoot(root) {
		if (!root || root === this.root()) return;
		this.rootPath = root;
		this.filter = {};
		this.pull = undefined;
		this.selection = [];
		this.limit = PAGE;
		this.skip = 0;
		this.findHead = true;
		this.revealed = new Map();
		this.printed = undefined;
		if ((this.view && this.view.visible) || this.overlay) return this.load();
		this.state = { commits: [] };
	}
	// With several folders open, the list follows the active editor's file
	followEditor(editor) {
		if (diskFolders().length < 2) return;
		const folder = folderHolding(editor && editor.document && editor.document.uri);
		if (folder) return this.switchRoot(folder.uri.fsPath);
	}
	// A change VS Code's Git extension saw in the repository at repoRoot: the
	// list loads again only once its refs or HEAD have moved
	changed(repoRoot) {
		const root = this.root();
		if (!root || (repoRoot && diskFolders().length > 1 && root !== repoRoot && !root.startsWith(repoRoot + path.sep))) return;
		clearTimeout(this.changeTimer);
		this.changeTimer = setTimeout(async () => {
			if (!((this.view && this.view.visible) || this.overlay) || this.root() !== root) return;
			if ((await refsPrint(root)) !== this.printed) this.load();
		}, 500);
	}
	// The branch's own commits in list order
	getChildren() {
		return this.state.commits;
	}
	// Whether HEAD is the default branch itself
	onBase() {
		const { branch, base } = this.state;
		return !!(branch && base && base.replace(/^[^/]+\//, "") === branch);
	}
	// A new search or filter, from the first page of commits again
	async setFilter(filter) {
		const clean = {};
		for (const key of FILTER_KEYS) {
			const value = filter && typeof filter[key] === "string" ? filter[key].trim() : "";
			if (value && (!FILTER_CHOICES[key] || FILTER_CHOICES[key].includes(value))) clean[key] = value;
		}
		// A pull request's commits only while one was asked for
		if (clean.branch === "pull" && !this.pull) delete clean.branch;
		if (JSON.stringify(clean) === JSON.stringify(this.filter)) return;
		// A role picked with no person picked changes no commit, so the list stays
		const { role: _was, ...before } = this.filter;
		const { role: _now, ...after } = clean;
		const roleOnly = !clean.author && !this.filter.author && JSON.stringify(before) === JSON.stringify(after);
		this.filter = clean;
		if (roleOnly) return;
		this.limit = PAGE;
		this.skip = 0;
		// A list that isn't a search loads a window around HEAD again
		this.findHead = true;
		this.revealed = new Map();
		return this.load();
	}
	async showMore() {
		this.limit += PAGE;
		return this.load();
	}
	// The page of commits just above the ones loaded, when the list starts
	// below the newest
	async showNewer() {
		const step = Math.min(PAGE, this.skip);
		if (!step) return;
		this.skip -= step;
		this.limit += step;
		return this.load();
	}
	// The list loaded as a window around the commit `at` places down from the
	// newest: ABOVE commits above it and BELOW from it down, or from the newest
	// when it's near the top
	windowAt(at) {
		this.skip = at < PAGE ? 0 : at - ABOVE;
		this.limit = at < PAGE ? PAGE : ABOVE + BELOW;
	}
	// A commit the page shows, by its full SHA
	find(sha) {
		const revealed = [...this.revealed.values()].flat();
		return this.shown.find((c) => c.sha === sha) || revealed.find((c) => c.sha === sha) || this.state.commits.find((c) => c.sha === sha);
	}
	// The left-out commits of one gap shown in its place, faded, up to REVEAL
	// of them; the rest stay a gap below them
	async reveal(key) {
		const gap = this.gaps.get(key);
		const root = this.root();
		if (!gap || !root || this.revealed.has(key)) return;
		const commits = await commitsOf(root, gap.hidden.slice(0, REVEAL));
		if (!commits.length) return;
		this.revealed.set(key, commits);
		this.keepStatuses();
		this.draw();
		const pushed = commits.filter((c) => c.pushed && !this.statuses[c.sha]).map((c) => c.sha);
		if (this.repo && pushed.length) await this.fetchSomeStatuses(pushed);
	}
	conceal(key) {
		if (this.revealed.delete(key)) this.draw();
	}
	resolveWebviewView(view) {
		this.view = view;
		const media = vscode.Uri.file(path.join(__dirname, "media"));
		view.webview.options = { enableScripts: true, localResourceRoots: [media] };
		view.webview.html = this.html(view.webview);
		this.onView(view);
		this.describe();
		this.load({ join: true });
	}
	html(webview, overlay = false) {
		const nonce = crypto.randomBytes(16).toString("hex");
		const file = (name) => webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, "media", name))).toString();
		return page.pageHtml({ cspSource: webview.cspSource, nonce, script: file("commits.js"), style: file("commits.css"), overlay });
	}
	// The side bar's page and the overlay's, whichever are open
	pages() {
		return [this.view, this.overlay].filter(Boolean);
	}
	post(msg) {
		for (const view of this.pages()) Promise.resolve(view.webview.postMessage(msg)).catch(() => {});
	}
	// The page in VS Code's floating overlay, over whatever is open, the list
	// asked of git again. Shown again when it's already open
	async openOverlay() {
		if (this.overlay) return revealOverlay(this.overlay);
		const media = vscode.Uri.file(path.join(__dirname, "media"));
		const panel = await inOverlay(OVERLAY, () =>
			vscode.window.createWebviewPanel(
				OVERLAY,
				"Commits",
				{ viewColumn: vscode.ViewColumn.Active },
				{ enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] },
			),
		);
		this.overlay = panel;
		panel.webview.html = this.html(panel.webview, true);
		this.onView(panel);
		panel.onDidDispose(() => {
			if (this.overlay === panel) this.overlay = undefined;
		});
		this.load();
		return panel;
	}
	// The overlay showing only a pull request's commits, { number, head,
	// base }: its head's commits not on its base, as GitHub's Commits tab lists
	// them, with every other filter off. The branch menu keeps the choice
	async showPullRequest(pull) {
		if (!pull || !Number(pull.number) || typeof pull.head !== "string" || typeof pull.base !== "string") return;
		const was = this.pull;
		this.pull = { number: Number(pull.number), head: pull.head, base: pull.base };
		await this.openOverlay();
		// Another pull request under the same filter is a new list too
		if (this.filter.branch === "pull" && JSON.stringify(was) !== JSON.stringify(this.pull)) this.filter = {};
		return this.setFilter({ branch: "pull" });
	}
	// Cmd+F: the keys to the search box of the overlay while it shows, as it
	// sits over everything, else of the side bar's page
	async focusSearch() {
		if (this.overlay && (this.overlay.visible || this.overlay.active)) return this.overlay.webview.postMessage({ type: "focusSearch" });
		if (!this.view) await vscode.commands.executeCommand(`${VIEW}.focus`);
		if (this.view) return this.view.webview.postMessage({ type: "focusSearch" });
	}
	closeOverlay() {
		if (this.overlay) this.overlay.dispose();
	}
	avatar(name, email) {
		try {
			return this.avatars ? this.avatars.dataUrl(name, email, this.redraw) : undefined;
		} catch {
			return undefined;
		}
	}
	// The commits the page draws: the list less the ones the signature and
	// checks filters leave out, from GitHub's answers so far
	visible() {
		const kept = page.keepByStatus(this.shown, this.statuses, this.filter, !!this.repo);
		const signed = bySigner(this.filter) ? page.keepBySigner(kept, this.emailsOf(this.filter.author), this.signers, this.statuses, !!this.repo) : kept;
		return signed.filter((c) => !this.undecided(c));
	}
	// A commit the signature, checks or signer filter can't place yet, as
	// GitHub or git here hasn't answered for it: it isn't drawn until then
	undecided(c) {
		const byStatus = !!(this.repo && (this.filter.signature || this.filter.checks));
		const awaitingGitHub = !!(this.repo && c.pushed && !this.statuses[c.sha]);
		if (byStatus && awaitingGitHub) return true;
		if (!bySigner(this.filter)) return false;
		const local = this.signers[c.sha];
		if (local === undefined) return true;
		if (local && this.emailsOf(this.filter.author).some((e) => e.toLowerCase() === (local.email || "").toLowerCase())) return false;
		return awaitingGitHub;
	}
	// Whether a commit loaded is still waiting on its answer for the filters
	loading() {
		return this.shown.some((c) => this.undecided(c));
	}
	signersFor() {
		const signers = {};
		for (const c of this.shown) {
			const status = this.statuses[c.sha];
			const signer = (status && status.signer) || this.signers[c.sha];
			if (signer) signers[c.sha] = signer;
		}
		return signers;
	}
	// The commits the page draws and the rows of left-out ones between them:
	// with commits left out, each joins its nearest shown ancestor, and the
	// left-out ones shown in a gap's place are drawn among them, faded
	displayed() {
		const visible = this.visible();
		if (!this.walk) return { commits: visible, gaps: [] };
		const kept = new Set(visible.map((c) => c.sha));
		const revealed = [...this.revealed.values()].flat().filter((c) => !kept.has(c.sha));
		const faded = new Set(revealed.map((c) => c.sha));
		const joined = page.joinHidden(page.byWalk([...visible, ...revealed], this.walk.order), this.walk);
		this.gaps = new Map(joined.gaps.map((g) => [g.key, g]));
		const commits = joined.commits.map((c) => (faded.has(c.sha) ? { ...c, faded: true } : c));
		// A commit still waiting on its answer isn't counted as left out yet
		const gaps = this.loading() ? [] : joined.gaps.map((g) => ({ key: g.key, count: g.hidden.length, more: g.more, before: g.before, child: g.child, target: g.target }));
		for (const [key, list] of this.revealed) {
			const first = commits.find((c) => list.some((r) => r.sha === c.sha));
			if (first) gaps.push({ key, count: list.length, revealed: true, before: first.sha });
		}
		return { commits, gaps };
	}
	// How many older commits are left below the ones loaded, as the page's
	// `older`: none while git is still counting, under a search or filter, or
	// when a count from before doesn't fit the list any more
	olderCount() {
		if (this.total === undefined || this.walk) return {};
		const older = this.total - this.skip - this.shown.length;
		return older < 0 || (older === 0) === this.more ? {} : { older };
	}
	// The newer commits above the ones loaded that place the graph's lanes:
	// none once a search or filter leaves commits out
	aboveShown() {
		return this.walk ? [] : this.above || [];
	}
	// The graph laid out for the commits shown, once per redraw: its rows
	// and its width
	layout(shown) {
		return shown.commits.length ? page.graphBelow(this.aboveShown(), shown.commits, { ...this.trunk(), ended: this.endedFor(), solid: this.solid() }) : { rows: [], width: 0 };
	}
	// The rows as the page draws them
	rows(shown = this.displayed(), laid = this.layout(shown)) {
		return page.groups(shown.commits, (name, email) => this.avatar(name, email), undefined, new Set(this.state.commits.map((c) => c.sha)), {
			above: this.aboveShown(),
			...this.trunk(),
			ended: this.endedFor(),
			solid: this.solid(),
			laid,
			pulls: this.pullsByBranch(),
			pullStates: this.pullStates(),
			signers: this.signersFor(),
			gaps: shown.gaps,
			mergedFrom: this.mergedFromFor(),
		});
	}
	// Each merged pull request GitHub has named, by number, to the branch it
	// merged from
	mergedFromFor() {
		const out = new Map();
		if (this.mergedPulls.root !== this.root()) return out;
		for (const [number, p] of this.mergedPulls.pulls) if (p && p.state === "MERGED" && p.headRefName) out.set(number, p.headRefName);
		return out;
	}
	// The branches drawn beside the default branch whose pull request GitHub
	// says is merged or closed, by every name their labels take
	endedFor() {
		const ended = new Map();
		const found = (this.ended && this.ended.root === this.root() && this.ended.pulls) || {};
		for (const name of this.branches || []) {
			const pull = found[name];
			if (!pull) continue;
			ended.set(name, pull);
			ended.set(withoutRemote(name, this.state.base), pull);
		}
		return ended;
	}
	// Each branch beside the default branch's pull request, from GitHub, kept
	// a minute: a merged one counts when its tip isn't on the default branch,
	// as a squash leaves it, and its merge commit is drawn to only when that is
	// on the default branch here; a closed one counts as it is
	async fetchEnded(root, base, branches) {
		const kept = this.ended;
		const key = branches.join("\n");
		if (kept && kept.root === root && kept.key === key && Date.now() - kept.at < OPEN_BRANCHES_MS) return false;
		if (!this.repo || !branches.length) return false;
		const heads = branches.map((b) => withoutRemote(b, base));
		const { err, out } = await this.gh("gh", ["api", "graphql", "-f", `query=${page.branchPullsQuery(this.repo, heads)}`], root);
		if (err) return false;
		let answer;
		try {
			answer = JSON.parse(out).data.repository;
		} catch {
			return false;
		}
		if (!answer) return false;
		const onBase = (ref) => (ref ? git(root, ["merge-base", "--is-ancestor", ref, base]).then(() => true, () => false) : false);
		let named;
		const namedOnBase = async (number) => {
			if (!named) named = baseCommitsByPull(await gitOr(root, ["log", "--first-parent", `--max-count=${this.skip + this.limit}`, "--format=%H%x1f%s", base], ""));
			return named.get(number);
		};
		const pulls = {};
		for (const [i, name] of branches.entries()) {
			const pull = page.pullOf(answer[`b${i}`]);
			if (!pull || !["MERGED", "CLOSED"].includes(pull.state)) continue;
			if (pull.state === "MERGED" && (await onBase(name))) continue;
			pulls[name] = pull.state === "MERGED" && !(await onBase(pull.mergeCommit)) ? { ...pull, mergeCommit: await namedOnBase(pull.number) } : pull;
		}
		this.ended = { at: Date.now(), root, key, pulls };
		return true;
	}
	// The first column is the default branch's, from its newest commit in the
	// list down, whichever branch HEAD is on and whatever the filters leave
	// out. Off it, else from the commit this branch left it at, and that
	// commit is marked. A branch sharing no commit with it, as after its
	// history is rewritten, leaves it nowhere, so only the default branch's
	// own line is kept. With only the branch's own commits shown, nothing
	trunk() {
		const { base, from } = this.state;
		if (!base || this.filter.branch === "ahead") return {};
		const name = base.replace(/^[^/]+\//, "");
		// A commit above the ones loaded places main's lane too
		const placed = (sha) => this.shown.some((c) => c.sha === sha) || this.aboveShown().some((c) => c.sha === sha);
		const tip = placed(this.trunkTip) ? this.trunkTip : "";
		if (this.onBase() || !from) return tip ? { trunk: { sha: tip, name } } : {};
		const sha = tip || from;
		if (!placed(sha)) return {};
		return { trunk: { sha, name }, forkedAt: { sha: from, name } };
	}
	// Someone the unfiltered list has shown as an author, co-author, committer
	// or signer, by email; GitHub's own committer when it merged on the website
	// is no one to pick
	// One person under two addresses, such as a GitHub noreply one and their
	// own, is listed once, by the fuller name, and picking them matches both
	// Each role they were seen in is kept, for the list of one role's people
	meet(p, role) {
		if (!p || !p.email || !p.name || /^noreply@github\.com$/i.test(p.email)) return;
		const key = p.email.toLowerCase();
		if (!this.people.has(key)) {
			const same = [...this.people.values()].find((o) => page.samePerson(o, p));
			if (same) {
				same.emails.push(p.email);
				if (p.name.trim().length > same.name.trim().length) same.name = p.name;
				this.people.set(key, same);
			} else this.people.set(key, { name: p.name, email: p.email, emails: [p.email], roles: new Set(), ...(p.login ? { login: p.login } : {}) });
		}
		if (role) this.people.get(key).roles.add(role);
	}
	// Every address of the person the user filter picked
	emailsOf(email) {
		const person = email && this.people.get(email.toLowerCase());
		return person ? person.emails : email ? [email] : [];
	}
	// The author filter's choices: everyone the unfiltered list has shown,
	// by name
	authors() {
		return [...new Set(this.people.values())]
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((p) => ({ name: p.name, email: p.email, roles: [...p.roles], src: this.avatar(p.name, p.email) }));
	}
	draw() {
		if (!this.pages().length) return;
		const shown = this.displayed();
		const laid = this.layout(shown);
		const groups = this.rows(shown, laid);
		const byStatus = !!(this.repo && (this.filter.signature || this.filter.checks)) || bySigner(this.filter);
		const loading = this.loading();
		const none = this.shown.length && !groups.length && !loading;
		const message =
			this.message ||
			(none && byStatus && this.more
				? `No matches in the latest ${this.shown.length} commits. Load older commits to look further back.`
				: none
					? "No commits match the search and filters."
					: undefined);
		// GitHub not answering leaves the signature and checks filters showing
		// only what it answered before
		const note = byStatus && this.statusFailed ? "GitHub couldn't be asked for checks and signatures, so the commits it hasn't answered for are left out." : undefined;
		this.post({
			type: "rows",
			groups,
			width: laid.width,
			message: [note, message].filter(Boolean).join(" ") || undefined,
			base: this.state.base,
			github: !!this.repo,
			statuses: this.statuses,
			filter: this.filter,
			...(this.pull ? { pull: this.pull.number } : {}),
			authors: this.authors(),
			more: this.more,
			// How many newer commits sit above the ones loaded, and how many
			// older ones below, once git has counted them all
			newer: this.walk ? 0 : this.skip,
			...this.olderCount(),
			loading,
			focus: this.focus ? this.focus.name : undefined,
			centre: this.centre,
			...(this.revealing ? { reveal: this.revealing } : {}),
			...(this.picking ? { pick: this.picking } : {}),
		});
		this.revealing = undefined;
		this.picking = undefined;
	}
	describe() {
		if (!this.view) return;
		const { branch, base, commits } = this.state;
		const folders = diskFolders();
		const own = folders.length > 1 && folders.find((f) => f.uri.fsPath === this.root());
		const where = own ? own.name || path.basename(own.uri.fsPath) : "";
		const what = !base
			? ""
			: this.onBase()
				? this.branches && this.branches.length
					? `${branch} and ${this.branches.length} open branch${this.branches.length === 1 ? "" : "es"}`
					: branch
				: commits.length
					? `${commits.length} ahead of ${base}`
					: "";
		this.view.description = [where, what].filter(Boolean).join(" · ");
	}
	// The commit a merged branch beside the default branch is drawn from when
	// git here has no branch of that name, else undefined
	tipOf(name) {
		return this.mergedBeside.tips.get(name);
	}
	// The merged pull requests' branches beside the default branch, when their
	// merge commits are among as many of its own latest commits as the list
	// loads, so loading more draws more, from GitHub, 50 pull requests a call,
	// each number asked once. Says whether they changed
	async fetchMerged(root, base, line = "HEAD") {
		if (this.mergedPulls.root !== root) this.mergedPulls = { root, pulls: new Map() };
		const known = this.mergedPulls.pulls;
		const own = (await gitOr(root, ["log", "--first-parent", `--max-count=${this.skip + this.limit}`, "--format=%H%x1f%s", line], ""))
			.split("\n")
			.filter(Boolean)
			.map((line) => line.split("\x1f"));
		const numbers = [...new Set(own.map(([, subject]) => page.pullNumberOf(subject)).filter(Boolean))];
		const unknown = numbers.filter((n) => !known.has(n));
		for (let i = 0; i < unknown.length; i += 50) {
			const some = unknown.slice(i, i + 50);
			const { err, out } = await this.gh("gh", ["api", "graphql", "-f", `query=${page.mergedPullsQuery(this.repo, some)}`], root);
			if (err) break;
			let answer;
			try {
				answer = JSON.parse(out).data.repository;
			} catch {
				break;
			}
			if (!answer) break;
			some.forEach((n, j) => known.set(n, answer[`p${j}`] || null));
		}
		const shown = new Set(own.map(([sha]) => sha));
		const named = baseCommitsByPull(own);
		const merged = numbers.map((n) => known.get(n)).filter((p) => p && p.state === "MERGED" && p.headRefName && p.mergeCommit && (shown.has(p.mergeCommit.oid) || named.has(p.number)));
		const { names, tips, heads } = await mergedBranches(root, base, merged, this.openBranches.names || []);
		const kept = this.mergedBeside;
		if (kept.root === root && kept.base === base && kept.names.join("\n") === names.join("\n")) return false;
		this.mergedBeside = { root, base, names, tips, heads };
		return true;
	}
	// The open branches beside the default branch, kept a minute
	async branchesBeside(root, base) {
		const kept = this.openBranches;
		if (kept.root === root && kept.base === base && Date.now() - kept.at < OPEN_BRANCHES_MS) return kept.names;
		const { names, pulls, titles } = await openBranches(root, base, this.repo ? this.gh : undefined, this.repo).catch(() => ({ names: [], pulls: new Map(), titles: new Map() }));
		this.openBranches = { at: Date.now(), root, base, names, pulls, titles };
		return names;
	}
	// The ref the focused branch is read from: the branch checked out unless
	// another is focused, the default branch's own when that is
	focusRef() {
		const { base } = this.state;
		if (!this.focus) return "HEAD";
		if (base && withoutRemote(this.focus.name, base) === withoutRemote(base, base)) return base;
		return this.tipOf(this.focus.name) || this.focus.name;
	}
	// The focused branch's own commits, the ones the default branch hasn't got.
	// A focused branch git here can no longer read gives the focus back to
	// the one checked out
	async focusedCommits(root, base) {
		if (!root || !base) return new Set();
		if (this.focus && !(await gitOr(root, ["rev-parse", "--verify", "--quiet", `${this.focusRef()}^{commit}`], ""))) {
			this.focus = undefined;
			this.keepFocus(root);
		}
		return new Set((await gitOr(root, ["rev-list", `--max-count=${WALK}`, this.focusRef(), "--not", base, "--"], "")).split("\n").filter(Boolean));
	}
	// A click on a branch's line or label focuses it; on the focused one, or
	// with no branch, the focus goes back to the branch checked out
	async setFocus(name) {
		const { branch, base } = this.state;
		const back = !name || (this.focus && this.focus.name === name) || (base && withoutRemote(name, base) === branch);
		const next = back ? undefined : { name: String(name) };
		if (JSON.stringify(next) === JSON.stringify(this.focus)) return;
		this.focus = next;
		const root = this.root();
		this.keepFocus(root);
		this.focused = await this.focusedCommits(root, base);
		// A branch whose newest commit isn't loaded yet has the list loaded
		// down to it, and the page scrolled to it
		const tip = next && root ? (await gitOr(root, ["rev-parse", "--verify", "--quiet", `${this.focusRef()}^{commit}`], "")).trim() : "";
		if (tip && !this.shown.some((c) => c.sha === tip)) {
			if (await this.loadDownTo(root, tip)) this.revealing = tip;
			return this.draw();
		}
		this.draw();
	}
	// Go to main or Go to HEAD: that branch focused, its newest commit loaded
	// when it isn't, and the page scrolled to it. On main, both go to HEAD
	async goTo(to) {
		const root = this.root();
		const { base } = this.state;
		if (!root) return;
		const toMain = to === "main" && !!base && !this.onBase();
		const next = toMain ? { name: withoutRemote(base, base) } : undefined;
		if (JSON.stringify(next) !== JSON.stringify(this.focus)) {
			this.focus = next;
			this.keepFocus(root);
			this.focused = await this.focusedCommits(root, base);
		}
		const tip = (await gitOr(root, ["rev-parse", "--verify", "--quiet", `${toMain ? base : "HEAD"}^{commit}`], "")).trim();
		if (tip && !this.shown.some((c) => c.sha === tip)) await this.loadDownTo(root, tip);
		if (tip && this.shown.some((c) => c.sha === tip)) this.revealing = tip;
		this.draw();
	}
	// The repository's tags for the Tags menu, newest first: { name, sha,
	// time }, sha the commit an annotated tag points through to. A tag on
	// something other than a commit is left out
	async tags() {
		const root = this.root();
		if (!root) return [];
		const out = await gitOr(root, ["for-each-ref", "--sort=-creatordate", "--format=%(refname:short)%1f%(objecttype)%1f%(objectname)%1f%(*objecttype)%1f%(*objectname)%1f%(creatordate:unix)", "refs/tags"], "");
		const tags = [];
		for (const line of out.split("\n")) {
			const [name, type, sha, peeledType, peeled, time] = line.split("\x1f");
			const commit = type === "commit" ? sha : peeledType === "commit" ? peeled : "";
			if (name && commit) tags.push({ name, sha: commit, time: Number(time) || 0 });
		}
		return tags;
	}
	// A tag picked in the Tags menu: its commit loaded when it isn't, scrolled
	// to and picked. One the search or filters leave out is said so, with a
	// way to clear them and look again on every branch
	async goToTag(name, retried = false) {
		const root = this.root();
		if (!root || !name) return;
		const sha = (await gitOr(root, ["rev-parse", "--verify", "--quiet", `refs/tags/${name}^{commit}`], "")).trim();
		if (!sha) return vscode.window.showErrorMessage(`The tag ${name} no longer names a commit.`);
		const drawn = () => this.displayed().commits.some((c) => c.sha === sha);
		if (!drawn()) await this.loadDownTo(root, sha);
		if (drawn()) {
			this.revealing = sha;
			this.picking = sha;
			return this.draw();
		}
		const narrowed = filtering(this.filter) || this.filter.branch !== "all";
		if (retried || !narrowed) return vscode.window.showInformationMessage(`The tag ${name} is on no branch the list draws.`);
		const what = filtering(this.filter) ? "the search and filters" : "the branch filter";
		const pick = await vscode.window.showInformationMessage(`The tag ${name} (${sha.slice(0, 7)}) is left out by ${what}.`, "Clear Filters");
		if (pick !== "Clear Filters") return;
		await this.setFilter({ branch: "all" });
		return this.goToTag(name, true);
	}
	// This commit among the ones loaded: when no search or filter changes its
	// place, a window around it; else more pages, one at a time, at most
	// REVEAL_PAGES of them. Says whether it is
	async loadDownTo(root, sha) {
		const shown = () => this.shown.some((c) => c.sha === sha);
		if (!searching(this.filter) && this.refs && this.refs.length) {
			const order = (await gitOr(root, ["rev-list", "--date-order", `--max-count=${WALK}`, ...this.refs, "--"], "")).split("\n");
			const at = order.indexOf(sha);
			if (at < 0) return false;
			this.windowAt(at);
			await this.load();
			return shown();
		}
		for (let i = 0; i < REVEAL_PAGES && !shown() && this.more; i++) {
			this.limit += PAGE;
			await this.load();
		}
		return shown();
	}
	// What GitHub last said of a pull request, from the answers the list
	// already has: { number, title, state }, the title when GitHub gave one
	pullAbout(number) {
		if (!number) return undefined;
		const root = this.root();
		const merged = this.mergedPulls.root === root && this.mergedPulls.pulls.get(number);
		if (merged) return { number, ...(merged.title ? { title: merged.title } : {}), state: merged.state };
		const ended = this.ended && this.ended.root === root && Object.values(this.ended.pulls || {}).find((p) => p.number === number);
		if (ended) return { number, ...(ended.title ? { title: ended.title } : {}), state: ended.state };
		const open = this.openBranches.root === root && this.openBranches.pulls && [...this.openBranches.pulls.values()].includes(number);
		const title = this.openBranches.root === root && this.openBranches.titles && this.openBranches.titles.get(number);
		if (open) return { number, ...(title ? { title } : {}), state: "OPEN" };
		return { number };
	}
	// A commit's details for its hover card: its whole message and who wrote
	// and committed it when, from git, kept by SHA as they never change, and
	// the drawn branches holding it, read again each time
	async details(sha, pull) {
		const root = this.root();
		if (!root || !this.find(sha)) return undefined;
		if (!this.detailsKept) this.detailsKept = new Map();
		let kept = this.detailsKept.get(sha);
		if (!kept) {
			const out = await gitOr(root, ["log", "-1", "--format=%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%B", sha, "--"], "");
			if (!out) return undefined;
			const [authorName, authorEmail, authorTime, committerName, committerEmail, committerTime, ...body] = out.split("\x1f");
			kept = {
				message: body.join("\x1f").replace(/\s+$/, ""),
				author: { name: authorName, email: authorEmail, time: Number(authorTime), when: at(Number(authorTime) * 1000) },
				committer: { name: committerName, email: committerEmail, time: Number(committerTime), when: at(Number(committerTime) * 1000) },
			};
			this.detailsKept.set(sha, kept);
		}
		const { branch, base } = this.state;
		const strip = (name) => withoutRemote(name, base);
		const drawn = [...new Set([base && strip(base), branch, ...(this.branches || []).map(strip)].filter(Boolean))];
		const holding = new Set(
			(await gitOr(root, ["for-each-ref", "--contains", sha, "--format=%(refname:short)", "refs/heads", "refs/remotes"], ""))
				.split("\n")
				.filter(Boolean)
				.map(strip),
		);
		// A merged branch drawn from its pull request's head, with no branch of
		// that name here, holds the commit when the commit is below that head
		for (const name of this.branches || []) {
			const tip = this.tipOf(name);
			if (tip && !holding.has(strip(name)) && (tip === sha || (await git(root, ["merge-base", "--is-ancestor", sha, tip]).then(() => true, () => false)))) holding.add(strip(name));
		}
		return { sha, ...kept, branches: drawn.filter((name) => holding.has(name)), ...(pull ? { pull: this.pullAbout(Number(pull)) } : {}) };
	}
	// A pull request's label whose lane has no name focuses the drawn branch
	// that pull request is of
	async focusPull(number) {
		const pulls = this.pullsByBranch();
		const name = [...(this.branches || []), this.state.branch].filter(Boolean).find((b) => pulls.get(b) === number || pulls.get(withoutRemote(b, this.state.base)) === number);
		if (name) return this.setFocus(name);
	}
	// The focused branch, kept per folder with the checkout it was picked on
	savedFocus(root) {
		const all = (this.memory && this.memory.get(FOCUS_KEY, {})) || {};
		return all[root];
	}
	keepFocus(root) {
		if (!this.memory || !root) return;
		const all = { ...(this.memory.get(FOCUS_KEY, {}) || {}) };
		if (this.focus) all[root] = { name: this.focus.name, checkout: this.checkout };
		else delete all[root];
		this.memory.update(FOCUS_KEY, all);
	}
	// Whether a commit is drawn in full: on the default branch's own line, or
	// the focused branch's own; with no default branch, every commit is
	solid() {
		const mainLine = this.mainLine;
		const focused = this.focused || new Set();
		return (sha) => !mainLine || mainLine.has(sha) || focused.has(sha);
	}
	// Each pull request's state, by number, from whatever GitHub said of it:
	// the open list gh gave, the drawn branches' pull requests, the ones main's
	// subjects name, and the ones asked about on their own. A pull request past
	// the open list, or with gh failing, is known by its own answer or not at all
	pullStates() {
		const states = new Map();
		const root = this.root();
		const set = (number, state) => number && state && !states.has(Number(number)) && states.set(Number(number), state);
		if (this.openBranches.root === root && this.openBranches.pulls) for (const number of this.openBranches.pulls.values()) set(number, "OPEN");
		if (this.ended && this.ended.root === root && this.ended.pulls) for (const pull of Object.values(this.ended.pulls)) set(pull.number, pull.state);
		if (this.mergedPulls.root === root) for (const [number, pull] of this.mergedPulls.pulls) if (pull) set(number, pull.state);
		if (this.askedStates && this.askedStates.root === root) for (const [number, state] of this.askedStates.states) set(number, state);
		return states;
	}
	// One pull request's state, from what's known or else asked of GitHub once
	async pullState(number) {
		const known = this.pullStates().get(number);
		if (known) return known;
		const root = this.root();
		if (!this.askedStates || this.askedStates.root !== root) this.askedStates = { root, states: new Map() };
		const { err, out } = await this.gh("gh", ["pr", "view", String(number), "--json", "state"], root);
		let state;
		try {
			state = err ? undefined : JSON.parse(out).state;
		} catch {
			state = undefined;
		}
		if (state) this.askedStates.states.set(number, state);
		return state;
	}
	// Each drawn branch's open or merged pull request's number, by every name
	// its labels take: the open ones from gh, the merged ones from GitHub's
	// answers for the branches drawn and for the pull requests main names
	pullsByBranch() {
		const pulls = new Map();
		const base = this.state.base;
		const add = (name, number) => {
			if (!name || !number) return;
			for (const key of [name, withoutRemote(name, base), `${remoteOf(base)}/${withoutRemote(name, base)}`]) if (!pulls.has(key)) pulls.set(key, number);
		};
		if (this.openBranches.root === this.root() && this.openBranches.pulls) for (const [name, number] of this.openBranches.pulls) add(name, number);
		const ended = (this.ended && this.ended.root === this.root() && this.ended.pulls) || {};
		for (const [name, pull] of Object.entries(ended)) if (pull.state === "MERGED") add(name, pull.number);
		if (this.mergedPulls.root === this.root()) for (const pull of this.mergedPulls.pulls.values()) if (pull && pull.state === "MERGED") add(pull.headRefName, pull.number);
		return pulls;
	}
	// One load at a time: asked again while one runs, it loads once more after
	// it, so a change made meanwhile still shows, and every caller waiting then
	// gets that later list. `join` takes the running one's list instead, for a
	// view opening, which changes nothing
	load({ join } = {}) {
		if (join && this.running) return this.running;
		if (!this.running) return (this.running = this.fetch().finally(() => (this.running = undefined)));
		if (!this.again)
			this.again = this.running.then(() => {
				this.again = undefined;
				return this.load();
			});
		return this.again;
	}
	// A load 500 ms after the last of a run of git changes or window focuses
	soon() {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => ((this.view && this.view.visible) || this.overlay) && this.load(), 500);
	}
	// The path filter's search list, asked for once per load, with the file
	// open in the editor when it's one of this folder's
	async files() {
		const root = this.root();
		if (!root) return { files: [], current: undefined };
		if (!this.tracked || this.tracked.root !== root) this.tracked = { root, paths: trackedPaths(root) };
		const paths = await this.tracked.paths;
		const editor = vscode.window.activeTextEditor;
		const uri = editor && editor.document && editor.document.uri;
		const relative = uri && uri.scheme === "file" ? path.relative(root, uri.fsPath) : "";
		const current = relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative.split(path.sep).join("/") : undefined;
		return { files: paths, current };
	}
	async fetch() {
		this.tracked = undefined;
		const root = this.root();
		const [state, origin, printed] = root
			? await Promise.all([branchCommits(root).catch(() => ({ commits: [] })), gitOr(root, ["remote", "get-url", "origin"], ""), refsPrint(root)])
			: [{ commits: [] }, "", undefined];
		this.printed = printed;
		this.repo = github.parseRemote(origin);
		const { branch, base } = state;
		const onBase = !!(branch && base && base.replace(/^[^/]+\//, "") === branch);
		let list = { commits: [], more: false };
		let branches = [];
		// With no default branch, "Not on main yet" means nothing, so it's
		// dropped rather than shown as on
		if (!base && this.filter.branch === "ahead") {
			this.filter = { ...this.filter };
			delete this.filter.branch;
		}
		const filtered = searching(this.filter);
		let walk;
		let merged = [];
		let extra = [];
		let mainLine;
		let focused = new Set();
		if (root) {
			// Whichever branch is checked out, the default branch and this one, and
			// beside them the open pull requests' branches, the merged pull
			// requests' branches whose merge commit the last list showed, and the
			// local branches, the newest OPEN_BRANCHES of them; with no default
			// branch, HEAD. The branch filter narrows that to this branch, or to
			// its own commits
			if (base && this.filter.branch === "all") {
				const open = await this.branchesBeside(root, base);
				const local = await localBranches(root, base);
				merged = this.mergedBeside.root === root && this.mergedBeside.base === base ? this.mergedBeside.names : [];
				({ names: branches, extra } = besideBranches([...open, ...merged, ...local], branch, base));
				branches = await newestBranches(root, branches, (name) => this.tipOf(name) || name);
				extra = extra.filter((name) => branches.some((b) => withoutRemote(b, base) === withoutRemote(name, base)));
			}
			const refs = [...refsFor(this.filter, base, onBase, branches.map((name) => this.tipOf(name) || name), this.pull), ...extra];
			this.refs = refs;
			this.baseTip = base ? await gitOr(root, ["rev-parse", "--verify", "--quiet", `${onBase ? "HEAD" : base}^{commit}`], "") : "";
			// A new checkout, another branch or folder, gives the focus back to the
			// branch checked out and has the page put HEAD's row in the middle again
			const head = await gitOr(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], "");
			const checkout = `${root}\0${branch || head}`;
			// A detached HEAD moving forward, as each step of a rebase or
			// cherry-pick does, is still the same checkout
			const wasDetached = this.detached && this.detached.root === root ? this.detached.head : "";
			if (!branch && head && wasDetached && wasDetached !== head && this.checkout === `${root}\0${wasDetached}`) {
				const forward = (await gitOr(root, ["merge-base", "--is-ancestor", wasDetached, head], null)) !== null;
				if (forward) {
					this.checkout = checkout;
					if (this.focus) this.keepFocus(root);
				}
			}
			this.detached = branch ? undefined : { root, head };
			const moved = checkout !== this.checkout;
			if (moved) {
				// The window's first list takes the focus saved for this checkout,
				// so it stays on a reload of the window
				const saved = this.checkout === undefined ? this.savedFocus(root) : undefined;
				// The pages read for the last checkout aren't this one's
				if (this.checkout !== undefined) [this.skip, this.limit] = [0, PAGE];
				this.checkout = checkout;
				this.focus = saved && saved.checkout === checkout ? { name: saved.name } : undefined;
				if (!this.focus) this.keepFocus(root);
				this.centre = (this.centre || 0) + 1;
			}
			// Newer commits on the other branches can push HEAD below the first
			// page, so a list that isn't a search loads a window around it
			// instead: on a new checkout, and after a filter set back to one page
			if ((moved || this.findHead) && !filtered) {
				const at = head ? (await gitOr(root, ["rev-list", "--date-order", `--max-count=${WALK}`, ...refs, "--"], "")).split("\n").indexOf(head) : -1;
				if (at < 0) this.skip = 0;
				else if (at < this.skip || at >= this.skip + this.limit) this.windowAt(at);
			}
			this.findHead = false;
			if (filtered) this.skip = 0;
			list = await (filtered ? filteredCommits(root, refs, { ...this.filter, emails: this.emailsOf(this.filter.author) }, this.limit) : graphCommits(root, refs, this.limit, this.skip)).catch(() => ({
				commits: [],
				more: false,
			}));
			walk = leavesOut(this.filter) ? await walkOf(root, refs) : undefined;
			// The default branch's newest commit the list shows, or places its
			// lanes by above the ones it shows, down its own line, when its tip is
			// left out
			this.trunkTip = this.baseTip;
			const placed = [...(list.above || []), ...list.commits];
			if (this.baseTip && !placed.some((c) => c.sha === this.baseTip)) {
				const listed = new Set(placed.map((c) => c.sha));
				const line = (await gitOr(root, ["rev-list", "--first-parent", `--max-count=${WALK}`, this.baseTip, "--"], "")).split("\n");
				this.trunkTip = line.find((sha) => listed.has(sha)) || "";
			}
			// A merged pull request's commits were pushed to it, so with its branch
			// deleted on the remote they are merged rather than not pushed, on
			// whichever branch shows them
			const heads = this.mergedBeside.root === root && this.mergedBeside.base === base && this.mergedBeside.heads ? this.mergedBeside.heads : [];
			if (heads.length) {
				const onPulls = new Set((await gitOr(root, ["rev-list", `--max-count=${WALK}`, ...heads, "--not", "--remotes"], "")).split("\n"));
				for (const c of list.commits) if (!c.pushed && onPulls.has(c.sha)) c.merged = true;
			}
			// The default branch's own line, down its first parents: every other
			// commit is faint unless it's the focused branch's own, a branch merged
			// into main with a merge commit too. The local copy of the default
			// branch counts as it, so its commits not pushed yet, or left from
			// before its history was rewritten, are never faint
			if (base) {
				const local = withoutRemote(base, base);
				const own = local !== base && (await gitOr(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${local}^{commit}`], "")) ? [`refs/heads/${local}`] : [];
				const lines = await Promise.all([base, ...own].map((ref) => gitOr(root, ["rev-list", "--first-parent", `--max-count=${WALK}`, ref, "--"], "")));
				mainLine = new Set(lines.join("\n").split("\n").filter(Boolean));
			}
			focused = await this.focusedCommits(root, base);
		}
		// Rows are labelled with the default branch, the current one and the
		// branches drawn beside them. The lanes are named from the same labels
		const strip = (name) => withoutRemote(name, base);
		const labelled = new Set([branch, base && strip(base), ...branches.map(strip)].filter(Boolean));
		const drawnAt = new Map(branches.filter((name) => this.tipOf(name)).map((name) => [this.tipOf(name), name]));
		for (const c of [...(list.above || []), ...list.commits]) {
			const name = drawnAt.get(c.sha);
			if (name && !(c.refs || []).some((r) => r.name === name)) c.refs = [...(c.refs || []), { name, kind: "remote" }];
			c.refs = page.labelledRefs(c.refs, labelled);
		}
		// The list, the branch's own commits and the open branches change together
		this.state = state;
		this.branches = branches;
		this.shown = list.commits;
		this.above = list.above || [];
		this.keepStatuses();
		// How many commits there are in all comes after the rows, which never
		// wait on it; a search or filter's isn't counted
		const counting = (this.counting = !filtered && root && this.refs ? gitOr(root, ["rev-list", "--count", ...this.refs, "--"], "") : Promise.resolve(""));
		if (filtered || !root) this.total = undefined;
		counting.then((out) => {
			if (this.counting !== counting || filtered || !root) return;
			const total = Number(String(out).trim());
			if (Number.isFinite(total) && total !== this.total) {
				this.total = total;
				this.draw();
			}
		});
		this.walk = walk;
		this.more = list.more;
		this.mainLine = mainLine;
		this.focused = focused;
		if (!filtered)
			for (const c of this.shown) {
				page.authorsOf(c).forEach((p, i) => this.meet(p, i ? "coauthor" : "author"));
				this.meet(c.committer, "committer");
			}
		this.message = !root
			? "Open a folder to see its commits."
			: this.shown.length
				? undefined
				: filtering(this.filter)
					? "No commits match the search and filters."
					: `No commits on ${branch || "HEAD"}.`;
		const shown = new Set(this.shown.map((c) => c.sha));
		this.selection = this.selection.filter((sha) => shown.has(sha));
		this.describe();
		this.draw();
		// The checks and the branches' pull requests come after the rows, so the
		// rows never wait on GitHub
		this.signing = this.fetchSigners(root);
		this.checking = this.fetchStatuses();
		if (root && branches.length && this.repo)
			this.ending = this.fetchEnded(root, base, branches).then((changed) => changed && this.draw(), () => {});
		// A merged pull request's branch drawn from its merge commit on the
		// default branch the list shows needs the list loaded again with it,
		// whichever load found it and whichever branch is checked out
		if (root && base && this.filter.branch === "all" && !filtered && this.repo)
			this.merging = this.fetchMerged(root, base, base).then(
				() => (this.mergedBeside.names.join("\n") !== merged.join("\n") ? this.load() : undefined),
				() => {},
			);
		// With this branch alone shown, the merged pull requests aren't drawn,
		// but their commits this branch shows are marked merged, so the list is
		// loaded again only when what's known of them changed
		else if (root && base && !onBase && !filtered && this.repo)
			this.merging = this.fetchMerged(root, base, base).then(
				(changed) => (changed ? this.load() : undefined),
				() => {},
			);
		return this.state;
	}
	async fetchSigners(root) {
		const wanted = this.shown.map((c) => c.sha).filter((sha) => !(sha in this.signers));
		if (!root || !wanted.length) return;
		for (let i = 0; i < wanted.length; i += 100) Object.assign(this.signers, await localSigners(root, wanted.slice(i, i + 100)));
		if (!searching(this.filter)) for (const sha of wanted) this.meet(this.signers[sha], "signer");
		if (bySigner(this.filter) || wanted.some((sha) => this.signers[sha])) this.draw();
	}
	// Every pushed commit's checks and signature from GitHub, through gh, 50
	// commits a call, newest first. A commit whose checks have all finished is
	// asked once, one already being asked about isn't asked again, and one
	// whose checks are still running waits for its recheck, which `due` is
	async fetchStatuses(due = false) {
		clearTimeout(this.recheckTimer);
		const waiting = (s) => !due && s.state === "pending" && Date.now() - (s.at || 0) < this.recheckMs;
		const wanted = this.shown
			.filter((c) => c.pushed && !this.asking.has(c.sha) && !(this.statuses[c.sha] && (this.statuses[c.sha].final || waiting(this.statuses[c.sha]))))
			.map((c) => c.sha);
		for (let i = 0; i < wanted.length; i += 50) {
			const some = wanted.slice(i, i + 50);
			for (const sha of some) this.asking.add(sha);
			const answered = await this.fetchSomeStatuses(some).finally(() => some.forEach((sha) => this.asking.delete(sha)));
			if (answered === false) break;
		}
		this.recheck();
	}
	// Only the shown commits' answers stay in memory, the finished ones taken
	// from the file when there's none yet
	keepStatuses() {
		const kept = {};
		const commits = [...this.shown, ...[...this.revealed.values()].flat()];
		for (const { sha } of commits) {
			const status = this.statuses[sha] || this.saved.get(this.repo, sha);
			if (status) kept[sha] = status;
		}
		this.statuses = kept;
	}
	// The commits whose checks are still running are asked again after a
	// while, as long as the page shows
	recheck() {
		clearTimeout(this.recheckTimer);
		const running = this.shown.some((c) => c.pushed && this.statuses[c.sha] && this.statuses[c.sha].state === "pending");
		if (!running || !this.repo) return;
		this.recheckTimer = setTimeout(() => {
			if (quiet()) return this.recheck();
			if ((this.view && this.view.visible) || this.overlay) this.checking = this.fetchStatuses(true);
		}, this.recheckMs);
		if (this.recheckTimer.unref) this.recheckTimer.unref();
	}
	// GitHub not answering: the commits it hasn't answered for match neither
	// the signature nor the checks filter, and are asked again next time
	failedStatuses(wanted) {
		this.statusFailed = true;
		for (const sha of wanted) if (!this.statuses[sha]) this.statuses[sha] = { unknown: true, final: false };
		if (this.filter.signature || this.filter.checks) this.draw();
		return false;
	}
	async fetchSomeStatuses(wanted) {
		const repo = this.repo;
		const root = this.root();
		if (!repo || !root || !wanted.length) return false;
		const { err, out } = await this.gh("gh", ["api", "graphql", "-f", `query=${page.statusQuery(repo, wanted)}`], root);
		if (err) return this.failedStatuses(wanted);
		let answer;
		try {
			answer = JSON.parse(out).data.repository;
		} catch {
			return this.failedStatuses(wanted);
		}
		if (!answer) return this.failedStatuses(wanted);
		this.statusFailed = false;
		const found = {};
		// A commit GitHub has no answer for, such as one pushed only to another
		// remote, is asked no more
		wanted.forEach((sha, i) => {
			const status = page.statusOf(answer[`c${i}`]);
			found[sha] = status ? { ...status, final: status.state !== "pending", at: Date.now() } : { unknown: true, final: true };
		});
		Object.assign(this.statuses, found);
		this.saved.save(repo, found);
		if (!searching(this.filter)) for (const s of Object.values(found)) this.meet(s.signer, "signer");
		// The signature and checks filters drop the commits whose answers came
		// back the other way, so the rows are drawn again
		if (this.filter.signature || this.filter.checks || bySigner(this.filter) || Object.values(found).some((s) => s.signer)) return this.draw();
		this.post({ type: "statuses", statuses: found });
	}
}

// Where a file is or was on disk: a file's own address, or a commit's copy
// of it, which VS Code's Git and the Pull Requests view open a file deleted
// since from
function onDisk(uri) {
	if (uri.scheme === "file") return uri.fsPath;
	try {
		const query = JSON.parse(uri.query);
		if (uri.scheme === "git" && query.path) return query.path;
		if (uri.scheme === "pullRequests-git" && query.dir && query.file) return path.join(query.dir, query.file);
	} catch {}
	return "";
}

// The file a line-number menu item was opened on, else the one in front
const uriOf = (line) =>
	(line && line.uri) || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);

function activate(context) {
	useOverlayStore(context).catch(() => {});
	useLimitStore(context);
	const openProjectThere = () => Promise.resolve(vscode.commands.executeCommand("setContext", "betterGit.openProject", !!vscode.extensions.getExtension("justinkek.open-project-kek"))).catch(() => {});
	openProjectThere();
	if (vscode.extensions.onDidChange) context.subscriptions.push(vscode.extensions.onDidChange(openProjectThere));
	const annotations = new Annotations(context, githubUrl);
	const commits = new Commits(annotations.avatars, context.workspaceState, context.globalStorageUri && path.join(context.globalStorageUri.fsPath, CHECKS_FILE));
	commits.saved.tidy();
	const jobs = jobsOf(context);
	watchJobs(vscode, context, jobs);
	// A change of history, run where the window closing can't stop it
	const history = (job, label, params) => jobs.run({ module: require.resolve("./history-jobs"), job, params, label, lane: `history:${params.root}`, repo: params.root });
	const bySha = (sha) => commits.find(sha);
	const own = (sha) => commits.state.commits.some((c) => c.sha === sha);
	// Commits dragged onto another of the branch's own go just above it, or
	// below the oldest with `below`. Only the branch's own commits move, and a
	// drop on anything else moves nothing
	const move = async (moved, target, below) => {
		if (!target || !moved.every(own) || !own(target)) return;
		const order = reorder(commits.state.commits, moved, target, !!below);
		await run("Reordered", order === commits.state.commits ? [] : pickAll(order), "That order");
	};
	// A commit's changes, every file in one diff; with a path filter set, only
	// that file's or folder's, a single file in its own diff
	const openCommit = async (c) => {
		const root = commits.root();
		if (!c || !root) return;
		try {
			const wanted = commits.filter.path;
			let keep;
			let where;
			if (wanted) {
				const top = await git(root, ["rev-parse", "--show-toplevel"]);
				where = pathArgs(root, wanted);
				if (where.glob) {
					// The files the pattern matches in this commit, from the top folder
					const matched = new Set((await gitOr(root, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "-m", c.sha, "--", ...where.spec], "")).split("\n").filter(Boolean).map(shared.listedPath));
					keep = (from, to) => matched.has(from) || matched.has(to);
				} else {
					const name = c.pathAt || path.relative(top, path.join(root, where.spec[0]));
					keep = where.follow ? (from, to) => from === name || to === name : (from, to) => [from, to].some((f) => !name || f === name || f.startsWith(`${name}/`));
				}
			}
			const changes = await commitChanges(root, c, keep);
			if (wanted && !changes.length) return openCommitAll(c);
			if (!changes.length) return vscode.window.showInformationMessage(`${c.short} changes no files.`);
			const [[file, before, after]] = changes;
			// A pattern's files always open together, as the pattern may match more
			if (wanted && !where.glob && changes.length === 1 && before && after)
				return vscode.commands.executeCommand("vscode.diff", before, after, `${path.basename(file.fsPath)} (${c.short})`);
			await vscode.commands.executeCommand("vscode.changes", `${c.short} ${c.subject}`, changes);
		} catch (err) {
			vscode.window.showErrorMessage(`Couldn't open ${c.short}'s changes: ${err.message}`);
		}
	};
	// One file of a commit's changes in its own diff, from the list under the
	// commit's row
	const openChange = async (c, file) => {
		const root = commits.root();
		if (!c || !root || typeof file !== "string") return;
		try {
			const [change] = await commitChanges(root, c, (from, to) => to === file);
			if (!change) return;
			const [uri, before, after] = change;
			const title = `${path.basename(file)} (${c.short})`;
			if (before && after) return vscode.commands.executeCommand("vscode.diff", before, after, title);
			return vscode.commands.executeCommand("vscode.open", after || before);
		} catch (err) {
			vscode.window.showErrorMessage(`Couldn't open ${file} at ${c.short}: ${err.message}`);
		}
	};
	const openCommitAll = async (c) => {
		const changes = await commitChanges(commits.root(), c);
		if (!changes.length) return vscode.window.showInformationMessage(`${c.short} changes no files.`);
		await vscode.commands.executeCommand("vscode.changes", `${c.short} ${c.subject}`, changes);
	};
	// The pull-requests extension's overview when it's installed, else GitHub
	const openPullRequest = async (number) => {
		const known = await vscode.commands.getCommands(true);
		if (known.includes("pullRequests.openOverview")) return vscode.commands.executeCommand("pullRequests.openOverview", { number });
		if (commits.repo) await vscode.env.openExternal(vscode.Uri.parse(github.pullUrl(commits.repo, number)));
	};
	commits.onView = (view) =>
		context.subscriptions.push(
			// From the overlay, Escape closes it, and anything that leaves the
			// list closes it first
			view.webview.onDidReceiveMessage(async (msg) => {
				if (view === commits.overlay && (msg.type === "close" || LEAVES_LIST.has(msg.type))) commits.closeOverlay();
				if (msg.type === "ready") return commits.draw();
				if (msg.type === "select") return void (commits.selection = (msg.shas || []).filter((sha) => bySha(sha)));
				if (msg.type === "open") return openCommit(bySha(msg.sha));
				if (msg.type === "openChange") return openChange(bySha(msg.sha), msg.path);
				if (msg.type === "changes" && bySha(msg.sha) && commits.root())
					return commitFileList(commits.root(), bySha(msg.sha)).then(
						(files) => view.webview.postMessage({ type: "changes", sha: msg.sha, files }),
						(err) => view.webview.postMessage({ type: "changes", sha: msg.sha, problem: err.message }),
					);
				if (msg.type === "files") return commits.files().then((list) => view.webview.postMessage({ type: "files", ...list }));
				if (msg.type === "move") return move(msg.moved || [], msg.target, msg.below);
				if (msg.type === "pullRequest") return openPullRequest(Number(msg.number));
				if (msg.type === "focus") return commits.setFocus(typeof msg.branch === "string" ? msg.branch : undefined);
				if (msg.type === "focusPull") return commits.focusPull(Number(msg.number));
				if (msg.type === "details")
					return commits.details(String(msg.sha), msg.pull).then((details) => details && view.webview.postMessage({ type: "details", ...details }));
				if (msg.type === "filter") return commits.setFilter(msg.filter);
				if (msg.type === "more") return commits.showMore();
				if (msg.type === "newer") return commits.showNewer();
				if (msg.type === "goTo") return commits.goTo(msg.to === "main" ? "main" : "head");
				if (msg.type === "tags") return commits.tags().then((tags) => view.webview.postMessage({ type: "tags", tags }));
				if (msg.type === "goToTag" && typeof msg.name === "string") return commits.goToTag(msg.name);
				if (msg.type === "reveal") return commits.reveal(String(msg.key));
				if (msg.type === "conceal") return commits.conceal(String(msg.key));
				if (msg.type === "copy" && bySha(msg.sha)) {
					await vscode.env.clipboard.writeText(msg.sha);
					return void vscode.window.setStatusBarMessage(`Copied ${msg.sha}`, 3000);
				}
				if (msg.type === "browse" && commits.repo && bySha(msg.sha))
					return vscode.env.openExternal(vscode.Uri.parse(`${github.repoUrl(commits.repo)}/tree/${msg.sha}`));
			}),
			...(view.onDidChangeVisibility ? [view.onDidChangeVisibility(() => view.visible && commits.load({ join: true }))] : []),
		);
	const view = vscode.window.registerWebviewViewProvider(VIEW, commits, { webviewOptions: { retainContextWhenHidden: true } });

	// Runs a change after the checks: nothing in progress, no uncommitted
	// changes, the branch still where the list showed it, and a yes before
	// rewriting pushed commits. On a conflict the operation is aborted. Then
	// offers Undo, which by default puts this branch back where it was, and
	// only while nothing has moved it since
	const moved = () => {
		commits.load();
		return vscode.window.showErrorMessage("The branch changed since the list was drawn. It's refreshed now; try again.");
	};
	const change = async ({ rewrites = [], act, done, conflict, undo, head, movesOtherBranch }) => {
		const root = commits.root();
		if (!root) return;
		const reason = await blocked(root);
		if (reason) return vscode.window.showErrorMessage(reason);
		if (head && (await git(root, ["rev-parse", "HEAD"])) !== head) return moved();
		const pushed = rewrites.filter((c) => c.pushed).length;
		if (pushed) {
			if (!(await ask(vscode, `Rewrite ${pushed === 1 ? "1 pushed commit" : `${pushed} pushed commits`}?`, "Rewrite", "The branch then needs a force push, which you do yourself."))) return;
		}
		const before = await git(root, ["rev-parse", "HEAD"]);
		let result;
		try {
			result = await act(root);
		} catch (err) {
			await commits.load();
			if (err.busy) return vscode.window.showErrorMessage(err.message);
			if (err.stopped) return vscode.window.showErrorMessage(`${conflict || "That change"}: ${err.message}`);
			return vscode.window.showErrorMessage(
				err.conflicted && err.conflicted.length
					? `${conflict} conflicts in ${err.conflicted.join(", ")}, so it was undone. Nothing was changed.`
					: `That failed and was undone: ${err.message}`,
			);
		}
		const after = await git(root, ["rev-parse", "HEAD"]);
		const branch = await gitOr(root, ["symbolic-ref", "--quiet", "HEAD"], "");
		await commits.load();
		vscode.window.showInformationMessage(done, "Undo").then(async (pick) => {
			if (pick !== "Undo") return;
			const still =
				movesOtherBranch ||
				((await gitOr(root, ["rev-parse", "HEAD"], "")) === after && (await gitOr(root, ["symbolic-ref", "--quiet", "HEAD"], "")) === branch);
			if (!still) return vscode.window.showErrorMessage("The branch has moved since, so Undo would lose newer commits. Nothing was changed.");
			try {
				await (undo ? undo(root, before, result) : git(root, ["reset", "--keep", before]));
			} catch (err) {
				vscode.window.showErrorMessage(`Couldn't undo: ${err.message}`);
			}
			await commits.load();
		});
	};

	// What each rewrite is called while it runs
	const DOING = { Reordered: "Reordering", Squashed: "Squashing", Reworded: "Rewording" };
	// A rewrite of the branch through a rebase with these steps
	const run = async (done, steps, conflict = "That change") => {
		const drawn = commits.state.commits.map((c) => c.sha).join(" ");
		const { from, commits: list } = await commits.load();
		if (!from || !steps.length) return;
		// The steps name every commit the list showed; a commit made since
		// would be dropped by them
		if (list.map((c) => c.sha).join(" ") !== drawn) return moved();
		if (list.some((c) => c.parents.length > 1))
			return vscode.window.showErrorMessage("This branch has a merge commit, which a rebase would flatten. Nothing was changed.");
		const changing = rewritten(list, steps);
		if (!changing.length) return;
		await change({
			rewrites: changing,
			head: list[0].sha,
			act: (root) => history("rebase", `${DOING[done]} ${changing.length === 1 ? "1 commit" : `${changing.length} commits`}`, { root, from, steps }),
			done: `${done} ${changing.length === 1 ? "1 commit" : `${changing.length} commits`}.`,
			conflict,
		});
	};

	// A commit's whole message, subject and body
	const fullMessage = (c) => gitOr(commits.root(), ["log", "-1", "--format=%B", c.sha], c.subject);

	// The commits a command acts on: the selection when the right-clicked one
	// is in it, else that one, or the selection when run from a key
	const chosen = (item, items) => {
		const selection = commits.selection;
		const shas =
			items && items.length
				? items.map((c) => c.sha)
				: item && item.sha
					? selection.includes(item.sha)
						? selection
						: [item.sha]
					: selection;
		const picked = new Set(shas);
		const list = commits.shown.length ? commits.shown : commits.state.commits;
		return list.filter((c) => picked.has(c.sha));
	};
	// A rewrite takes only the branch's own commits; undefined when the
	// picked ones aren't all its own, which says so
	const chosenOwn = (item, items, what) => {
		const list = chosen(item, items);
		if (list.every((c) => own(c.sha))) return list;
		vscode.window.showInformationMessage(`Only this branch's own commits can be ${what}. Pick them in the branch's own list.`);
	};
	const plural = (n, word) => (n === 1 ? `1 ${word}` : `${n} ${word}s`);

	context.subscriptions.push(
		view,
		vscode.commands.registerCommand("betterGit.refresh", () => commits.load()),
		vscode.commands.registerCommand("betterGit.pickRepository", async () => {
			const current = commits.root();
			const picked = await vscode.window.showQuickPick(
				diskFolders().map((f) => ({ label: f.name || path.basename(f.uri.fsPath), description: f.uri.fsPath === current ? "shown now" : "", root: f.uri.fsPath })),
				{ placeHolder: "Show the commits of which repository?" },
			);
			if (picked) return commits.switchRoot(picked.root);
		}),
		vscode.window.onDidChangeActiveTextEditor((editor) => commits.followEditor(editor)),
		vscode.commands.registerCommand("betterGit.openOverlay", () => commits.openOverlay()),
		vscode.commands.registerCommand("betterGit.showPullRequestCommits", (pull) => commits.showPullRequest(pull)),
		vscode.commands.registerCommand("betterGit.search", () => commits.focusSearch()),
		vscode.commands.registerCommand("betterGit.squash", async (item, items) => {
			const list = chosenOwn(item, items, "squashed");
			if (!list) return;
			if (list.length < 2) return vscode.window.showInformationMessage("Select two or more commits to squash (Shift- or Cmd-click).");
			// The box takes one line, so it edits the subject; the body keeps every
			// squashed commit's message below it, as git's own squash does
			const oldestFirst = [...list].reverse();
			const messages = await Promise.all(oldestFirst.map((c) => fullMessage(c)));
			const subject = await vscode.window.showInputBox({
				title: `Squash ${list.length} commits`,
				prompt: "The squashed commit's subject. The commits' messages are kept below it.",
				value: oldestFirst[0].subject,
				validateInput: (v) => (v.trim() ? undefined : "The subject can't be empty"),
			});
			if (subject === undefined) return;
			const message = `${subject.trim()}\n\n${messages.map((m) => m.trim()).join("\n\n")}\n`;
			await run("Squashed", squashSteps(commits.state.commits, list.map((c) => c.sha), message));
		}),
		vscode.commands.registerCommand("betterGit.reword", async (item, items) => {
			const list = chosenOwn(item, items, "reworded");
			if (!list) return;
			if (list.length !== 1) return vscode.window.showInformationMessage("Select one commit to edit its message.");
			const c = list[0];
			// The box takes one line, so it edits the subject and the body stays
			const body = (await fullMessage(c)).split("\n").slice(1).join("\n").trim();
			const subject = await vscode.window.showInputBox({
				title: `Edit message of ${c.short}`,
				prompt: body ? "The commit's subject. Its body is kept." : "The commit's subject",
				value: c.subject,
				validateInput: (v) => (v.trim() ? undefined : "The subject can't be empty"),
			});
			if (subject === undefined || subject.trim() === c.subject) return;
			const message = body ? `${subject.trim()}\n\n${body}\n` : `${subject.trim()}\n`;
			await run("Reworded", rewordSteps(commits.state.commits, c.sha, message));
		}),
		vscode.commands.registerCommand("betterGit.reset", async (item, items) => {
			const [c] = chosenOwn(item, items, "reset to") || [];
			if (!c) return;
			const list = commits.state.commits;
			const newer = list.slice(0, list.findIndex((x) => x.sha === c.sha));
			if (!newer.length) return vscode.window.showInformationMessage(`${c.short} is already the latest commit.`);
			await change({
				rewrites: newer,
				head: list[0].sha,
				act: (root) => git(root, ["reset", "--mixed", "--quiet", c.sha]),
				done: `Reset to ${c.short}. The ${plural(newer.length, "commit")} after it are now uncommitted changes.`,
				// The changes are the newer commits' own, so going back is exact
				undo: (root, before) => git(root, ["reset", "--mixed", "--quiet", before]),
			});
		}),
		vscode.commands.registerCommand("betterGit.revert", async (item, items) => {
			const list = chosen(item, items);
			if (!list.length) return;
			await change({
				act: (root) => history("revert", `Reverting ${plural(list.length, "commit")}`, { root, shas: list.map((c) => c.sha) }),
				done: `Reverted ${plural(list.length, "commit")} with ${list.length === 1 ? "a new commit" : "new commits"}.`,
				conflict: "Reverting",
			});
		}),
		vscode.commands.registerCommand("betterGit.createBranch", async (item, items) => {
			const [c] = chosen(item, items);
			const root = commits.root();
			if (!c || !root) return;
			const name = await vscode.window.showInputBox({
				title: `Create branch from ${c.short}`,
				prompt: "The new branch's name",
				validateInput: async (v) => {
					if (!v.trim()) return "The name can't be empty";
					if (!(await gitOr(root, ["check-ref-format", "--branch", v.trim()], ""))) return "That isn't a valid branch name";
					if (await gitOr(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${v.trim()}`], "")) return "That branch already exists";
				},
			});
			if (!name) return;
			try {
				await git(root, ["branch", name.trim(), c.sha]);
			} catch (err) {
				return vscode.window.showErrorMessage(`Couldn't create the branch: ${err.message}`);
			}
			const pick = await vscode.window.showInformationMessage(`Created branch ${name.trim()} at ${c.short}.`, "Switch to It");
			if (pick !== "Switch to It") return;
			try {
				await git(root, ["switch", "--quiet", name.trim()]);
			} catch (err) {
				vscode.window.showErrorMessage(`Couldn't switch: ${err.message}`);
			}
			await commits.load();
		}),
		vscode.commands.registerCommand("betterGit.cherryPick", async (item, items) => {
			const list = chosen(item, items);
			const root = commits.root();
			if (!list.length || !root) return;
			const branches = await pickableBranches(root);
			if (!branches.length)
				return vscode.window.showInformationMessage("No other local branch to cherry-pick onto. A branch checked out in a worktree can't be picked.");
			const branch = await vscode.window.showQuickPick(branches, {
				title: `Cherry-pick ${plural(list.length, "commit")} onto`,
				placeHolder: "A local branch (branches checked out in a worktree aren't listed)",
			});
			if (!branch) return;
			await change({
				act: (root) => history("cherryPick", `Cherry-picking onto ${branch}`, { root, branch, shas: [...list].reverse().map((c) => c.sha) }),
				done: `Cherry-picked ${plural(list.length, "commit")} onto ${branch}.`,
				conflict: `Cherry-picking onto ${branch}`,
				movesOtherBranch: true,
				// The branch goes back, unless something has moved it since
				undo: (r, before, { old, now }) => git(r, ["update-ref", `refs/heads/${branch}`, old, now]),
			});
		}),
		vscode.commands.registerCommand("betterGit.copySha", async (item, items) => {
			const list = chosen(item, items);
			if (list.length) await vscode.env.clipboard.writeText(list.map((c) => c.sha).join("\n"));
		}),
		vscode.commands.registerCommand("betterGit.copySubject", async (item, items) => {
			const list = chosen(item, items);
			if (list.length) await vscode.env.clipboard.writeText(list.map((c) => c.subject).join("\n"));
		}),
		vscode.commands.registerCommand("betterGit.viewOnGitHub", async (item, items) => {
			const [c] = chosen(item, items);
			if (!c) return;
			const url = githubUrl(await gitOr(commits.root(), ["remote", "get-url", "origin"], ""), c.sha);
			if (!url) return vscode.window.showInformationMessage("This repository's origin isn't on GitHub.");
			await vscode.env.openExternal(vscode.Uri.parse(url));
		}),
		// The pull request a commit came in by or sits on, from its right-click
		// menu, which carries its number
		vscode.commands.registerCommand("betterGit.openPullRequestOnGitHub", async (item) => {
			const number = Number(item && item.betterGitPull);
			if (!number) return;
			const repo = github.parseRemote(await gitOr(commits.root(), ["remote", "get-url", "origin"], ""));
			if (!repo) return vscode.window.showInformationMessage("This repository's origin isn't on GitHub.");
			await vscode.env.openExternal(vscode.Uri.parse(github.pullUrl(repo, number)));
		}),
		// The same pull request in a worktree, by Open Project: an open one on
		// its branch, a merged or closed one at its last commit. One whose state
		// the menu didn't know is asked of GitHub first
		...[
			["betterGit.openPullRequestInWorktree", false],
			["betterGit.openPullRequestInWorktreeAtLastCommit", true],
		].map(([command, ended]) =>
			vscode.commands.registerCommand(command, async (item) => {
				const number = Number(item && item.betterGitPull);
				if (!number) return;
				const repo = github.parseRemote(await gitOr(commits.root(), ["remote", "get-url", "origin"], ""));
				if (!repo) return vscode.window.showInformationMessage("This repository's origin isn't on GitHub.");
				if (!(await vscode.commands.getCommands(true)).includes("openProject.openPullRequest"))
					return vscode.window.showInformationMessage("Opening a pull request in a worktree needs the Open Project extension.");
				const known = item.betterGitPullOpen || item.betterGitPullEnded;
				const state = ended || known ? undefined : await commits.pullState(number);
				const merged = ended || (!known && (state === "MERGED" || state === "CLOSED"));
				return vscode.commands.executeCommand("openProject.openPullRequest", { html_url: github.pullUrl(repo, number), merged });
			}),
		),
		// IntelliJ's Annotate on the line numbers' right-click menu: a date and
		// author column before each line (see blame.js)
		vscode.commands.registerCommand("betterGit.annotate", (line) => annotations.open(uriOf(line))),
		vscode.commands.registerCommand("betterGit.closeAnnotations", (line) => annotations.close(uriOf(line))),
		// The same blame for the rendered Markdown page, by line from 1
		vscode.commands.registerCommand("betterGit.blameLines", (uri, text) =>
			blameLines(uri.fsPath, text, annotations.avatars),
		),
		// IntelliJ's Show History: the Commits view with the file as its path
		// filter. A file outside the folder VS Code has open goes to VS Code's
		// Timeline, which lists the commits that touched the file in front
		vscode.commands.registerCommand("betterGit.showHistory", async (target) => {
			// A file's menus pass its address, the line numbers' menu the line and its file
			const uri = (target && target.uri ? target.uri : target) || uriOf();
			const root = commits.root();
			const file = uri && onDisk(uri);
			const relative = file && root ? path.relative(root, file) : "";
			if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
				await vscode.commands.executeCommand(`${VIEW}.focus`);
				// The file's whole history: every other filter comes off
				return commits.setFilter({ path: relative.split(path.sep).join("/") });
			}
			const editor = vscode.window.activeTextEditor;
			if (uri && !(editor && editor.document.uri.toString() === uri.toString()))
				await vscode.commands.executeCommand("vscode.open", uri);
			await vscode.commands.executeCommand("timeline.focus");
		}),
		vscode.window.onDidChangeWindowState((e) => e.focused && commits.view && commits.view.visible && commits.soon()),
		{ dispose: () => (clearTimeout(commits.timer), clearTimeout(commits.redrawTimer), clearTimeout(commits.recheckTimer), clearTimeout(commits.changeTimer)) },
	);

	// VS Code's Git extension says when the repository changes: a commit,
	// checkout, fetch or rebase made anywhere, and also each file saved, which
	// changed() tells apart by the refs
	const gitExtension = vscode.extensions.getExtension && vscode.extensions.getExtension("vscode.git");
	if (gitExtension)
		Promise.resolve(gitExtension.isActive ? gitExtension.exports : gitExtension.activate())
			.then((exports) => {
				const api = exports.getAPI(1);
				const watch = (repo) => context.subscriptions.push(repo.state.onDidChange(() => commits.changed(repo.rootUri && repo.rootUri.fsPath)));
				api.repositories.forEach(watch);
				context.subscriptions.push(api.onDidOpenRepository(watch));
			})
			.catch(() => {});

	followLine(context);
	commits.load();
	return { commits, move, openCommit, annotations };
}

module.exports = { activate, deactivate() {}, commitFileList, refsFor, newestBranches, commitTimes, pathArgs, trackedPaths, branchCommits, commitChanges, reorder, squashSteps, rewordSteps, rewritten, todoText, rebase, blocked, githubUrl };
