// GitHub's two hourly limits: GraphQL's 5,000 points and REST's 5,000
// requests. What's left of each is read from the answers already asked for -
// GraphQL's rateLimit field added to each query, REST's X-RateLimit headers -
// and kept in a file every window reads, so every window sees the same
// count. Below LOW left, a refresh nobody asked for (coming back to the
// window, a view coming into view, a timer) waits; what you click still
// goes. Used up, nothing asks through GraphQL again before it resets.
// Kept on globalThis, so every extension in the window shares it.
const fs = require("fs");
const path = require("path");
const { at } = require("./ago");

const STORE = Symbol.for("dotfiles.shared.githubLimit");
const state = () => (globalThis[STORE] = globalThis[STORE] || { until: 0, left: {}, file: undefined, listeners: new Set(), read: 0 });

const LIMITED = /API rate limit (already )?exceeded|secondary rate limit|graphql_rate_limit/i;
// Whether gh's error is GitHub saying a limit is used up
const isLimitError = (text) => LIMITED.test(String((text && text.message) || text || ""));
// How long to wait when gh can't say when the limit resets
const FALLBACK_MS = 60 * 1000;
// Below this many left, background refreshes wait for the reset
const LOW = 1000;
// How often another window's count is read again from the file
const READ_GAP_MS = 2000;

// gh's arguments that go through GraphQL: gh api graphql and gh pr
const usesGraphql = (args) => (args[0] === "api" && args[1] === "graphql") || args[0] === "pr";

const limitMessage = (until) => `GitHub's hourly API limit is used up until ${at(until)}, so GitHub isn't asked again before then`;
// What an action GitHub can only do through GraphQL says while that limit is used up
const graphqlOnlyMessage = (until) => `This needs GitHub's GraphQL limit, back at ${at(until)}`;

// When the limit resets, if it's used up now
function limitedUntil(now = Date.now()) {
	const { until } = state();
	if (now < until) return until;
	const graphql = leftOf("graphql", now);
	return graphql && graphql.remaining <= 0 ? graphql.reset : 0;
}

// The file every window keeps the counts in, beside the extension's own
// storage folder
function useLimitStore(context) {
	const s = state();
	if (!s.file && context && context.globalStorageUri) s.file = path.join(path.dirname(context.globalStorageUri.fsPath), "justinkek.github-limit", "left.json");
	readFile(true);
}

function readFile(force) {
	const s = state();
	if (!s.file || (!force && Date.now() - s.read < READ_GAP_MS)) return;
	s.read = Date.now();
	try {
		const saved = JSON.parse(fs.readFileSync(s.file, "utf8"));
		for (const [resource, left] of Object.entries(saved || {})) merge(resource, left, false);
	} catch {}
}

function writeFile() {
	const s = state();
	if (!s.file) return;
	try {
		fs.mkdirSync(path.dirname(s.file), { recursive: true });
		const temp = `${s.file}.${process.pid}`;
		fs.writeFileSync(temp, JSON.stringify(s.left));
		fs.renameSync(temp, s.file);
	} catch {}
}

// The newer of two counts: a later reset is a new hour, and in the same hour
// fewer left is the later answer
function merge(resource, left, save = true) {
	if (!left || !Number.isFinite(left.remaining) || !Number.isFinite(left.reset)) return;
	const s = state();
	const had = s.left[resource];
	if (had && (had.reset > left.reset + 1000 || (Math.abs(had.reset - left.reset) <= 1000 && had.remaining <= left.remaining))) return;
	s.left[resource] = { remaining: left.remaining, limit: left.limit || had?.limit || 5000, reset: left.reset };
	if (save) writeFile();
	for (const listener of s.listeners) {
		try {
			listener();
		} catch {}
	}
}

// What's left of `resource` ("graphql" or "core"), as { remaining, limit,
// reset } with reset in milliseconds, or undefined when no answer said or
// the hour it was told for is over
function leftOf(resource, now = Date.now()) {
	readFile(false);
	const left = state().left[resource];
	return left && now < left.reset ? left : undefined;
}

const isLow = (resource, now = Date.now()) => {
	const left = leftOf(resource, now);
	return !!left && left.remaining < LOW;
};

// Whether a refresh nobody asked for should wait: either limit is low, or
// GraphQL is used up
const quiet = (now = Date.now()) => isLow("graphql", now) || isLow("core", now) || now < state().until;

// Told whenever a count changes, in this window or, read from the file, in another
const onLeft = (listener) => {
	state().listeners.add(listener);
	return { dispose: () => state().listeners.delete(listener) };
};

// A GraphQL query's text with the rateLimit field added, which costs
// nothing; a mutation can't ask for it
const RATE_FIELD = "rateLimit { remaining limit resetAt }";
function withRateField(query) {
	if (!/^\s*query\b/.test(query) || /\brateLimit\s*\{/.test(query)) return query;
	return query.replace(/^(\s*query\b[^{]*\{)/, `$1 ${RATE_FIELD}`);
}

// REST calls whose output can carry the headers: no --jq, template,
// paginate or silent, which change what gh prints
const OWN_OUTPUT = new Set(["-q", "--jq", "-t", "--template", "--paginate", "--silent", "-i", "--include", "--slurp"]);

// gh's arguments rewritten so the answer tells what's left, and how to read
// that answer back into the output the caller expects
function tracked(args) {
	if (args[0] !== "api") return { args, read: (out) => out };
	if (args[1] === "graphql") {
		const at = args.findIndex((a, i) => args[i - 1] === "-f" && /^query=/.test(a));
		if (at < 0 || args.some((a) => OWN_OUTPUT.has(a))) return { args, read: (out) => out };
		const query = args[at].slice("query=".length);
		const next = withRateField(query);
		if (next === query) return { args, read: (out) => out };
		const rewritten = [...args];
		rewritten[at] = `query=${next}`;
		return {
			args: rewritten,
			read: (out) => {
				try {
					const body = JSON.parse(out);
					const rate = body && body.data && body.data.rateLimit;
					if (rate) merge("graphql", { remaining: rate.remaining, limit: rate.limit, reset: Date.parse(rate.resetAt) });
				} catch {}
				return out;
			},
		};
	}
	if (args[1] === "rate_limit") {
		if (args.some((a) => OWN_OUTPUT.has(a))) return { args, read: (out) => out };
		return {
			args,
			read: (out) => {
				noteRateLimit(out);
				return out;
			},
		};
	}
	if (args.some((a) => OWN_OUTPUT.has(a))) return { args, read: (out) => out };
	return { args: ["api", "-i", ...args.slice(1)], read: readHeaders };
}

// gh api rate_limit's answer, which costs nothing, as both counts
function noteRateLimit(out) {
	try {
		const { resources } = JSON.parse(out);
		for (const resource of ["graphql", "core"]) {
			const r = resources && resources[resource];
			if (r) merge(resource, { remaining: r.remaining, limit: r.limit, reset: r.reset * 1000 });
		}
	} catch {}
}

// The body of gh api -i's answer, its rate limit headers kept
function readHeaders(out) {
	const text = String(out || "");
	if (!/^HTTP\/\S+ \d+/.test(text)) return text;
	const split = text.search(/\r?\n\r?\n/);
	const head = split < 0 ? text : text.slice(0, split);
	const body = split < 0 ? "" : text.slice(split).replace(/^\r?\n\r?\n/, "");
	const header = (name) => {
		const match = head.match(new RegExp(`^${name}:\\s*(.+)$`, "im"));
		return match ? match[1].trim() : undefined;
	};
	const remaining = Number(header("x-ratelimit-remaining"));
	const reset = Number(header("x-ratelimit-reset"));
	const resource = header("x-ratelimit-resource") || "core";
	if (Number.isFinite(remaining) && Number.isFinite(reset) && header("x-ratelimit-remaining") !== undefined)
		merge(resource, { remaining, limit: Number(header("x-ratelimit-limit")) || 5000, reset: reset * 1000 });
	return body;
}

// gh's error text, or the limit's message in its place when the text says
// the limit is used up; askReset() gives the reset in seconds since 1970,
// from gh api rate_limit, which the limit doesn't count
async function noteLimit(text, askReset, now = Date.now) {
	if (!LIMITED.test(String(text || ""))) return text;
	let reset = 0;
	try {
		reset = Number(String(await askReset()).trim()) * 1000;
	} catch {}
	const until = reset > now() ? reset : now() + FALLBACK_MS;
	state().until = Math.max(state().until, until);
	merge("graphql", { remaining: 0, limit: 5000, reset: state().until });
	return limitMessage(state().until);
}

// The arguments gh api rate_limit is asked with for the GraphQL reset
const RESET_ARGS = ["api", "rate_limit", "-q", ".resources.graphql.reset"];

// A runner of (command, args, cwd) answering { err, out }, with gh's
// GraphQL calls answered at once while the limit is used up and its error
// told as when it resets, and every answer's count of what's left kept
function guardRun(run) {
	return async (command, args, cwd, options) => {
		const graphql = command === "gh" && usesGraphql(args);
		const until = graphql && limitedUntil();
		if (until) return { err: new Error(limitMessage(until)), out: "" };
		const track = command === "gh" ? tracked(args) : { args, read: (out) => out };
		const raw = await run(command, track.args, cwd, options);
		const answer = { ...raw, out: track.read(raw.out || "") };
		if (!graphql || !answer.err) return answer;
		const text = String((answer.err && answer.err.message) || answer.err);
		const told = await noteLimit(text, async () => (await run("gh", RESET_ARGS, cwd)).out);
		return told === text ? answer : { ...answer, err: new Error(told) };
	};
}

// A runner of (command, args, cwd) answering { err, out }, with every gh
// answer's count of what's left kept and nothing else changed
function trackRun(run) {
	return async (command, args, cwd, options) => {
		if (command !== "gh") return run(command, args, cwd, options);
		const track = tracked(args);
		const raw = await run(command, track.args, cwd, options);
		return { ...raw, out: track.read(raw.out || "") };
	};
}

// The same for a runner of (args, cwd) resolving gh's output and rejecting
// with its error
function guardText(gh) {
	return async (args, cwd) => {
		const track = tracked(args);
		try {
			return track.read(await gh(track.args, cwd));
		} catch (err) {
			if (err && err.stdout) track.read(err.stdout);
			throw err;
		}
	};
}

const forget = () => {
	const s = state();
	s.until = 0;
	s.left = {};
};

module.exports = {
	usesGraphql,
	isLimitError,
	limitedUntil,
	limitMessage,
	graphqlOnlyMessage,
	noteLimit,
	guardRun,
	guardText,
	trackRun,
	tracked,
	readHeaders,
	noteRateLimit,
	withRateField,
	useLimitStore,
	readLeft: () => readFile(true),
	leftOf,
	isLow,
	quiet,
	onLeft,
	LOW,
	RESET_ARGS,
	FALLBACK_MS,
	forget,
};
