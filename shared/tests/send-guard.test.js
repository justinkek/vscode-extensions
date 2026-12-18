// Every page message that changes something on GitHub or in the extension's
// state goes through guardedSend (shared/send-guard.js), whose buttons stay
// off until that send's own answer. A page that sends one with
// vscode.postMessage or its post() is found here, and so is a message whose
// type is worked out as the page runs, unless it's listed below as sending
// nothing that changes anything.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { checker } = require("../../test-support/fake-vscode");
const { CHANGES, SEND_GUARD_SCRIPT, answerTo } = require("../send-guard");

const check = checker();
const extensions = path.join(__dirname, "..", "..");
const sources = (function walk(dir) {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		if (e.name === "node_modules" || e.name === "tests" || e.name === "test-support") return [];
		const full = path.join(dir, e.name);
		return e.isDirectory() ? walk(full) : e.name.endsWith(".js") ? [full] : [];
	});
})(extensions);
const relative = (file) => path.relative(extensions, file);

// Messages whose type is worked out as the page runs, each of which only
// opens, shows or moves something
const READS = [
	'better-git/media/commits.js: post({ type: h.revealed ? "conceal" : "reveal", key: h.key })',
	"pull-requests/image-view.js: vscode.postMessage({ type: id })",
	"pull-requests/media/page.js: vscode.postMessage({ type: openOf(block), number })",
	"pull-requests/media/page.js: vscode.postMessage({ type: button.dataset.action, number: numberOf(block) })",
	"shared/send-guard.js: vscode.postMessage({ ...message, send })",
];
// The rendered Markdown page's own send(), which turns its buttons off until
// the answer naming its request, through the threads being drawn again
const OWN_GUARD = ["markdown-diff/page-script/comment-actions.js: post({ ...msg, request })"];

// The text of a call's argument, from just after its "(" to its ")", or up
// to the first `stop` outside brackets and strings
function argumentOf(text, start, stop = ")") {
	let depth = 0;
	let quote = "";
	for (let i = start; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			if (c === "\\") i++;
			else if (c === quote) quote = "";
			continue;
		}
		if (depth === 0 && c === stop) return text.slice(start, i);
		if (c === '"' || c === "'" || c === "`") quote = c;
		else if ("([{".includes(c)) depth++;
		else if (")]}".includes(c)) {
			if (depth === 0) return text.slice(start, i);
			depth--;
		}
	}
	return text.slice(start);
}

// An object literal's type: the string it's written as, or the expression
// that works it out
function typeOf(arg) {
	const object = arg.trim();
	if (!object.startsWith("{")) return { computed: true };
	let depth = 0;
	let quote = "";
	for (let i = 0; i < object.length; i++) {
		const c = object[i];
		if (quote) {
			if (c === "\\") i++;
			else if (c === quote) quote = "";
			continue;
		}
		if (c === '"' || c === "'" || c === "`") quote = c;
		else if ("([{".includes(c)) depth++;
		else if (")]}".includes(c)) depth--;
		else if (depth === 1 && object.startsWith("type:", i) && /[\s{,]/.test(object[i - 1])) {
			const literal = argumentOf(object.slice(i + 5).replace(/^\s*/, "") + ",", 0, ",").trim().match(/^"([^"]*)"$/);
			return literal ? { type: literal[1] } : { computed: true };
		}
	}
	return { computed: true };
}

// Each page send found in one file's text: what it is, and why it isn't
// guarded, if it isn't
function sendsIn(file, text) {
	const page = /vscode\.postMessage\(/.test(text) || /page-script/.test(file);
	if (!page) return [];
	return [...text.matchAll(/(?<![\w.])(vscode\.postMessage|post)\(/g)].map((m) => {
		const arg = argumentOf(text, m.index + m[0].length);
		const call = `${file}: ${m[1]}(${arg.replace(/\s+/g, " ").trim()})`;
		// A post() of its own, passing on what it's given: the calls of it are
		// the ones checked
		const alias = text.slice(0, m.index).match(/\((\w+)\)\s*=>\s*$/);
		if (alias && alias[1] === arg.trim()) return { call };
		const { type, computed } = typeOf(arg);
		if (READS.includes(call) || OWN_GUARD.includes(call)) return { call };
		if (computed) return { call, problem: "its type is worked out as the page runs" };
		if (CHANGES.includes(type)) return { call, problem: `${type} changes something and isn't sent through guardedSend` };
		return { call };
	});
}

const found = sources.flatMap((file) => sendsIn(relative(file), fs.readFileSync(file, "utf8")));
check("the page sends are found", found.length >= 60, true);
check(
	"every page message that changes something is sent through guardedSend",
	found.filter((s) => s.problem).map((s) => `${s.call} - ${s.problem}`),
	[],
);
check(
	"every message listed as worked out as the page runs is still sent",
	[...READS, ...OWN_GUARD].filter((call) => !found.some((s) => s.call === call)),
	[],
);
check(
	"a send that changes something, written straight to vscode.postMessage, is found",
	sendsIn("pull-requests/media/x.js", 'vscode.postMessage({ type: "react", subject });\npost({ type: "comment", body });').map((s) => !!s.problem),
	[true, true],
);
check(
	"and so is one whose type is worked out as the page runs",
	sendsIn("pull-requests/media/x.js", "vscode.postMessage({ type: button.dataset.act, run });").map((s) => !!s.problem),
	[true],
);
check(
	"while one through guardedSend, or one that changes nothing, isn't",
	sendsIn("pull-requests/media/x.js", 'guardedSend({ type: "react", subject }, hold);\nvscode.postMessage({ type: "link", href });').map((s) => !!s.problem),
	[false],
);

// The helper itself, run against a small stand-in for a page's buttons
function stage() {
	const posted = [];
	const button = (name) => {
		const b = { name, disabled: false, dataset: {}, innerHTML: name, attributes: {} };
		Object.defineProperty(b, "textContent", { set: (t) => (b.innerHTML = t), get: () => b.innerHTML });
		b.setAttribute = (k, v) => (b.attributes[k] = v);
		b.removeAttribute = (k) => (k === "data-held" ? delete b.dataset.held : delete b.attributes[k]);
		return b;
	};
	let buttons = [];
	const context = {
		vscode: { postMessage: (m) => posted.push(m) },
		document: { querySelectorAll: (selector) => (selector === "button[data-held]" ? buttons.filter((b) => b.dataset.held !== undefined) : buttons) },
	};
	vm.createContext(context);
	vm.runInContext(SEND_GUARD_SCRIPT + "\nthis.api = { guardedSend, holdButton, holdSends, sendAnswered };", context);
	const draw = (...names) => (buttons = names.map(button));
	const find = (name) => buttons.find((b) => b.name === name);
	return { api: context.api, posted, draw, find, state: (name) => [find(name).innerHTML, find(name).disabled] };
}
{
	const { api, posted, draw, find, state } = stage();
	draw("Save", "Cancel", "Heart");
	const saved = api.guardedSend({ type: "editComment" }, () => (api.holdButton(find("Save"), "Saving…"), api.holdButton(find("Cancel"))));
	const reacted = api.guardedSend({ type: "react" }, () => api.holdButton(find("Heart")));
	check("each send goes once, naming a send of its own", [posted.map((m) => m.type), posted[0].send !== posted[1].send], [["editComment", "react"], true]);
	check("and turns its own buttons off, the one pressed saying what it's doing", [state("Save"), state("Cancel"), state("Heart")], [["Saving…", true], ["Cancel", true], ["Heart", true]]);
	draw("Save", "Cancel", "Heart");
	api.holdSends();
	check("the page drawn again turns every waiting send's buttons off again", [state("Save"), state("Cancel"), state("Heart")], [["Saving…", true], ["Cancel", true], ["Heart", true]]);
	check("an answer naming no waiting send changes nothing", [api.sendAnswered("send99"), state("Save")], [false, ["Saving…", true]]);
	api.sendAnswered(reacted);
	check("one send's answer gives back its own buttons and no other send's", [state("Heart"), state("Save"), state("Cancel")], [["Heart", false], ["Saving…", true], ["Cancel", true]]);
	api.sendAnswered(saved);
	check("and the other's answer gives back the rest, as they were", [state("Save"), state("Cancel")], [["Save", false], ["Cancel", false]]);
}
{
	const { api, draw, find, state } = stage();
	draw("Merge");
	find("Merge").disabled = true;
	const sent = api.guardedSend({ type: "review" }, () => api.holdButton(find("Merge"), "Merging…"));
	api.sendAnswered(sent);
	check("a button off before the send stays off after its answer", state("Merge"), ["Merge", true]);
}
check(
	"the extension's answer names the send it answers, and a message from no guarded send is answered as before",
	[answerTo({ type: "react", send: "send3" }, { type: "commentActed" }), answerTo({ type: "react" }, { type: "commentActed" })],
	[{ type: "commentActed", send: "send3" }, { type: "commentActed" }],
);
check.done();
