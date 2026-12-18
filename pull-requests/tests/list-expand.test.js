// The list page's script run in Node against a stand-in page with groups:
// Down from the last pull request shown opens the collapsed group below it
// and selects that group's first pull request, once its rows are drawn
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
	const key = (k) => (list.listeners.keydown || []).forEach((fn) => fn({ key: k, preventDefault() {} }));
	const click = (number) => {
		const block = all().find((b) => b.dataset.number === String(number));
		(list.listeners.mousedown || []).forEach((fn) => fn({}));
		(list.listeners.click || []).forEach((fn) => fn({ target: { closest: (s) => (s === ".pr" ? block : null) } }));
	};
	const open = () => drawn.filter((g) => !g.classList.contains("collapsed")).map((g) => g.dataset.group);
	send({ type: "focusList" });
	return { selected, send, key, click, open, posted };
}

const ready = { id: "ready", rows: [1, 2] };
const draft = { id: "draft", rows: [3] };

{
	const p = page([ready, draft, { id: "merged", collapsed: true, rows: [8, 9] }]);
	p.key("ArrowDown");
	p.key("ArrowDown");
	check("Down moves through the open groups as before", p.selected(), [3]);
	p.key("ArrowDown");
	check(
		"Down from the last pull request opens Merged and closed and selects its first, telling the extension the group opened",
		[p.open(), p.selected(), p.posted.filter((m) => m.type === "toggle")],
		[["ready", "draft", "merged"], [8], [{ type: "toggle", group: "merged" }]],
	);
	p.key("ArrowUp");
	check("Up from that first one goes back to the row above", p.selected(), [3]);
}
{
	const p = page([ready, draft, { id: "merged", collapsed: true }]);
	p.key("ArrowDown");
	p.key("ArrowDown");
	p.key("ArrowDown");
	check("Down opens the group even before its rows come, keeping the last row selected meanwhile", [p.open(), p.selected()], [["ready", "draft", "merged"], [3]]);
	p.send({ type: "render", html: html([ready, draft, { id: "merged", loading: true }]), message: "" });
	check("while the group shows it's loading, the selection waits", p.selected(), [3]);
	p.send({ type: "render", html: html([ready, draft, { id: "merged", rows: [8, 9], more: true }]), message: "" });
	check("once its rows are drawn, the first is selected", p.selected(), [8]);
	p.send({ type: "render", html: html([ready, draft, { id: "merged", rows: [7, 8, 9], more: true }]), message: "" });
	check("a later list keeps the selection where it is", p.selected(), [8]);
}
{
	const p = page([ready, draft, { id: "merged", collapsed: true }]);
	p.key("ArrowDown");
	p.key("ArrowDown");
	p.key("ArrowDown");
	p.send({ type: "render", html: html([ready, draft, { id: "merged", note: true }]), message: "" });
	check("when the group has none to show, the selection stays put", p.selected(), [3]);
	p.send({ type: "render", html: html([ready, draft, { id: "merged", rows: [8] }]), message: "" });
	check("and rows that come later don't take it", p.selected(), [3]);
}
{
	const p = page([ready, draft, { id: "merged", collapsed: true }]);
	p.key("ArrowDown");
	p.key("ArrowDown");
	p.key("ArrowDown");
	p.click(1);
	p.send({ type: "render", html: html([ready, draft, { id: "merged", rows: [8] }]), message: "" });
	check("a click while the rows load keeps the selection on what was clicked", p.selected(), [1]);
}
{
	const p = page([ready, draft, { id: "merged", rows: [8] }]);
	p.key("ArrowDown");
	p.key("ArrowDown");
	p.key("ArrowDown");
	p.key("ArrowDown");
	check("with every group open, Down stops on the last pull request as before", [p.selected(), p.posted.filter((m) => m.type === "toggle").length], [[8], 0]);
}
{
	const p = page([ready, draft, { id: "merged", rows: [8, 9] }]);
	p.key("ArrowLeft");
	check("Left closes the selected pull request's group, telling the extension", [p.open(), p.posted.filter((m) => m.type === "toggle")], [["draft", "merged"], [{ type: "toggle", group: "ready" }]]);
	check("and the selection goes to the next one shown", p.selected(), [3]);
	p.key("ArrowUp");
	check("Up from the first of a group with a closed group above opens it and selects its last", [p.open(), p.selected()], [["ready", "draft", "merged"], [2]]);
	p.key("End");
	p.key("ArrowLeft");
	check("Left on the last group's pull request selects the nearest above", [p.open(), p.selected()], [["ready", "draft"], [3]]);
	p.key("ArrowDown");
	check("and Down from there opens it again", [p.open(), p.selected()], [["ready", "draft", "merged"], [8]]);
	p.key("ArrowUp");
	check("Up with the group above open moves as before", [p.open(), p.selected()], [["ready", "draft", "merged"], [3]]);
}
check(
	"the keys say to close the selected block's group on Left, and to open the one above only from a group's first block, when it is collapsed",
	[listKey({ key: "ArrowLeft" }, 1, 3), listKey({ key: "ArrowLeft" }, -1, 3), listKey({ key: "ArrowUp" }, 1, 3, { above: true }), listKey({ key: "ArrowUp" }, 1, 3)],
	[{ collapse: true }, undefined, { expand: true, above: true }, { move: 0 }],
);
check(
	"the keys say to open the group below only from the last block, when one is collapsed",
	[listKey({ key: "ArrowDown" }, 2, 3, { below: true }), listKey({ key: "ArrowDown" }, 1, 3, { below: true }), listKey({ key: "ArrowDown" }, 2, 3)],
	[{ expand: true }, { move: 2 }, { move: 2 }],
);

check.done();
