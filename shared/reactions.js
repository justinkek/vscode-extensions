// What a reaction's hover says, as GitHub's does: who gave it, "alice, bob
// and 3 others reacted with thumbs up emoji", or how many when GitHub named
// nobody. A reaction is { content, count, who: [login] }.

// How many reactors' names are asked of GitHub for each reaction
const REACTORS_NAMED = 10;

const reactionName = (content) => String(content).toLowerCase().replace(/_/g, " ");

// GitHub's reaction groups as { content, count, who, mine }, only the ones
// given
const reactionsFrom = (groups) =>
	(groups || [])
		.filter((g) => g.reactors && g.reactors.totalCount)
		.map((g) => {
			const who = (g.reactors.nodes || []).map((n) => n && n.login).filter(Boolean);
			return { content: g.content, count: g.reactors.totalCount, ...(who.length ? { who } : {}), ...(g.viewerHasReacted ? { mine: true } : {}) };
		});

function reactedText(r) {
	const what = `reacted with ${reactionName(r.content)} emoji`;
	const names = (r.who || []).slice(0, r.count);
	if (!names.length) return `${r.count} ${r.count === 1 ? "person" : "people"} ${what}`;
	const extra = r.count - names.length;
	const list = extra > 0 ? [...names, `${extra} ${extra === 1 ? "other" : "others"}`] : names;
	const joined = list.length < 3 ? list.join(" and ") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
	return `${joined} ${what}`;
}

module.exports = { REACTORS_NAMED, reactionName, reactionsFrom, reactedText };
