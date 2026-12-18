// The Commits page's script run in Node against a small stand-in for the
// page's document: elements with classes, data, children and events that
// bubble, and selectors of a tag, classes and [data-x="y"], comma-separated
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

class ClassList {
	constructor(node) {
		this.node = node;
	}
	get set() {
		return new Set(this.node.className.split(/\s+/).filter(Boolean));
	}
	write(set) {
		this.node.className = [...set].join(" ");
	}
	add(...names) {
		const set = this.set;
		names.forEach((n) => set.add(n));
		this.write(set);
	}
	remove(...names) {
		const set = this.set;
		names.forEach((n) => set.delete(n));
		this.write(set);
	}
	contains(name) {
		return this.set.has(name);
	}
	toggle(name, on = !this.contains(name)) {
		on ? this.add(name) : this.remove(name);
		return on;
	}
}

// One compound selector: a tag, classes and [data-x="y"] attributes
function matches(node, selector) {
	return selector.split(",").some((part) => {
		const text = part.trim();
		const tag = (text.match(/^[a-z]+/i) || [])[0];
		const classes = [...text.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
		const attrs = [...text.matchAll(/\[([\w-]+)="([^"]*)"\]/g)].map((m) => [m[1], m[2]]);
		if (tag && node.tagName !== tag.toUpperCase()) return false;
		if (!classes.every((c) => node.classList.contains(c))) return false;
		return attrs.every(([name, value]) => node.getAttribute(name) === value);
	});
}

class Node {
	constructor(tag, doc) {
		this.tagName = tag.toUpperCase();
		this.ownerDocument = doc;
		this.children = [];
		this.parentNode = null;
		this.className = "";
		this.attributes = {};
		this.dataset = {};
		this.style = {};
		this.listeners = {};
		this.hidden = false;
		this.title = "";
		this.text = "";
		this.classList = new ClassList(this);
	}
	get firstChild() {
		return this.children[0] || null;
	}
	get textContent() {
		return this.text + this.children.map((c) => c.textContent).join("");
	}
	set textContent(value) {
		this.children = [];
		this.text = String(value);
	}
	set innerHTML(html) {
		this.children = [];
		this.html = html;
	}
	get innerHTML() {
		return this.html || "";
	}
	insertAdjacentHTML(where, html) {
		const node = new Node("svg", this.ownerDocument);
		node.html = html;
		node.className = (html.match(/class="([^"]*)"/) || [])[1] || "";
		this.append(node);
	}
	setAttribute(name, value) {
		this.attributes[name] = String(value);
		if (name.startsWith("data-")) this.dataset[camel(name.slice(5))] = String(value);
		if (name === "class") this.className = String(value);
	}
	getAttribute(name) {
		if (name.startsWith("data-")) return this.dataset[camel(name.slice(5))];
		return this.attributes[name];
	}
	append(...nodes) {
		for (const n of nodes) {
			const node = typeof n === "string" ? Object.assign(new Node("#text", this.ownerDocument), { text: n }) : n;
			if (node.parentNode) node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
			node.parentNode = this;
			this.children.push(node);
		}
	}
	replaceWith(node) {
		const parent = this.parentNode;
		if (!parent) return;
		if (node.parentNode) node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
		parent.children = parent.children.map((c) => (c === this ? node : c));
		node.parentNode = parent;
		this.parentNode = null;
	}
	contains(other) {
		for (let n = other; n; n = n.parentNode) if (n === this) return true;
		return false;
	}
	replaceChildren(...nodes) {
		this.children = [];
		this.text = "";
		this.append(...nodes);
	}
	*walk() {
		for (const c of this.children) {
			yield c;
			yield* c.walk();
		}
	}
	querySelectorAll(selector) {
		return [...this.walk()].filter((n) => n.tagName !== "#TEXT" && matches(n, selector));
	}
	querySelector(selector) {
		return this.querySelectorAll(selector)[0] || null;
	}
	closest(selector) {
		for (let n = this; n; n = n.parentNode) if (n.classList && matches(n, selector)) return n;
		return null;
	}
	addEventListener(type, fn) {
		(this.listeners[type] = this.listeners[type] || []).push(fn);
	}
	focus() {
		this.ownerDocument.activeElement = this;
	}
	select() {}
	scrollIntoView(options) {
		this.ownerDocument.scrolledTo = { node: this, options };
	}
	getBoundingClientRect() {
		return { left: 0, right: 0, top: 0, bottom: 0 };
	}
}

// An event of this type fired at the node, through its parents to the
// document, as the browser bubbles it; returns the event
function fire(node, type, extra = {}) {
	const event = {
		type,
		target: node,
		defaultPrevented: false,
		stopped: false,
		preventDefault() {
			this.defaultPrevented = true;
		},
		stopPropagation() {
			this.stopped = true;
		},
		...extra,
	};
	for (let n = node; n && !event.stopped; n = n.parentNode) for (const fn of n.listeners[type] || []) fn.call(n, event);
	return event;
}

// The Commits page's own inline scripts, which run before its script
const commitsInline = () => [...require("../commits-page").pageHtml({ cspSource: "x", nonce: "n", script: "s", style: "c" }).matchAll(/<script nonce="n">([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");

// The page with the HTML the extension gives it, its script run, and what it
// posts back. `theme` holds the CSS variables VS Code sets on the page's
// root, by name, as getComputedStyle reads them
function openPage(html, { theme, inline = commitsInline(), script = path.join(__dirname, "..", "media", "commits.js") } = {}) {
	const doc = new Node("#document", null);
	doc.ownerDocument = doc;
	// The page's root, whose style the script can set CSS variables on
	const rootStyle = new Map();
	doc.documentElement = { style: { setProperty: (k, v) => rootStyle.set(k, String(v)), removeProperty: (k) => rootStyle.delete(k), getPropertyValue: (k) => rootStyle.get(k) || "" }, addEventListener: () => {} };
	doc.activeElement = null;
	doc.createElement = (tag) => new Node(tag, doc);
	doc.createElementNS = (_, tag) => new Node(tag, doc);
	doc.body = new Node("body", doc);
	doc.append(doc.body);
	if (/<body class="overlay">/.test(html)) doc.body.className = "overlay";
	// Every element with an id in the page's HTML, flat under the body
	for (const [, tag, attrs] of html.matchAll(/<(\w+)([^>]*\sid="[^"]+"[^>]*)>/g)) {
		const node = new Node(tag, doc);
		for (const [, name, value] of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) node.setAttribute(name, value);
		if (/\shidden(\s|$)/.test(attrs)) node.hidden = true;
		node.id = node.attributes.id;
		doc.body.append(node);
	}
	doc.getElementById = (id) => doc.querySelectorAll("*").find((n) => n.id === id) || null;
	const all = doc.querySelectorAll.bind(doc);
	doc.querySelectorAll = (selector) => (selector === "*" ? [...doc.walk()] : all(selector));
	const posted = [];
	let saved;
	const windowListeners = {};
	const context = {
		console,
		document: doc,
		acquireVsCodeApi: () => ({ getState: () => saved, setState: (s) => (saved = s), postMessage: (m) => posted.push(m) }),
		setTimeout,
		clearTimeout,
		innerWidth: 800,
		scrollBy: () => {},
		scrollY: 0,
		scrollTo: (x, y) => (context.scrollY = y),
		addEventListener: (type, fn) => (windowListeners[type] = windowListeners[type] || []).push(fn),
	};
	if (theme) context.getComputedStyle = () => ({ getPropertyValue: (name) => rootStyle.get(name) || theme[name] || "" });
	context.window = context;
	vm.createContext(context);
	vm.runInContext(inline, context);
	vm.runInContext(fs.readFileSync(script, "utf8"), context);
	const send = (data) => (windowListeners.message || []).forEach((fn) => fn({ data }));
	// Scrolled to y, as you would
	const scroll = (y) => ((context.scrollY = y), (windowListeners.scroll || []).forEach((fn) => fn({})));
	return { doc, posted, send, fire, rootStyle, scroll, scrolled: () => context.scrollY };
}

module.exports = { openPage, fire };
