// The list page's script run in Node against a small stand-in for the page:
// where the keys go when the side bar's list and the overlay's open
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();
const media = path.join(__dirname, "..", "media");
const scripts = [require("../../shared/send-guard").SEND_GUARD_SCRIPT, ...["list-keys.js", "page.js"].map((name) => fs.readFileSync(path.join(media, name), "utf8"))];

function classes(names = []) {
	const set = new Set(names);
	return { add: (n) => set.add(n), remove: (n) => set.delete(n), contains: (n) => set.has(n), toggle: (n, on = !set.has(n)) => (on ? set.add(n) : set.delete(n), on) };
}

// A page with the blocks numbered in `numbers`, in the overlay or not
function page({ overlay, numbers }) {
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
			focus() {
				doc.activeElement = el;
				(el.listeners.focus || []).forEach((fn) => fn());
			},
			select() {},
			closest: () => null,
			children: [],
			append(child) {
				el.children.push(child);
			},
			setAttribute() {},
			removeAttribute(name) {
				delete el.dataset[name.replace(/^data-/, "").replace(/-(\w)/g, (_, c) => c.toUpperCase())];
			},
		};
		return el;
	};
	const block = (number) => ({ ...element(), dataset: { number: String(number) }, classList: classes(["pr"]), querySelector: () => null, scrollIntoView() {} });
	const list = element("list");
	let blocks = numbers.map(block);
	Object.defineProperty(list, "innerHTML", { set: (html) => (blocks = [...html.matchAll(/data-number="(\d+)"/g)].map((m) => block(m[1]))) });
	list.querySelectorAll = () => blocks;
	list.querySelector = (selector) => blocks.find((b) => selector.includes(`"${b.dataset.number}"`)) || null;
	const ids = { list, message: element("message"), query: element("query"), clear: element("clear") };
	Object.defineProperty(ids.message, "textContent", { set: () => (ids.message.children = []) });
	const messageButtons = () => ids.message.children.flatMap((row) => row.children);
	ids.message.querySelectorAll = () => messageButtons();
	const posted = [];
	const windowListeners = {};
	const context = {
		console,
		acquireVsCodeApi: () => ({ getState: () => undefined, setState() {}, postMessage: (m) => posted.push(m) }),
		document: Object.assign(doc, {
			body: { classList: classes(overlay ? ["overlay"] : []) },
			getElementById: (id) => ids[id],
			querySelectorAll: (selector) => (selector === "button[data-held]" ? messageButtons().filter((b) => b.dataset.held !== undefined) : []),
			createElement: () => element(),
			addEventListener: (type, fn) => (doc.listeners[type] = doc.listeners[type] || []).push(fn),
		}),
	};
	const scrolled = [];
	context.window = Object.assign(context, { scrollTo: (x, y) => scrolled.push([x, y]), addEventListener: (type, fn) => (windowListeners[type] = windowListeners[type] || []).push(fn) });
	vm.createContext(context);
	for (const script of scripts) vm.runInContext(script, context);
	const selected = () => blocks.filter((b) => b.classList.contains("selected")).map((b) => Number(b.dataset.number));
	const send = (data) => (windowListeners.message || []).forEach((fn) => fn({ data }));
	const focused = () => (doc.activeElement === list ? "list" : doc.activeElement === ids.query ? "search" : "nothing");
	// The page's window getting the focus back, as from switching back to VS Code
	const refocus = () => (windowListeners.focus || []).forEach((fn) => fn({ type: "focus" }));
	const clickMessage = (button) => ids.message.listeners.click.forEach((fn) => fn({ target: { closest: () => button } }));
	return { selected, send, focused, ids, scrolled, refocus, posted, messageButtons, clickMessage };
}

{
	const p = page({ overlay: true, numbers: [7, 3, 9] });
	check("the overlay opens with the list taking the keys and its first pull request selected, not the search box", [p.focused(), p.selected()], ["list", [7]]);
	p.send({ type: "focusSearch" });
	check("Cmd+F still puts the cursor in its search box", p.focused(), "search");
	p.send({ type: "focusList" });
	check("Cmd+5 on an open overlay gives the list the keys again, keeping its selection", [p.focused(), p.selected()], ["list", [7]]);
}
{
	const p = page({ overlay: true, numbers: [] });
	check("an overlay opened before the list arrives has the list take the keys, with nothing to select yet", [p.focused(), p.selected()], ["list", []]);
	p.send({ type: "render", html: '<div class="pr" data-number="4"></div><div class="pr" data-number="5"></div>', message: "" });
	check("its first pull request is selected once the list is drawn", p.selected(), [4]);
	p.send({ type: "render", html: '<div class="pr" data-number="6"></div><div class="pr" data-number="4"></div>', message: "" });
	check("a later list keeps the selection on the same pull request", p.selected(), [4]);
}
{
	const p = page({ overlay: false, numbers: [7, 3] });
	check("the side bar's list takes no focus of its own when its page loads", p.focused(), "nothing");
	p.refocus();
	check("the view getting the focus with nothing in it focused gives the list the keys", p.focused(), "list");
	p.send({ type: "focusSearch" });
	p.refocus();
	check("the view getting the focus back while the search box has the cursor leaves it there", p.focused(), "search");
}

{
	const p = page({ overlay: false, numbers: [7] });
	const render = () => p.send({ type: "render", html: '<div class="pr" data-number="7"></div>', message: "No pull request for this branch", actions: [{ action: "createPullRequest", label: "Create pull request", primary: true }] });
	render();
	const button = () => p.messageButtons()[0];
	p.clickMessage(button());
	p.clickMessage(button());
	check("Create pull request above the list is sent once, however often it's clicked", p.posted.filter((m) => m.type === "createPullRequest").length, 1);
	check("and its button is off from the click", button().disabled, true);
	render();
	check("and stays off when the list is drawn again before it's done", button().disabled, true);
	p.send({ type: "answered", send: p.posted.at(-1).send });
	check("the extension's answer gives it back", button().disabled, false);
}

{
	// The side bar's search button only puts the cursor in the search box,
	// which the overlay always shows
	const menus = require("../package.json").contributes.menus;
	const sideBar = menus["view/title"].filter((m) => m.when === "view == pullRequests.list" && m.command !== "pullRequests.search").map((m) => m.command);
	const overlay = menus["editor/title"].filter((m) => m.when === "activeWebviewPanelId == 'pullRequests.overlay'").map((m) => m.command);
	check("the overlay's title bar has every button the side bar list's has, in the same order", overlay, sideBar);
}

{
	const p = page({ overlay: false, numbers: [7, 3, 9] });
	p.send({ type: "focusSearch" });
	check("Cmd+F scrolls the list back to its top, so no pull request is left half under the search box", p.scrolled.at(-1), [0, 0]);
	p.ids.list.focus();
	p.scrolled.length = 0;
	p.ids.query.focus();
	check("clicking into the search box scrolls the list back to its top too", p.scrolled, [[0, 0]]);
}
check.done();
