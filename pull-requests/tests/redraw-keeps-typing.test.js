// Checks that a page drawn again while you type carries on where you were:
// on the overview the box you were typing in keeps focus, its cursor and
// selection and its scroll. The page's script run in Node against a small
// stand-in page.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { fakeVscode, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);

// A small element: classes, data, an id, a parent, and a text box's value,
// cursor and focus
function element(doc, { tag = "div", id = "", className = "", data = {}, value = "", hidden = false, attrs = {} } = {}) {
	const listeners = {};
	const el = {
		tagName: tag.toUpperCase(),
		id,
		className,
		dataset: { ...data },
		value,
		hidden,
		disabled: false,
		checked: !!attrs.checked,
		name: attrs.name || "",
		type: attrs.type || "",
		children: [],
		parent: undefined,
		selectionStart: value.length,
		selectionEnd: value.length,
		selectionDirection: "none",
		scrollTop: 0,
		attributes: { ...attrs },
		setAttribute(name, v) {
			this.attributes[name] = v;
		},
		append(...kids) {
			for (const k of kids) {
				k.parent = el;
				el.children.push(k);
			}
			return el;
		},
		matches(selector) {
			return selector.split(",").some((one) => {
				const parts = one.trim().split(/\s+/);
				if (parts.length > 1) return el.matches(parts.at(-1)) && !!el.parent && !!el.parent.closest(parts.slice(0, -1).join(" "));
				const s = parts[0];
				if (s === "textarea") return el.tagName === "TEXTAREA";
				if (s.startsWith("input")) return el.tagName === "INPUT" && (s === "input:not([type])" ? !el.type : s === "input[type=text]" ? el.type === "text" : true);
				const m = s.match(/^\.([\w-]+)(?:\[data-([\w-]+)\])?$/);
				return !!m && el.className.split(" ").includes(m[1]) && (!m[2] || m[2] in el.dataset);
			});
		},
		closest(selector) {
			for (let n = el; n; n = n.parent) if (n.matches && n.matches(selector)) return n;
			return null;
		},
		contains(other) {
			for (let n = other; n; n = n.parent) if (n === el) return true;
			return false;
		},
		all() {
			return el.children.flatMap((k) => [k, ...k.all()]);
		},
		querySelectorAll(selector) {
			return el.all().filter((n) => n.matches(selector));
		},
		querySelector(selector) {
			return el.querySelectorAll(selector)[0] || null;
		},
		focus() {
			doc.activeElement = el;
		},
		setSelectionRange(start, end, direction = "none") {
			el.selectionStart = Math.min(start, el.value.length);
			el.selectionEnd = Math.min(end, el.value.length);
			el.selectionDirection = direction;
		},
		addEventListener(type, fn) {
			(listeners[type] = listeners[type] || []).push(fn);
		},
		fire(type, extra = {}) {
			for (const fn of listeners[type] || []) fn({ type, target: el, preventDefault() {}, ...extra });
		},
	};
	return el;
}

function documentOf() {
	const doc = { activeElement: undefined, listeners: {} };
	doc.body = element(doc, { tag: "body" });
	doc.getElementById = (id) => doc.body.all().find((n) => n.id === id) || null;
	doc.querySelector = (selector) => {
		const m = selector.match(/^input\[name=(\w+)\](?:\[value=(\w+)\])?(:checked)?(:not\(:disabled\))?$/);
		if (m) return doc.body.all().find((n) => n.tagName === "INPUT" && n.name === m[1] && (!m[2] || n.value === m[2]) && (!m[3] || n.checked) && (!m[4] || !n.disabled)) || null;
		return doc.body.querySelector(selector);
	};
	doc.querySelectorAll = (selector) => doc.body.querySelectorAll(selector);
	doc.addEventListener = (type, fn) => (doc.listeners[type] = doc.listeners[type] || []).push(fn);
	return doc;
}

// The overview: the box you type in keeps focus and its cursor across a redraw
{
	const source = fs.readFileSync(path.join(__dirname, "..", "media", "overview.js"), "utf8");
	const grab = (name) => (source.match(new RegExp(`\\nfunction ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\n`)) || [""])[0];
	const render = source.slice(source.indexOf('if (e.data.type === "render")'), source.indexOf('if (e.data.type === "acted")'));
	check(
		"the overview notes the box being typed in before it draws the page again, and puts you back in it after",
		[!!grab("typingAt") && !!grab("typeOn"), render.indexOf("typingAt()") > -1 && render.indexOf("typingAt()") < render.indexOf("page.innerHTML = e.data.html"), render.indexOf("typeOn(") > render.indexOf("page.innerHTML = e.data.html")],
		[true, true, true],
	);
	const doc = documentOf();
	const page = element(doc, { id: "page" });
	doc.body.append(page);
	// The page drawn with what was typed put back, as the render handler
	// does before it puts you back in the box
	const draw = (value = "") => {
		page.children = [];
		const thread = element(doc, { className: "thread", data: { thread: "T1" } }).append(element(doc, { className: "reply-box" }).append(element(doc, { tag: "textarea", value })));
		const comment = element(doc, { className: "comment", data: { id: "C1" } }).append(element(doc, { className: "comment-edit" }).append(element(doc, { tag: "textarea", value })));
		page.append(element(doc, { tag: "textarea", id: "reviewText", value }), thread, comment);
	};
	const context = vm.createContext({ document: doc, page });
	// Without them, stand-ins that keep nothing, so the checks below fail
	// rather than stop the run
	vm.runInContext(`${grab("typingAt") || "function typingAt() {}"}${grab("typeOn") || "function typeOn() {}"}; this.typingAt = typingAt; this.typeOn = typeOn;`, context);
	const redraw = () => {
		const at = context.typingAt();
		draw(doc.activeElement && doc.activeElement.value);
		context.typeOn(at);
	};
	const cases = [
		["the review box", () => doc.getElementById("reviewText")],
		["a reply box", () => page.querySelector(".thread[data-thread]").querySelector(".reply-box textarea")],
		["a comment being edited", () => page.querySelector(".comment[data-id]").querySelector(".comment-edit textarea")],
	];
	for (const [what, find] of cases) {
		draw();
		const box = find();
		box.value = "Count the items";
		box.focus();
		box.setSelectionRange(6, 9, "backward");
		box.scrollTop = 40;
		redraw();
		const again = find();
		check(`${what} keeps focus, its cursor and selection, and where it's scrolled to when the overview is drawn again`, [doc.activeElement === again, again.selectionStart, again.selectionEnd, again.selectionDirection, again.scrollTop], [true, 6, 9, "backward", 40]);
	}
	draw();
	doc.activeElement = undefined;
	redraw();
	check("with no box being typed in, a redraw focuses nothing", doc.activeElement, undefined);
}

check.done();
