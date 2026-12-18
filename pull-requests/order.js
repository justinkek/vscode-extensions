// Your own order of a repository's open pull requests, kept on this Mac, as
// GitHub keeps no personal order. One order holds every open pull request,
// Ready and Draft alike, so one that switches between them keeps its place
// among the others. A pull request not in it yet goes to the bottom, lowest
// number first; one no longer open drops out.

const orderKey = (repo) => `order:${repo}`;

// The pull requests you put in Ready · Later or Draft · Later, kept per
// repository as { ready: [...], draft: [...] }; every other one is in Ready or
// Draft, so a new one is seen there first
const laterKey = (repo) => `later:${repo}`;
// For each Later group, whether it was opened or closed by hand, and whether
// the group above it was empty when it was
const laterOpenKey = (repo) => `laterOpen:${repo}`;

// The order for these open pull requests: the kept numbers still open, then
// the rest by number
function arrange(kept, prs) {
	const open = new Set(prs.map((pr) => pr.number));
	const order = (kept || []).filter((number) => open.has(number));
	const known = new Set(order);
	const added = prs.map((pr) => pr.number).filter((number) => !known.has(number)).sort((a, b) => a - b);
	return [...order, ...added];
}

// Sorts pull requests by their place in the order
function byOrder(order) {
	const place = new Map(order.map((number, i) => [number, i]));
	return (a, b) => (place.has(a.number) ? place.get(a.number) : Infinity) - (place.has(b.number) ? place.get(b.number) : Infinity);
}

// The order with `number` moved to just before `before`, or when `before` is
// absent, to just after the last of `section`, the numbers its section shows
function move(order, number, before, section) {
	const rest = order.filter((n) => n !== number);
	if (before !== undefined && before !== null && rest.includes(before)) {
		rest.splice(rest.indexOf(before), 0, number);
		return rest;
	}
	const last = section.filter((n) => n !== number && rest.includes(n)).reduce((at, n) => Math.max(at, rest.indexOf(n)), -1);
	rest.splice(last + 1, 0, number);
	return rest;
}

// The kept Later numbers still open and still Ready or Draft as when put in
// Later; one closed, merged, or made ready or a draft since drops out, so it
// lands in plain Ready or Draft. A list kept before Ready · Later is the drafts'.
function laterOf(kept, prs) {
	const { ready = [], draft = [] } = Array.isArray(kept) ? { draft: kept } : kept || {};
	const of = (numbers, isDraft) => {
		const open = new Set(prs.filter((pr) => !!pr.draft === isDraft).map((pr) => pr.number));
		return numbers.filter((number) => open.has(number));
	};
	return [...of(ready, false), ...of(draft, true)];
}

// The Later numbers as kept: split by whether each is a draft now
function laterKept(later, prs) {
	const draft = new Set(prs.filter((pr) => pr.draft).map((pr) => pr.number));
	return { ready: [...later].filter((n) => !draft.has(n)), draft: [...later].filter((n) => draft.has(n)) };
}

// Whether a Later group shows open: closed while the group above it has any,
// open while it has none, unless opened or closed by hand since that last
// changed
function laterOpen(saved, nowEmpty) {
	return saved && saved.nowEmpty === nowEmpty ? !!saved.open : nowEmpty;
}

module.exports = { orderKey, laterKey, laterOpenKey, arrange, byOrder, move, laterOf, laterKept, laterOpen };
