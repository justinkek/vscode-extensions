// The Commits page's rows, drawn as GitHub's pull request commits
// page draws them: grouped by day, each with its authors' avatars, its pull
// request, its checks and its short commit ID

const { CHECK_STATES, CHECK_STATE_CSS } = require("../shared/check-states");
const { TIP_CSS, TIP_SCRIPT } = require("../shared/tooltip");
const shared = require("../shared/ago");

// "Commits on Oct 30, 2026", in local time
function dayHeading(seconds) {
	const date = new Date(seconds * 1000);
	return `Commits on ${date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
}

// "Nov 4", with its year when that isn't the year of `beside`
function shortDay(seconds, beside) {
	const date = new Date(seconds * 1000);
	const sameYear = date.getFullYear() === new Date(beside * 1000).getFullYear();
	return date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

// How long ago a unix time was, as every extension words it (see
// shared/ago.js): "just now", "5 minutes ago", "yesterday", "on 3 Nov"
const relative = (seconds, now = Date.now() / 1000) => shared.ago(seconds * 1000, now * 1000);

// A subject ending "(#287)" as its text and pull request number
function splitSubject(subject) {
	const match = subject.match(/^(.*?)\s*\(#(\d+)\)\s*$/);
	return match ? { text: match[1], pr: Number(match[2]) } : { text: subject, pr: undefined };
}

// The people in Co-authored-by trailers, each "Name <email>", as { name, email }
function coAuthors(trailers) {
	return String(trailers || "")
		.split("\x1d")
		.map((line) => line.trim().match(/^(.*?)\s*<([^>]*)>$/))
		.filter(Boolean)
		.map(([, name, email]) => ({ name: name.trim(), email: email.trim() }));
}

// "Sam", "Sam and Mo", "Sam, Mo and Ari"
function names(list) {
	if (list.length < 2) return list.join("");
	return `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

// The commit's author then each co-author, once each by email
function authorsOf(commit) {
	const seen = new Set();
	return [{ name: commit.author, email: commit.email || "" }, ...(commit.coAuthors || [])].filter((p) => {
		const key = (p.email || p.name).toLowerCase();
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

// The person a signature names: "Name <email>", an email, or a name
function signerOf(text) {
	const value = String(text || "").trim();
	if (!value) return undefined;
	const match = value.match(/^(.*?)\s*<([^>]*)>$/);
	if (match) return { name: match[1].trim() || match[2].trim(), email: match[2].trim() };
	return { name: value, email: value.includes("@") ? value : "" };
}

// The GitHub login a person carries: the one GitHub named, or the one in a
// GitHub noreply address
function loginOf(person) {
	if (person.login) return String(person.login).toLowerCase();
	const match = String(person.email || "").match(/^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/i);
	return match ? match[1].toLowerCase() : "";
}
const bare = (text) =>
	String(text || "")
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "");
// One person under two addresses: the same email, the same GitHub login, a
// login matching the other's name with its spaces taken out, or the same name
// ignoring case when no login tells them apart
const samePerson = (a, b) => {
	if (a.email && b.email && a.email.toLowerCase() === b.email.toLowerCase()) return true;
	const [la, lb] = [loginOf(a), loginOf(b)];
	if (la && lb) return la === lb;
	if (la && bare(b.name) === la) return true;
	if (lb && bare(a.name) === lb) return true;
	return !!bare(a.name) && String(a.name).trim().toLowerCase() === String(b.name).trim().toLowerCase();
};
// Of two names for one person, the fuller
const fuller = (a, b) => (String(b || "").trim().length > String(a || "").trim().length ? b : a);

// The committer and the signer, each when they aren't the author, as
// { name, email, roles }; GitHub's own when it merged on the website is left out
function othersOf(commit, signer) {
	const author = { name: commit.author, email: commit.email || "" };
	const out = [];
	const add = (person, role) => {
		if (!person || !person.name || /^noreply@github\.com$/i.test(person.email || "") || samePerson(person, author)) return;
		const same = out.find((o) => samePerson(o, person));
		if (same) same.roles.push(role);
		else out.push({ name: person.name, email: person.email || "", roles: [role] });
	};
	add(commit.committer, "committed");
	add(signer, "signed");
	return out;
}

// Everyone a commit names, once each, as { name, email, roles }: the author,
// each co-author, then the committer and the signer, each role added to the
// person already listed when it's theirs. GitHub's own committer when it
// merged on the website is left out
function peopleOf(commit, signer) {
	const out = authorsOf(commit).map((p, i) => ({ name: p.name, email: p.email, roles: [i ? "co-author" : "author"] }));
	for (const [person, role] of [
		[commit.committer, "committer"],
		[signer, "signer"],
	]) {
		if (!person || !person.name || /^noreply@github\.com$/i.test(person.email || "")) continue;
		const same = out.find((o) => samePerson(o, person));
		if (same) {
			same.roles.push(role);
			same.name = fuller(same.name, person.name);
		} else out.push({ name: person.name, email: person.email || "", roles: [role] });
	}
	return out;
}

// The refs git log's %D names with --decorate=full, as { name, kind } with
// kind "head", "local", "remote" or "tag", HEAD first. A remote's own HEAD
// and refs that aren't branches or tags are left out
function parseRefs(decoration) {
	const out = [];
	for (const part of String(decoration || "").split(", ")) {
		const text = part.trim();
		if (!text) continue;
		const arrow = text.match(/^HEAD -> (.*)$/);
		const ref = arrow ? arrow[1] : text;
		if (arrow || text === "HEAD") out.push({ name: "HEAD", kind: "head" });
		if (ref === "HEAD") continue;
		let m;
		if ((m = ref.match(/^refs\/heads\/(.+)$/))) out.push({ name: m[1], kind: "local" });
		else if ((m = ref.match(/^refs\/remotes\/(.+)$/)) && !/\/HEAD$/.test(m[1])) out.push({ name: m[1], kind: "remote" });
		else if ((m = ref.match(/^tag: refs\/tags\/(.+)$/))) out.push({ name: m[1], kind: "tag" });
	}
	const rank = { head: 0, local: 1, remote: 2, tag: 3 };
	return out.sort((a, b) => rank[a.kind] - rank[b.kind]);
}

// The refs a row is labelled with: HEAD, tags, and only the branches named
// in `branches`, each as a local branch or any remote's copy of it
function labelledRefs(refs, branches) {
	return (refs || []).filter((r) => r.kind === "head" || r.kind === "tag" || branches.has(r.kind === "remote" ? r.name.replace(/^[^/]+\//, "") : r.name));
}

// A remote's copy of a local branch at the same commit folds into the local
// branch's label, which names the remotes it's also on as `remotes`
function foldRemoteCopies(refs) {
	const list = refs || [];
	const branchOfRemote = (r) => r.name.slice(r.name.indexOf("/") + 1);
	const locals = new Set(list.filter((r) => r.kind === "local").map((r) => r.name));
	return list
		.filter((r) => !(r.kind === "remote" && locals.has(branchOfRemote(r))))
		.map((r) => {
			if (r.kind !== "local") return r;
			const remotes = list.filter((o) => o.kind === "remote" && branchOfRemote(o) === r.name).map((o) => o.name.slice(0, o.name.indexOf("/")));
			return remotes.length ? { ...r, remotes } : r;
		});
}

// The branch a commit is the tip of: its first local branch, else its first
// remote one, else undefined
function branchOf(commit) {
	const refs = (commit && commit.refs) || [];
	const ref = refs.find((r) => r.kind === "local") || refs.find((r) => r.kind === "remote");
	return ref && ref.name;
}

// Every branch a commit is the tip of, as its line's tooltip lists them: local
// ones first, a remote copy of one left out
function branchesAt(commit) {
	const refs = foldRemoteCopies(commit && commit.refs);
	return [...refs.filter((r) => r.kind === "local"), ...refs.filter((r) => r.kind === "remote")].map((r) => r.name);
}

// The branches a merge commit's subject says it merged, one for each parent
// after its first, as git and GitHub write it, without the remote: none for a
// subject someone wrote, or one naming a commit or tag
function mergedBranches(subject) {
	const text = String(subject || "");
	const pull = text.match(/^Merge pull request #\d+ from [^/\s]+\/(\S+)/);
	if (pull) return [pull[1]];
	const merge = text.match(/^Merge (remote-tracking )?branch(?:es)? ('[^']+'(?:(?:, | and )'[^']+')*)/);
	if (!merge) return [];
	return [...merge[2].matchAll(/'([^']+)'/g)].map(([, name]) => (merge[1] ? name.replace(/^[^/]+\//, "") : name));
}

// The last column the graph draws: every branch has a column of its own up
// to here, and only lanes past it share this one, so a page with 40
// branches side by side stays narrower than its rows
const LANES = 39;
// How many colours the lanes take in turn
const COLOURS = 6;
// The default branch's own colour, which no other lane takes
const TRUNK_COLOUR = "main";
// The colour of a branch whose pull request is merged or closed
const ENDED_COLOUR = "ended";

const freeLane = (open) => {
	const i = open.indexOf(null);
	return i < 0 ? open.length : i;
};

// The graph beside each commit, in list order, as git log --graph draws it,
// from each commit's parents. Each row is { lane, colour, top, bottom }: the
// commit's dot sits in column `lane`; `top` holds the lines from the row's
// top edge down to the dot, `bottom` the lines from the dot's height down to
// the row's bottom edge, each [from, to, colour] in columns, then the branch
// the lane leads up to when it's known. A line from one column to another is
// a merge or a branch. A row whose lane leads to a known branch carries it as
// `branch`. Lanes past `cap` share column `cap`. `width` is the most columns
// any row needs. `trunk`, { sha, name }, keeps the first column for the
// default branch from that commit down, drawing nothing in it above the
// commit, so a branch off it has a lane of its own even on a straight line.
// That lane takes the default branch's own colour and name all the way down.
// `ended` maps a branch's name to its pull request when that is merged or
// closed, as endedBranches takes it. `solid`, a commit's SHA to whether it is
// drawn in full, dims every line that leaves or reaches a commit that isn't:
// such a line carries `true` sixth, after its name and whether it's dotted.
// A line's tooltip, when it says other than that name, is seventh, and a
// row's is its `tip`: several branches at the lane's tip, or, for a lane with
// no branch at its tip, the branch the merge it comes from names
function lanes(commits, cap = LANES, { trunk, ended, solid } = {}) {
	const open = [];
	let colours = 0;
	let width = 0;
	const rows = [];
	if (trunk && commits.some((c) => c.sha === trunk.sha)) open[0] = { sha: trunk.sha, colour: TRUNK_COLOUR, name: trunk.name, kept: true, trunk: true };
	const fit = (i) => Math.min(i, cap);
	// The default branch's own line is never faint
	const seg = (from, to, colour, name, dotted, dim, tip) =>
		tip && tip !== name
			? [from, to, colour, name || "", !!dotted, !!dim && colour !== TRUNK_COLOUR, tip]
			: dim && colour !== TRUNK_COLOUR ? [from, to, colour, name || "", !!dotted, true] : dotted ? [from, to, colour, name || "", true] : name ? [from, to, colour, name] : [from, to, colour];
	// A line from a child down to its parent is dimmed unless both are drawn in full
	const dims = (child, parent) => !!solid && !(solid(child) && solid(parent));
	const squeeze = (lines) => {
		const seen = new Set();
		return lines
			.map(([from, to, colour, name, dotted, dim, tip]) => seg(fit(from), fit(to), colour, name, dotted, dim, tip))
			.filter((line) => !seen.has(line.join()) && seen.add(line.join()));
	};
	const labelled = new Map(commits.filter((c) => branchOf(c)).map((c) => [c.sha, c]));
	for (const c of commits) {
		const before = open.slice();
		let lane = open.findIndex((l) => l && l.sha === c.sha);
		if (lane < 0) {
			lane = freeLane(open);
			open[lane] = { sha: c.sha, colour: colours++ % COLOURS };
		}
		// A lane is named after the branch at each tip it passes, so below the
		// commit a branch left main at, the lane is main's
		const onTrunk = !!open[lane].trunk;
		const name = onTrunk ? open[lane].name : branchOf(c) || open[lane].name;
		const tip = onTrunk ? open[lane].name : branchOf(c) ? branchesAt(c).join(", ") : open[lane].tip;
		const colour = open[lane].colour;
		const top = [];
		// A lane joining this commit's from another column keeps its own name
		before.forEach(
			(l, i) => l && !l.kept && top.push(seg(i, l.sha === c.sha ? lane : i, l.colour, l.sha === c.sha && i === lane ? name : l.name, l.dotted, dims(l.from, l.sha), l.sha === c.sha && i === lane ? tip : l.tip)),
		);
		// Every other lane waiting on this commit ends here
		open.forEach((l, i) => {
			if (l && l.sha === c.sha && i !== lane) open[i] = null;
		});
		const bottom = [];
		open.forEach((l, i) => l && !l.kept && i !== lane && bottom.push(seg(i, i, l.colour, l.name, l.dotted, dims(l.from, l.sha), l.tip)));
		const parents = (c.parents || []).filter(Boolean);
		const dottedTo = (p) => !!(c.dotted && c.dotted.includes(p));
		if (parents.length) {
			const dotted = dottedTo(parents[0]) ? { dotted: true } : {};
			const tipped = tip ? { tip } : {};
			open[lane] = name ? { sha: parents[0], from: c.sha, colour, name, ...tipped, ...(onTrunk ? { trunk: true } : {}), ...dotted } : { sha: parents[0], from: c.sha, colour, ...tipped, ...dotted };
			bottom.push(seg(lane, lane, colour, name, dottedTo(parents[0]), dims(c.sha, parents[0]), tip));
			const merged = mergedBranches(c.subject);
			const others = parents.slice(1);
			for (const [at, p] of others.entries()) {
				let j = open.findIndex((l) => l && l.sha === p);
				// A merge of the default branch draws its kept lane from here down
				if (j >= 0 && open[j].kept) open[j] = { ...open[j], kept: false, from: c.sha };
				if (j < 0) {
					j = freeLane(open);
					// A line over left-out commits may lead past the branch merged
					const label = labelled.has(p) ? branchesAt(labelled.get(p)).join(", ") : merged.length === others.length && !dottedTo(p) ? merged[at] : undefined;
					open[j] = { sha: p, from: c.sha, colour: colours++ % COLOURS, ...(label ? { tip: label } : {}), ...(dottedTo(p) ? { dotted: true } : {}) };
				}
				bottom.push(seg(lane, j, open[j].colour, open[j].name, dottedTo(p), dims(c.sha, p), open[j].tip));
			}
		} else open[lane] = null;
		while (open.length && !open.at(-1)) open.pop();
		const row = { lane: fit(lane), colour, top: squeeze(top), bottom: squeeze(bottom) };
		if (name) row.branch = name;
		if (tip && tip !== name) row.tip = tip;
		if (solid && !solid(c.sha)) row.dim = true;
		for (const [from, to] of [...row.top, ...row.bottom, [row.lane, row.lane]]) width = Math.max(width, from + 1, to + 1);
		rows.push(row);
	}
	width = Math.max(width, endedBranches(commits, rows, ended, cap));
	return { rows, width: Math.max(width, 1) };
}

// The graph of `commits` laid out under the newer ones `above` it that the
// list hasn't loaded: those place the lanes and draw nothing, and each line
// coming down from them into the first row is dotted
function graphBelow(above, commits, options, cap = LANES) {
	if (!above.length) return lanes(commits, cap, options);
	const all = lanes([...above, ...commits], cap, options);
	const rows = all.rows.slice(above.length);
	const dotted = ([from, to, colour, name, , dim, tip]) => (tip ? [from, to, colour, name, true, dim, tip] : dim ? [from, to, colour, name || "", true, true] : [from, to, colour, name || "", true]);
	if (rows.length) rows[0] = { ...rows[0], top: rows[0].top.map(dotted) };
	return { rows, width: all.width };
}

// How many left-out commits one dotted line passes before it stops looking
// and runs off the bottom
const HIDDEN_WALK = 1000;

// The commits in `commits` ordered as `walk.order` lists them, sha to index,
// the ones it doesn't list kept after them in their own order
function byWalk(commits, order) {
	const at = (c) => (order.has(c.sha) ? order.get(c.sha) : Infinity);
	return commits
		.map((c, i) => [c, i])
		.sort(([a, i], [b, j]) => at(a) - at(b) || i - j)
		.map(([c]) => c);
}

// The commits a filter keeps, each joined to its nearest kept ancestors:
// down each parent, then down first parents, through `walk.parents`, sha to
// parents. A join that passes left-out commits is in the commit's `dotted`,
// and the commits it passes are a gap, { key, child, target, hidden, more,
// before }: `more` when the walk stopped before a kept commit, so the line
// runs off the bottom, and `before` the kept commit the left-out ones sit
// above, undefined below them all. A left-out commit is in one gap only: a
// walk reaching another's joins that one's kept commit
function joinHidden(commits, walk, cap = HIDDEN_WALK) {
	const kept = new Set(commits.map((c) => c.sha));
	const claimed = new Map();
	const gaps = [];
	const joined = commits.map((c) => {
		const parents = [];
		const dotted = [];
		for (const p of walk.parents.get(c.sha) || c.parents || []) {
			const hidden = [];
			let at = p;
			let target;
			let more = false;
			for (;;) {
				if (kept.has(at)) {
					target = at;
					break;
				}
				if (claimed.has(at)) {
					target = claimed.get(at).target;
					break;
				}
				const up = walk.parents.get(at);
				if (!up || hidden.length >= cap) {
					[target, more] = [at, true];
					break;
				}
				hidden.push(at);
				if (!up.length) {
					target = at;
					break;
				}
				at = up[0];
			}
			if (!parents.includes(target)) parents.push(target);
			if ((more || hidden.length || target !== p) && !dotted.includes(target)) dotted.push(target);
			if (!hidden.length) continue;
			const gap = { key: hidden[0], child: c.sha, target, hidden, more };
			for (const sha of hidden) claimed.set(sha, gap);
			gaps.push(gap);
		}
		return { ...c, parents, ...(dotted.length ? { dotted } : {}) };
	});
	const index = (sha) => (walk.order.has(sha) ? walk.order.get(sha) : Infinity);
	for (const gap of gaps) {
		const next = joined.find((c) => index(c.sha) > index(gap.key));
		gap.before = next && next.sha;
	}
	return { commits: joined, gaps };
}

// A row's columns in use: its dot's, and every line's at its top or bottom
// edge, as `edge` "top" or "bottom" asks, or at either when it's undefined
function usedColumns(row, edge) {
	const used = new Set([row.lane]);
	if (edge !== "bottom") for (const [from, to] of row.top) used.add(from).add(to);
	if (edge !== "top") for (const [from, to] of row.bottom) used.add(from).add(to);
	for (const [x1, y1, x2, y2] of row.dashed || []) {
		if (edge === undefined || y1 === edge || y1 === "dot") used.add(x1);
		if (edge === undefined || y2 === edge || y2 === "dot") used.add(x2);
	}
	return used;
}

// The branches whose pull request was merged or closed, greyed out: their
// rows and lines take ENDED_COLOUR, and the row at the branch's tip carries
// `ended`, { state, number }. A merged one is joined by a dashed line to the
// commit it was merged as, in `dashed` on each row the line crosses as
// [x1, y1, x2, y2, title] with each y "top", "dot" or "bottom"; with that
// commit not in the list, the line runs off the bottom. Returns the columns
// the lines need
function endedBranches(commits, rows, ended, cap) {
	let width = 0;
	if (!ended || !ended.size) return width;
	const endedOf = (name) => (name ? ended.get(name) : undefined);
	for (const row of rows) {
		if (endedOf(row.branch)) row.colour = ENDED_COLOUR;
		for (const line of [...row.top, ...row.bottom]) if (endedOf(line[3])) line[2] = ENDED_COLOUR;
	}
	for (const [name, pull] of ended) {
		const tip = commits.findIndex((c, i) => rows[i].branch === name && (c.refs || []).some((r) => r.name === name));
		if (tip < 0 || rows[tip].ended) continue;
		rows[tip].ended = { state: pull.state, number: pull.number };
		if (pull.state !== "MERGED") continue;
		const title = `${name}, squashed into #${pull.number}`;
		const into = pull.mergeCommit ? commits.findIndex((c) => c.sha === pull.mergeCommit) : -1;
		if (into === tip) continue;
		const up = into >= 0 && into < tip;
		const [first, last] = up ? [into, tip] : [tip, into > tip ? into : rows.length - 1];
		// The first column free from the tip to the merge commit, from the tip's own
		const between = (k) => rows.slice(first + 1, last).every((r) => !usedColumns(r).has(k));
		const free = up
			? (k) => between(k) && (k === rows[tip].lane || !usedColumns(rows[tip], "top").has(k)) && !usedColumns(rows[into], "bottom").has(k)
			: (k) => between(k) && !usedColumns(rows[tip], "bottom").has(k) && (last === tip || !usedColumns(rows[last], into === last ? "top" : undefined).has(k));
		let k = rows[tip].lane;
		while (k < cap && !free(k)) k++;
		const add = (i, segment) => (rows[i].dashed = rows[i].dashed || []).push([...segment, title]);
		if (up) {
			add(tip, [rows[tip].lane, "dot", k, "top"]);
			for (let i = into + 1; i < tip; i++) add(i, [k, "top", k, "bottom"]);
			add(into, [k, "bottom", rows[into].lane, "dot"]);
		} else {
			add(tip, [rows[tip].lane, "dot", k, "bottom"]);
			for (let i = tip + 1; i < last; i++) add(i, [k, "top", k, "bottom"]);
			if (last > tip) add(last, into === last ? [k, "top", rows[into].lane, "dot"] : [k, "top", k, "bottom"]);
		}
		width = Math.max(width, k + 1);
	}
	return width;
}

// The page's rows, newest first, grouped under each day's heading, each with
// its piece of the graph. A heading carries the lanes passing it, each
// [column, colour]. `own` is the branch's own commits, which alone can be
// rewritten; without it every commit is. With `graph` false, no row or
// heading carries any of the graph. `trunk` is lanes' own, and its commit
// is marked as the one the branch left `trunk.name` at. `solid` is lanes'
// own: a commit it doesn't draw in full is `dim`. `pulls` maps a branch's
// name to its open or merged pull request's number: a commit on that
// branch's lane carries it as `pull`, and the branch's newest commit as
// `branchPull` too when its subject doesn't name it already. `pullStates`
// maps a pull request's number to the state GitHub gave it: a commit whose
// `pull` is open carries `pullOpen`, one merged or closed `pullEnded`, and one
// whose state isn't known yet neither. `above` holds the newer commits the
// list hasn't loaded, each { sha, parents, refs }: they place the lanes but
// draw no row, so the lines coming down from them start dotted at the first
// row. `laid` is graphBelow's answer for these commits when the caller has it
// already
function groups(commits, avatar = () => undefined, now = Date.now() / 1000, own, { graph: drawGraph = true, trunk, forkedAt, ended, solid, pulls, pullStates = new Map(), signers = {}, gaps = [], mergedFrom = new Map(), above = [], laid } = {}) {
	const out = [];
	const graph = drawGraph ? (laid || graphBelow(above, commits, { trunk, ended, solid })).rows : commits.map(() => undefined);
	// A heading carries the lanes and the dashed lines passing into the row
	// below it, each [column, colour], with `true` after a dashed one,
	// `false, true` after a dotted one, `true` fifth after a dimmed one, and
	// its tooltip sixth
	const lane = (column, colour, dotted, dim, tip) => (tip ? [column, colour, false, !!dotted, !!dim, tip] : dim ? [column, colour, false, !!dotted, true] : dotted ? [column, colour, false, true] : [column, colour]);
	const through = (row) =>
		row
			? [
					...row.top.map(([from, , colour, name, dotted, dim, tip]) => lane(from, colour, dotted, dim, tip || name)),
					...(row.dashed || []).filter((d) => d[1] === "top" || d[3] === "top").map((d) => [d[1] === "top" ? d[0] : d[2], ENDED_COLOUR, true, false, false, d[4]]),
				]
			: [];
	// The lanes leaving the bottom of the last row, for a row below it
	const below = (row) => (row ? row.bottom.map(([, to, colour, name, dotted, dim, tip]) => lane(to, colour, dotted, dim, tip || name)) : []);
	// The pull request of the branch a commit's lane leads to, never the
	// default branch's
	const pullOfLane = (c, row) => {
		const name = row ? row.branch : branchOf(c);
		if (!pulls || !name || (trunk && name === trunk.name) || (row && row.colour === TRUNK_COLOUR)) return undefined;
		return pulls.get(name) || pulls.get(name.replace(/^[^/]+\//, ""));
	};
	// Each commit's heading is its own day, or the newest day of a commit below
	// it, so one written before its neighbours doesn't start a heading of its
	// own above theirs; it shows the day it was written instead
	const dayOf = (seconds) => new Date(seconds * 1000).setHours(0, 0, 0, 0) / 1000;
	const headingDays = [];
	for (let i = commits.length - 1; i >= 0; i--) headingDays[i] = Math.max(dayOf(commits[i].time), i + 1 < commits.length ? headingDays[i + 1] : -Infinity);
	// Each pull request's label shows once, on the newest commit of its branch
	const pullShown = new Set();
	commits.forEach((c, index) => {
		const heading = dayHeading(headingDays[index]);
		const written = dayOf(c.time) < headingDays[index] ? { written: shortDay(c.time, headingDays[index]) } : {};
		if (!out.length || out.at(-1).heading !== heading) out.push({ heading, commits: [], through: through(graph[index]) });
		const { text, pr } = splitSubject(c.subject);
		// The byline names each person once, by the fuller of the names they go
		// by, the author's own committing and signing left unsaid
		const everyone = peopleOf(c, signers[c.sha]);
		const people = everyone.filter((p) => p.roles.includes("author") || p.roles.includes("co-author"));
		const others = everyone
			.filter((p) => !p.roles.includes("author"))
			.map((p) => ({ name: p.name, roles: p.roles.filter((r) => r === "committer" || r === "signer").map((r) => (r === "committer" ? "committed" : "signed")) }))
			.filter((p) => p.roles.length);
		const onBranch = pullOfLane(c, graph[index]);
		const pull = pullNumberOf(c.subject) || onBranch;
		const endedHere = graph[index] && graph[index].ended;
		const branchPull = onBranch && !pr && !pullShown.has(onBranch) && !(endedHere && endedHere.number === onBranch) ? onBranch : undefined;
		if (onBranch) pullShown.add(onBranch);
		out.at(-1).commits.push({
			sha: c.sha,
			short: c.short,
			subject: text,
			pr,
			...(pull ? { pull } : {}),
			...(pull && pullStates.get(pull) === "OPEN" ? { pullOpen: true } : {}),
			...(pull && (pullStates.get(pull) === "MERGED" || pullStates.get(pull) === "CLOSED") ? { pullEnded: true } : {}),
			...(branchPull ? { branchPull } : {}),
			...(graph[index] && graph[index].dim ? { dim: true } : {}),
			...(pr && mergedFrom.has(pr) ? { mergedFrom: mergedFrom.get(pr) } : {}),
			avatars: peopleOf(c, signers[c.sha]).map((p) => ({ name: p.name, title: `${p.name}: ${names(p.roles)}`, src: avatar(p.name, p.email) })),
			...(signers[c.sha] && signers[c.sha].name ? { signedBy: signers[c.sha].name } : {}),
			byline: [names(people.map((p) => p.name)), ...others.map((o) => `${names(o.roles)} by ${o.name}`), relative(c.time, now)].join(" · "),
			when: shared.at(c.time * 1000),
			...written,
			pushed: c.pushed,
			...(c.merged ? { merged: true } : {}),
			refs: foldRemoteCopies(c.refs),
			own: own ? own.has(c.sha) : true,
			graph: graph[index],
			...(forkedAt && graph[index] && forkedAt.sha === c.sha ? { branchedFrom: forkedAt.name } : {}),
			...(graph[index] && graph[index].ended ? { ended: graph[index].ended } : {}),
			...(c.faded || (graph[index] && graph[index].colour === ENDED_COLOUR) ? { faded: true } : {}),
		});
	});
	// The line a gap's commits sit on: the branch the child's lane leads to
	// when it's known and the gap is down its first parent, as `on`, else the
	// child's short SHA, as `from`
	const lineOf = (gap) => {
		const at = gap.child ? commits.findIndex((c) => c.sha === gap.child) : -1;
		if (at < 0) return {};
		const c = commits[at];
		const name = drawGraph && graph[at] && (c.parents || [])[0] === gap.target ? graph[at].branch : undefined;
		return name ? { on: name } : { from: c.short };
	};
	// A row of left-out commits, or of ones shown in their place, sits with the
	// commit below it, or under the last when nothing is
	for (const gap of gaps) {
		const at = gap.before ? commits.findIndex((c) => c.sha === gap.before) : -1;
		const group = at < 0 ? out.at(-1) : out.find((g) => g.commits.some((c) => c.sha === gap.before));
		if (!group) continue;
		const first = at > 0 && group.commits[0].sha === gap.before;
		const home = first ? out[out.indexOf(group) - 1] : group;
		const row = { key: gap.key, count: gap.count, ...(gap.more ? { more: true } : {}), ...(gap.revealed ? { revealed: true } : {}), ...lineOf(gap) };
		row.through = drawGraph ? (at < 0 ? below(graph.at(-1)) : through(graph[at])) : [];
		if (!first && at >= 0) row.before = gap.before;
		(home.hidden = home.hidden || []).push(row);
	}
	return out;
}

// A commit's checks and signature as GitHub's GraphQL answers them, as
// { state, passed, total, verified, signed }: state is "success", "failure"
// or "pending", and undefined with no checks. A signature names its `signer`,
// { name, email }, unless GitHub made it on its website, and one GitHub
// couldn't verify carries GitHub's `reason`, such as "unknown key"
function statusOf(node) {
	if (!node) return undefined;
	const rollup = node.statusCheckRollup;
	const contexts = (rollup && rollup.contexts && rollup.contexts.nodes) || [];
	const passed = contexts.filter((n) =>
		n.__typename === "CheckRun" ? ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(n.conclusion) : n.state === "SUCCESS",
	).length;
	const state = !rollup
		? undefined
		: rollup.state === "SUCCESS"
			? "success"
			: ["FAILURE", "ERROR"].includes(rollup.state)
				? "failure"
				: "pending";
	return {
		state,
		passed,
		total: (rollup && rollup.contexts && rollup.contexts.totalCount) || contexts.length,
		verified: !!(node.signature && node.signature.isValid),
		signed: !!node.signature,
		...(node.signature && !node.signature.isValid && node.signature.state ? { reason: node.signature.state.toLowerCase().replace(/_/g, " ") } : {}),
		...signedBy(node.signature),
	};
}

function signedBy(signature) {
	if (!signature || signature.wasSignedByGitHub || !(signature.signer || signature.email)) return {};
	const user = signature.signer || {};
	return { signer: { name: user.name || user.login || signature.email, email: signature.email || "", ...(user.login ? { login: user.login } : {}) } };
}

// The commits the signer filter keeps: the ones git here or GitHub says that
// person signed, and the ones neither has answered for yet
function keepBySigner(commits, email, signers = {}, statuses = {}, github = true) {
	const wanted = [].concat(email || []).map((e) => e.toLowerCase());
	if (!wanted.length) return commits;
	return commits.filter((c) => {
		const status = statuses[c.sha];
		const found = [signers[c.sha], status && status.signer].filter(Boolean);
		if (found.some((p) => wanted.includes((p.email || "").toLowerCase()))) return true;
		if (signers[c.sha] === undefined) return true;
		return github && c.pushed && !status;
	});
}

// The commits the signature and checks filters keep, from what GitHub has
// answered so far. A pushed commit GitHub hasn't answered for yet is kept
// until its answer comes; one not pushed has no answer coming, so it counts
// as unverified and as having no checks. One GitHub couldn't answer for,
// `unknown`, matches neither filter. Without GitHub every commit is kept
function keepByStatus(commits, statuses = {}, filter = {}, github = true) {
	if (!github || !(filter.signature || filter.checks)) return commits;
	return commits.filter((c) => {
		const s = c.pushed ? statuses[c.sha] : { verified: false, state: undefined };
		if (!s) return true;
		if (s.unknown) return false;
		if (filter.signature === "verified" && !s.verified) return false;
		if (filter.signature === "unverified" && s.verified) return false;
		if (filter.checks && s.state !== filter.checks) return false;
		return true;
	});
}

// One GraphQL query asking for every commit's checks and signature
function statusQuery(repo, shas) {
	const fields = shas
		.map(
			(sha, i) =>
				`c${i}: object(oid: "${sha}") { ... on Commit { signature { isValid state email wasSignedByGitHub signer { login name } } statusCheckRollup { state contexts(first: 100) { totalCount nodes { __typename ... on CheckRun { conclusion } ... on StatusContext { state } } } } } }`,
		)
		.join(" ");
	return `query { repository(owner: "${repo.owner}", name: "${repo.repo}") { ${fields} } }`;
}

// One GraphQL query asking, for each branch, for the newest pull request
// whose head it is: its number, its state and the commit it was merged as
function branchPullsQuery(repo, branches) {
	const fields = branches
		.map(
			(branch, i) =>
				`b${i}: pullRequests(headRefName: ${JSON.stringify(branch)}, first: 1, states: [OPEN, MERGED, CLOSED], orderBy: { field: CREATED_AT, direction: DESC }) { nodes { number title state mergeCommit { oid } } }`,
		)
		.join(" ");
	return `query { repository(owner: "${repo.owner}", name: "${repo.repo}") { ${fields} } }`;
}

// The pull request a commit's subject says it merged: GitHub's squash adds
// "(#12)" to its end, its merge commit starts "Merge pull request #12"
function pullNumberOf(subject) {
	const merge = String(subject || "").match(/^Merge pull request #(\d+)\b/);
	return merge ? Number(merge[1]) : splitSubject(String(subject || "")).pr;
}

// The query for these pull requests by number, each `p${i}`, with the branch
// it came from, its last commit and the commit it was merged as
function mergedPullsQuery(repo, numbers) {
	const fields = numbers.map((n, i) => `p${i}: pullRequest(number: ${Number(n)}) { number title state headRefName headRefOid mergeCommit { oid } }`).join(" ");
	return `query { repository(owner: "${repo.owner}", name: "${repo.repo}") { ${fields} } }`;
}

// A branch's pull request as branchPullsQuery answers it, as
// { number, title, state, mergeCommit }, or undefined with none
function pullOf(answer) {
	const node = answer && answer.nodes && answer.nodes[0];
	return node ? { number: node.number, ...(node.title ? { title: node.title } : {}), state: node.state, mergeCommit: node.mergeCommit ? node.mergeCommit.oid : undefined } : undefined;
}

// The page itself; its script and styles are files beside it
function pageHtml({ cspSource, nonce, script, style, overlay = false }) {
	return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource} data:; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}"><style nonce="${nonce}">${CHECK_STATE_CSS}${TIP_CSS}</style></head>
<body${overlay ? ' class="overlay"' : ""}><div id="filters" role="search">
<input id="query" type="search" placeholder="Search commits" aria-label="Search commits by message, pull request number or SHA" title="Search commits by message, pull request number or SHA" spellcheck="false" autocomplete="off">
<div class="pick"><button id="author" class="menu" title="Show only one person's commits" aria-haspopup="listbox" aria-expanded="false">All users</button><div id="authors" class="popup" role="listbox" aria-label="Authors" hidden></div></div>
<div id="rolePick" class="pick" hidden><button id="role" class="menu" title="Show their commits as author or co-author, or only as author, co-author, committer or signer" aria-haspopup="listbox" aria-expanded="false">Author or co-author</button><div id="roles" class="popup" role="listbox" aria-label="Roles" hidden></div></div>
<div class="pick"><button id="when" class="menu" title="Show only the commits from a range of days" aria-haspopup="dialog" aria-expanded="false">All time</button><div id="dates" class="popup" role="dialog" aria-label="Dates" hidden><label>From <input id="since" type="date" title="The first day to show"></label><label>To <input id="until" type="date" title="The last day to show"></label><button id="anyTime" title="Show commits from any day">All time</button></div></div>
<div class="pick"><button id="branch" class="menu" title="Show the commits of every branch, this branch only, or the ones not on the default branch yet" aria-haspopup="listbox" aria-expanded="false">This branch only</button><div id="branches" class="popup" role="listbox" aria-label="Branches" hidden></div></div>
<div class="pick github"><button id="signature" class="menu" title="Show only verified or only unverified commits" aria-haspopup="listbox" aria-expanded="false">Any signature</button><div id="signatures" class="popup" role="listbox" aria-label="Signatures" hidden></div></div>
<div class="pick github"><button id="checksFilter" class="menu" title="Show only the commits whose checks passed, failed or are still running" aria-haspopup="listbox" aria-expanded="false">Any checks</button><div id="checkStates" class="popup" role="listbox" aria-label="Checks" hidden></div></div>
<div class="pick"><button id="pathButton" class="menu" title="Show only the commits that changed a file or folder" aria-haspopup="dialog" aria-expanded="false">All files</button><span id="pathChip" class="chip" hidden><button id="pathEdit" title="Change the file or folder"></button><button id="pathClear" title="Show the commits to every file" aria-label="Show the commits to every file">×</button></span><div id="paths" class="popup" role="dialog" aria-label="File or folder" hidden><label>File or folder <input id="path" type="text" placeholder="Type to find, or board/**/*.tsx" title="A file or folder, from the folder VS Code has open, found as you type, or a pattern such as board/**/*.tsx or *.css" spellcheck="false" autocomplete="off" role="combobox" aria-controls="pathMatches" aria-autocomplete="list"></label><div id="pathMatches" class="matches" role="listbox" aria-label="Matching files and folders"></div><button id="anyFile" title="Show the commits to every file">All files</button></div></div>
<button id="clearFilters" title="Clear the search and filters" hidden>Clear</button>
<div class="pick"><button id="tagButton" class="menu icon-menu" title="Tags: scroll to the commit a tag names" aria-label="Tags" aria-haspopup="dialog" aria-expanded="false"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1 7.775V2.75C1 1.784 1.784 1 2.75 1h5.025c.464 0 .91.184 1.238.513l6.25 6.25a1.75 1.75 0 0 1 0 2.474l-5.026 5.026a1.75 1.75 0 0 1-2.474 0l-6.25-6.25A1.752 1.752 0 0 1 1 7.775Zm1.5 0c0 .066.026.13.073.177l6.25 6.25a.25.25 0 0 0 .354 0l5.025-5.025a.25.25 0 0 0 0-.354l-6.25-6.25a.25.25 0 0 0-.177-.073H2.75a.25.25 0 0 0-.25.25ZM6 5a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z"/></svg></button><div id="tagList" class="popup" role="dialog" aria-label="Tags" hidden><input id="tagFilter" type="search" placeholder="Filter tags" aria-label="Filter tags" title="Type part of a tag's name" spellcheck="false" autocomplete="off" hidden><div id="tagMatches" class="matches" role="listbox" aria-label="Tags, newest first"></div></div></div>
<button id="goMain" class="go" title="Focus the default branch and scroll to its newest commit" hidden>Go to main</button><button id="goHead" class="go" title="Focus the branch checked out and scroll to HEAD">Go to HEAD</button>
</div><div id="message" hidden></div><button id="newer" title="Show the 100 newer commits taken off the top of the list" hidden>Load newer commits</button><div id="list" role="listbox" aria-multiselectable="true"></div><button id="more" title="Show the next 100 older commits" hidden>Load older commits</button>
<script nonce="${nonce}">const CHECK_WORDS = ${JSON.stringify({ success: CHECK_STATES.pass.checks, failure: CHECK_STATES.fail.checks, pending: CHECK_STATES.pending.checks })};</script><script nonce="${nonce}" src="${script}"></script><script nonce="${nonce}">${TIP_SCRIPT}</script></body></html>`;
}

// Every query this file builds, for the check that asks GitHub each one,
// from the repository and one commit on it
// The newest `limit` open pull requests, as GitHub's REST API lists them
const openPullsPath = (repo, limit) => `repos/${repo.owner}/${repo.repo}/pulls?state=open&per_page=${limit}`;

// Every REST read this file builds, each from { owner, repo, number }, for
// the check that asks GitHub each one
const REST = { OPEN_PULLS: ({ owner, repo }) => openPullsPath({ owner, repo }, 20) };

const QUERIES = { statusQuery: (repo, sha) => statusQuery(repo, [sha]), branchPullsQuery: (repo) => branchPullsQuery(repo, ["main"]), mergedPullsQuery: (repo) => mergedPullsQuery(repo, [1]) };

module.exports = { samePerson, QUERIES, REST, openPullsPath, LANES, TRUNK_COLOUR, ENDED_COLOUR, HIDDEN_WALK, lanes, graphBelow, byWalk, joinHidden, endedBranches, branchPullsQuery, pullOf, pullNumberOf, mergedPullsQuery, parseRefs, labelledRefs, foldRemoteCopies, branchOf, keepByStatus, keepBySigner, signerOf, othersOf, peopleOf, dayHeading, relative, splitSubject, coAuthors, names, authorsOf, groups, statusOf, statusQuery, pageHtml };
