// The Clean Up Worktrees page: the rows the extension sends, which you tick,
// alone or a range at a time, and filter. What's ticked is kept here.
const vscode = acquireVsCodeApi();
const list = document.getElementById("list");
const filter = document.getElementById("filter");
const message = document.getElementById("message");
const buttons = { merged: document.getElementById("merged"), clear: document.getElementById("clear"), remove: document.getElementById("remove") };
const WORKTREE = "";

const FOLDER_OPENED = "\ueaf7";

let rows = [];
let checked = false;
let chosen = false;
// Whether the rows have been checked since the page opened, which the filters
// wait for; whether what an earlier page had is back; and where it was
// scrolled to, until the rows it showed are
let everChecked = false;
let started = false;
let scrollBack;
// Text taken back, which may name a pull request not known until then
let queryWaits = false;
const ticked = new Set();
const touched = new Set();
// The row the keys act on, the one a range starts at, and the state a run of
// Shift+Up and Shift+Down gives the rows it passes
let focused;
let anchor;
let run;

const DAY_MS = 24 * 60 * 60 * 1000;
const PULL_REQUESTS = [
	["merged", "Merged"],
	["closed", "Closed"],
	["open", "Open"],
	["draft", "Draft"],
	["none", "No pull request"],
];
const REASONS = [
	["changes", "Uncommitted changes"],
	["locked", "Locked"],
	["used", "In use"],
	["unmerged", "Not merged"],
	["later", "Commits after the merge"],
	["recent", "Used in the last 24 hours"],
	["open", "Pull request open"],
	["default", "The default branch"],
	["unreadable", "Files can't be read"],
];
const AGES = [
	["", "Any time"],
	["1", "Over 1 day"],
	["7", "Over 1 week"],
	["30", "Over 1 month"],
];
const has = (row, reason) => !!row.reasons && row.reasons.includes(reason);
// Each filter: its choices as [value, words, indented], whether a row is one
// of a choice's, and the choices that are on
const groups = [
	{ key: "pr", label: "Pull request", choices: () => PULL_REQUESTS, test: (row, value) => (row.pr || "none") === value },
	{
		key: "safety",
		label: "Safety",
		choices: () => [
			["safe", "Safe"],
			["check", "Check first"],
			...REASONS.filter(([reason]) => groups[1].on.has(reason) || rows.some((row) => has(row, reason))).map((choice) => [...choice, true]),
		],
		test: (row, value) => (value === "safe" ? !!row.safe : value === "check" ? !!row.why && !row.safe : has(row, value)),
	},
	{ key: "used", label: "Last used", single: true, choices: () => AGES, test: (row, value) => !value || Date.now() - row.at > value * DAY_MS },
	{
		key: "author",
		label: "Author",
		choices: () => [...new Set([...rows.map((row) => row.author).filter(Boolean), ...groups[3].on])].sort((a, b) => a.localeCompare(b)).map((author) => [author, author]),
		test: (row, value) => row.author === value,
	},
].map((group) => ({ ...group, on: new Set(), pick: document.getElementById(group.key + "Pick"), button: document.getElementById(group.key + "Filter"), popup: document.getElementById(group.key + "Choices") }));
const clearFilters = document.getElementById("clearFilters");

const query = () => (queryWaits ? "" : filter.value.trim().toLowerCase());
const matches = (row) => [row.fullLabel, row.fullDescription].some((text) => text.toLowerCase().includes(query()));
const inGroup = (row, group) => !everChecked || !group.on.size || [...group.on].some((value) => group.test(row, value));
// The rows the filters let through, all of them but `except`
const shown = (except) => rows.filter((row) => (!query() || matches(row)) && groups.every((group) => group === except || inGroup(row, group)));

function element(tag, className, text) {
	const el = document.createElement(tag);
	el.className = className;
	el.textContent = text || "";
	return el;
}

// A row's description, its pull request a link
function withLink(text, row) {
	const at = row.prText ? text.indexOf(" · " + row.prText) : -1;
	if (at < 0) return [text];
	const from = at + 3;
	const link = element("button", "pr", row.prText);
	link.setAttribute("role", "link");
	link.title = "Open this pull request on GitHub";
	link.tabIndex = row.dir === focused ? 0 : -1;
	return [text.slice(0, from), link, text.slice(from + row.prText.length)];
}

function rowElement(row, i) {
	const on = ticked.has(row.dir);
	const el = element("div", "row" + (row.why && !row.safe ? " unsafe" : "") + (row.dir === focused ? " focused" : ""));
	el.id = "row" + i;
	el.dataset.dir = row.dir;
	el.setAttribute("role", "option");
	el.setAttribute("aria-selected", String(on));
	const icon = element("span", "codicon", WORKTREE);
	icon.setAttribute("aria-hidden", "true");
	const box = element("span", "box", on ? "✓" : "");
	box.setAttribute("aria-hidden", "true");
	const typing = !!query();
	const label = element("span", "label", typing ? row.fullLabel : row.label);
	label.title = row.fullLabel;
	const description = element("span", "description");
	description.append(...withLink(typing ? row.fullDescription : row.description, row));
	description.title = row.fullDescription;
	const reason = element("span", "reason", row.why ? (row.safe ? "✓ Safe: " : "⚠ Check first: ") + row.why : "Checking…");
	reason.title = row.why || "";
	const open = element("button", "open");
	open.title = "Open worktree (⌘Enter)";
	open.setAttribute("aria-label", "Open worktree " + row.fullLabel);
	const openIcon = element("span", "codicon", FOLDER_OPENED);
	openIcon.setAttribute("aria-hidden", "true");
	open.append(openIcon);
	open.tabIndex = row.dir === focused ? 0 : -1;
	el.append(box, icon, label, description, reason, open);
	return el;
}

function drawChoices(group) {
	const others = shown(group);
	const focusOn = [...group.popup.children].indexOf(document.activeElement);
	const focusValue = focusOn < 0 ? undefined : document.activeElement.dataset.value;
	const elements = group.choices().map(([value, words, under]) => {
		const on = group.on.has(value) || (group.single && !value && !group.on.size);
		const count = others.filter((row) => group.test(row, value)).length;
		const el = element("button", "choice" + (on ? " on" : "") + (under ? " under" : ""));
		el.dataset.value = value;
		el.setAttribute("role", group.single ? "menuitemradio" : "menuitemcheckbox");
		el.setAttribute("aria-checked", String(on));
		el.disabled = !count && !on;
		const mark = element("span", "mark", on ? "✓" : "");
		mark.setAttribute("aria-hidden", "true");
		el.append(mark, element("span", "name", words), element("span", "count", String(count)));
		el.addEventListener("click", () => choose(group, value));
		return el;
	});
	group.popup.replaceChildren(...elements);
	if (focusOn >= 0) (elements.find((el) => el.dataset.value === focusValue && !el.disabled) || group.button).focus();
}

function drawFilters() {
	for (const group of groups) {
		const choices = group.choices();
		const on = choices.filter(([value]) => group.on.has(value)).map(([, words]) => words);
		group.button.textContent = group.label + (on.length ? ": " + (on.length > 1 ? on.length : on[0]) : "");
		group.button.className = "menu" + (on.length ? " on" : "");
		group.button.disabled = !checked;
		group.pick.hidden = group.key === "author" && choices.length < 2 && !on.length;
	}
	if (!checked) closeMenus();
	const open = groups.find((group) => !group.popup.hidden);
	if (open) drawChoices(open);
	clearFilters.hidden = !query() && !groups.some((group) => group.on.size);
}

function choose(group, value) {
	const was = group.on.has(value);
	if (group.single) group.on.clear();
	if (was && !group.single) group.on.delete(value);
	else if (!was && value) group.on.add(value);
	run = undefined;
	draw();
	if (group.single) closeMenus(true);
}

// Closes the open menu, the focus going back to its button when asked;
// whether one was open
function closeMenus(focusButton) {
	const open = groups.find((group) => !group.popup.hidden);
	if (!open) return false;
	open.popup.hidden = true;
	open.button.setAttribute("aria-expanded", "false");
	if (focusButton) open.button.focus();
	return true;
}

function openMenu(group) {
	closeMenus();
	group.popup.hidden = false;
	group.button.setAttribute("aria-expanded", "true");
	drawChoices(group);
	group.popup.style.left = "0px";
	const over = group.popup.getBoundingClientRect().right - (window.innerWidth - 8);
	if (over > 0) group.popup.style.left = -over + "px";
	moveInMenu(group, 1);
}

// The focus on the menu's next choice, or its first when it's on none
function moveInMenu(group, by) {
	const choices = [...group.popup.children].filter((el) => !el.disabled);
	if (!choices.length) return;
	const at = choices.indexOf(document.activeElement);
	choices[at < 0 ? 0 : Math.max(0, Math.min(choices.length - 1, at + by))].focus();
}

function draw() {
	drawFilters();
	const now = shown();
	if (!now.some((row) => row.dir === focused)) focused = now.length ? now[0].dir : undefined;
	const inRow = document.activeElement !== list && list.contains(document.activeElement);
	list.replaceChildren(...now.map(rowElement));
	if (inRow) list.focus();
	const at = now.findIndex((row) => row.dir === focused);
	list.setAttribute("aria-activedescendant", at < 0 ? "" : "row" + at);
	message.hidden = !!now.length;
	message.textContent = rows.length ? "No worktrees match." : "";
	const count = ticked.size;
	const hidden = count - now.filter((row) => ticked.has(row.dir)).length;
	buttons.remove.textContent = "Remove " + count + (count === 1 ? " worktree" : " worktrees") + (hidden ? " (" + hidden + " not shown)" : "");
	buttons.remove.disabled = !count;
	buttons.clear.disabled = !count;
	buttons.merged.disabled = !checked || !now.some((row) => row.safe);
	saveState();
}

// What the page shows, kept by the extension for the next one, and taken back
let saved;
function saveState() {
	if (!started) return;
	const state = { ticks: [...ticked], chosen, query: filter.value, filters: Object.fromEntries(groups.map((group) => [group.key, [...group.on]])), scroll: scrollBack === undefined ? window.scrollY || 0 : scrollBack };
	if (JSON.stringify(state) === saved) return;
	saved = JSON.stringify(state);
	vscode.postMessage({ type: "state", state });
}
function takeBack(state) {
	for (const dir of state.ticks) setTick(dir, true);
	chosen = state.chosen;
	filter.value = state.query;
	queryWaits = !everChecked;
	for (const group of groups) for (const value of state.filters[group.key] || []) group.on.add(value);
	scrollBack = state.scroll;
}

function setTick(dir, on) {
	touched.add(dir);
	if (on) ticked.add(dir);
	else ticked.delete(dir);
}

function setRange(from, to, on) {
	const dirs = shown().map((row) => row.dir);
	const start = dirs.indexOf(from);
	const end = dirs.indexOf(to);
	const first = start < 0 ? end : Math.min(start, end);
	for (const dir of dirs.slice(first, Math.max(start, end) + 1)) setTick(dir, on);
}

function toggle(dir, range) {
	const on = !ticked.has(dir);
	if (range) setRange(anchor, dir, on);
	else setTick(dir, on);
	focused = dir;
	anchor = dir;
	run = undefined;
	draw();
}

function move(by, range) {
	const dirs = shown().map((row) => row.dir);
	if (!dirs.length) return;
	const to = dirs[Math.max(0, Math.min(dirs.length - 1, dirs.indexOf(focused) + by))];
	if (range) {
		if (!run) run = { from: dirs.includes(anchor) ? anchor : focused, on: !ticked.has(to) };
		setRange(run.from, to, run.on);
	} else run = undefined;
	focused = to;
	draw();
	const el = [...list.children].find((row) => row.dataset.dir === to);
	if (el) el.scrollIntoView({ block: "nearest" });
}

function tickOnly(among, wanted) {
	for (const row of among) setTick(row.dir, wanted(row));
	run = undefined;
	draw();
}

function remove() {
	if (ticked.size) vscode.postMessage({ type: "remove", dirs: rows.map((row) => row.dir).filter((dir) => ticked.has(dir)) });
}

const openWorktree = (dir) => {
	saveState();
	vscode.postMessage({ type: "open", dir });
};
list.addEventListener("click", (e) => {
	const row = e.target.closest(".row");
	if (!row) return;
	const { dir } = row.dataset;
	if (e.target.closest(".pr")) vscode.postMessage({ type: "openPullRequest", dir });
	else if (e.target.closest(".open") || e.metaKey || e.ctrlKey) openWorktree(dir);
	else toggle(dir, e.shiftKey);
});
// The keys stay on the list when a row's button is clicked
list.addEventListener("mousedown", (e) => {
	if (!e.target.closest(".open, .pr")) return;
	e.preventDefault();
	list.focus();
});
filter.addEventListener("input", () => {
	queryWaits = false;
	run = undefined;
	draw();
});
buttons.merged.addEventListener("click", () => tickOnly(shown(), (row) => !!row.safe));
buttons.clear.addEventListener("click", () => tickOnly(rows, () => false));
buttons.remove.addEventListener("click", remove);
for (const group of groups) {
	group.button.addEventListener("click", (e) => {
		e.stopPropagation();
		if (group.popup.hidden) openMenu(group);
		else closeMenus();
	});
	group.popup.addEventListener("click", (e) => e.stopPropagation());
}
document.addEventListener("click", () => closeMenus());
clearFilters.addEventListener("click", () => {
	filter.value = "";
	for (const group of groups) group.on.clear();
	run = undefined;
	draw();
	list.focus();
});

document.addEventListener("keydown", (e) => {
	const inFilter = e.target === filter;
	const open = groups.find((group) => !group.popup.hidden);
	const closed = groups.find((group) => group.button === e.target);
	const arrow = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
	if (e.key === "Tab") return void closeMenus(true);
	if (open && e.key === "Escape") closeMenus(true);
	if (open && arrow) moveInMenu(open, arrow);
	else if (closed && e.key === "ArrowDown") openMenu(closed);
	if ((open && (arrow || e.key === "Escape")) || (closed && e.key === "ArrowDown")) return e.preventDefault();
	if (e.target && e.target.tagName === "BUTTON" && (e.key === "Enter" || e.key === " ")) return;
	const command = e.metaKey || e.ctrlKey;
	if (e.key === "ArrowDown" || e.key === "ArrowUp") {
		if (inFilter) list.focus();
		else move(e.key === "ArrowDown" ? 1 : -1, e.shiftKey);
	} else if (e.key === " " && !inFilter) {
		if (focused) toggle(focused, e.shiftKey);
	} else if (command && e.key.toLowerCase() === "a" && !(inFilter && filter.value)) {
		for (const row of shown()) setTick(row.dir, true);
		run = undefined;
		draw();
	} else if (command && e.key.toLowerCase() === "f") {
		filter.focus();
		filter.select();
	} else if (e.key === "Enter" && command) {
		if (focused) openWorktree(focused);
	} else if (e.key === "Enter") remove();
	else if (e.key === "Escape") {
		if (inFilter && filter.value) {
			filter.value = "";
			draw();
		} else vscode.postMessage({ type: "close" });
	} else {
		if (!inFilter && !command && !e.altKey && e.key.length === 1) filter.focus();
		return;
	}
	e.preventDefault();
});

window.addEventListener("message", ({ data }) => {
	if (!data || data.type !== "rows") return;
	rows = data.rows;
	checked = data.checked;
	if (checked) {
		everChecked = true;
		queryWaits = false;
	}
	if (!started && data.restore) takeBack(data.restore);
	started = true;
	if (data.untick) ticked.clear();
	const dirs = new Set(rows.map((row) => row.dir));
	for (const dir of [...ticked]) if (!dirs.has(dir)) ticked.delete(dir);
	if (!dirs.has(anchor)) anchor = undefined;
	if (checked && !chosen) {
		chosen = true;
		for (const row of rows) if (row.safe && !touched.has(row.dir)) ticked.add(row.dir);
	}
	draw();
	if (!everChecked || scrollBack === undefined) return;
	window.scrollTo(0, scrollBack);
	scrollBack = undefined;
});

let scrolling;
window.addEventListener("scroll", () => {
	clearTimeout(scrolling);
	scrolling = setTimeout(saveState, 200);
});

list.focus();
vscode.postMessage({ type: "ready" });
