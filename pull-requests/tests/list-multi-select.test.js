// The list page's script run in Node against a stand-in page with groups:
// pull requests picked together as in Finder, with Shift+click, Cmd+click and
// Shift+Up or Shift+Down, and a drag of any picked one carrying them all
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();
const media = path.join(__dirname, "..", "media");
const scripts = [require("../../shared/send-guard").SEND_GUARD_SCRIPT, ...["list-keys.js", "page.js"].map((name) => fs.readFileSync(path.join(media, name), "utf8"))];
const { listKey } = require("../media/list-keys.js");

function classes(names = []) {
	const set = new Set(names);
	return { add: (n) => set.add(n), remove: (n) => set.delete(n), contains: (n) => set.has(n), toggle: (n, on = !set.has(n)) => (on ? set.add(n) : set.delete(n), on) };
}

// The groups as the extension draws them: `rows` its pull requests' numbers,
// with `loading` or `note` in place of them
const html = (groups) =>
	groups
		.map(
			(g) =>
				`<div class="group${g.collapsed ? " collapsed" : ""}" data-group="${g.id}"><div class="header" data-group="${g.id}"></div><div class="items">` +
				(g.loading ? '<div class="loading"></div>' : "") +
				(g.note ? '<div class="note">none</div>' : "") +
				(g.rows || []).map((n) => `<div class="pr" data-number="${n}"></div>`).join("") +
				(g.more ? '<div class="pr more" data-number="-1"></div>' : "") +
				"</div></div>",
		)
		.join("");

function page(groups) {
	const doc = { activeElement: null, listeners: {} };
	const element = (id) => {
		const el = {
			id,
			value: "",
			hidden: false,
			dataset: {},
			classList: classes(),
			listeners: {},
			addEventListener: (type, fn) => (el.listeners[type] = el.listeners[type] || []).push(fn),
			focus: () => (doc.activeElement = el),
			select() {},
			closest: () => null,
			append() {},
			setAttribute() {},
		};
		return el;
	};
	let drawn = [];
	function draw(text) {
		drawn = text
			.split('<div class="group')
			.slice(1)
			.map((part) => {
				const group = { ...element(), dataset: { group: part.match(/data-group="([^"]+)"/)[1] }, classList: classes(["group", ...(part.startsWith(" collapsed") ? ["collapsed"] : [])]) };
				const header = { ...element(), dataset: { group: group.dataset.group } };
				header.parentElement = group;
				const blocks = [...part.matchAll(/class="pr( more)?" data-number="(-?\d+)"/g)].map((m) => ({
					...element(),
					dataset: { number: m[2] },
					classList: classes(["pr", ...(m[1] ? ["more"] : [])]),
					closest: (s) => (s === ".group" ? group : null),
					querySelector: () => null,
					scrollIntoView() {},
				}));
				group.blocks = blocks;
				group.querySelector = (s) => (s === ".header" ? header : s === ".note" ? (part.includes('class="note"') ? {} : null) : s === ".loading" ? (part.includes('class="loading"') ? {} : null) : null);
				group.querySelectorAll = (s) => (s === ".pr" ? blocks : []);
				return group;
			});
	}
	const list = element("list");
	draw(html(groups));
	Object.defineProperty(list, "innerHTML", { set: draw });
	const all = () => drawn.flatMap((g) => g.blocks);
	list.querySelectorAll = (s) => (s === ".group" ? drawn : s === ".pr" ? all() : s === ".group:not(.collapsed) .pr" ? drawn.filter((g) => !g.classList.contains("collapsed")).flatMap((g) => g.blocks) : []);
	list.querySelector = (s) => {
		const group = s.match(/^\.group\[data-group="([^"]+)"\]$/);
		if (group) return drawn.find((g) => g.dataset.group === group[1]) || null;
		const block = s.match(/^\.pr\[data-number="(-?\d+)"\]$/);
		return block ? all().find((b) => b.dataset.number === block[1]) || null : null;
	};
	const ids = { list, message: element("message"), query: element("query"), clear: element("clear") };
	const posted = [];
	const windowListeners = {};
	const context = {
		console,
		setTimeout,
		acquireVsCodeApi: () => ({ getState: () => undefined, setState() {}, postMessage: (m) => posted.push(m) }),
		document: Object.assign(doc, {
			body: { classList: classes() },
			getElementById: (id) => ids[id],
			createElement: () => element(),
			addEventListener: (type, fn) => (doc.listeners[type] = doc.listeners[type] || []).push(fn),
		}),
	};
	context.window = Object.assign(context, { addEventListener: (type, fn) => (windowListeners[type] = windowListeners[type] || []).push(fn) });
	vm.createContext(context);
	for (const script of scripts) vm.runInContext(script, context);
	const selected = () => all().filter((b) => b.classList.contains("selected")).map((b) => Number(b.dataset.number));
	const send = (data) => (windowListeners.message || []).forEach((fn) => fn({ data }));
	const key = (k, mods = {}) => (list.listeners.keydown || []).forEach((fn) => fn({ key: k, ...mods, preventDefault() {} }));
	const blockOf = (number) => all().find((b) => b.dataset.number === String(number));
	const at = (block) => ({ closest: (s) => (s === ".pr" ? block : null) });
	const click = (number, mods = {}) => {
		(list.listeners.mousedown || []).forEach((fn) => fn({}));
		(list.listeners.click || []).forEach((fn) => fn({ target: at(blockOf(number)), ...mods }));
	};
	// A drag of one block dropped just above another
	const drag = (number, onto) => {
		const event = (block) => ({ target: at(block), preventDefault() {}, dataTransfer: { setData() {} } });
		(list.listeners.dragstart || []).forEach((fn) => fn(event(blockOf(number))));
		(list.listeners.drop || []).forEach((fn) => fn(event(blockOf(onto))));
		(list.listeners.dragend || []).forEach((fn) => fn(event(blockOf(number))));
	};
	const open = () => drawn.filter((g) => !g.classList.contains("collapsed")).map((g) => g.dataset.group);
	send({ type: "focusList" });
	return { selected, send, key, click, drag, open, posted };
}

const groups = () => [
	{ id: "ready", rows: [1, 2, 3] },
	{ id: "draft", rows: [4, 5] },
	{ id: "later", rows: [6] },
];

{
	const p = page(groups());
	p.click(2);
	check("a click picks one pull request", p.selected(), [2]);
	p.click(5, { shiftKey: true });
	check("Shift+click picks every pull request shown from the last one clicked, across groups", p.selected(), [2, 3, 4, 5]);
	p.click(3, { metaKey: true });
	check("Cmd+click takes a picked one out", p.selected(), [2, 4, 5]);
	p.click(6, { metaKey: true });
	check("and puts one in", p.selected(), [2, 4, 5, 6]);
	p.key("Escape");
	check("Escape keeps only the last one clicked", p.selected(), [6]);
	p.click(1);
	p.key("ArrowDown", { shiftKey: true });
	p.key("ArrowDown", { shiftKey: true });
	check("Shift+Down grows the picked range one at a time", p.selected(), [1, 2, 3]);
	p.key("ArrowUp", { shiftKey: true });
	check("and Shift+Up shrinks it back", p.selected(), [1, 2]);
	p.send({ type: "render", html: html(groups()), message: "" });
	check("the picked ones stay picked when the list is drawn again", p.selected(), [1, 2]);
}
{
	const p = page(groups());
	p.click(1);
	p.click(3, { metaKey: true });
	p.posted.length = 0;
	p.drag(3, 5);
	check(
		"dragging a picked one carries every picked one, in the order shown, to where it's dropped",
		p.posted.filter((m) => m.type === "reorder"),
		[{ type: "reorder", number: 1, numbers: [1, 3], before: 5, group: "draft" }],
	);
	p.posted.length = 0;
	p.drag(4, 2);
	check(
		"dragging one that isn't picked carries only it",
		p.posted.filter((m) => m.type === "reorder"),
		[{ type: "reorder", number: 4, numbers: [4], before: 2, group: "ready" }],
	);
}
{
	const p = page(groups());
	p.click(4);
	p.posted.length = 0;
	p.key("Enter");
	check("Enter still opens the one last clicked", p.posted.map((m) => m.number), [4]);
}
check(
	"the keys say Shift+Up and Shift+Down grow or shrink the picked range, and with none picked move as Down does",
	[listKey({ key: "ArrowDown", shiftKey: true }, 1, 4), listKey({ key: "ArrowUp", shiftKey: true }, 0, 4), listKey({ key: "ArrowDown", shiftKey: true }, -1, 4)],
	[{ extend: 2 }, { extend: 0 }, { move: 0 }],
);

check.done();
