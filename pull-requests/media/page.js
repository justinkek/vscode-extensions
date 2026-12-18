// The pull request list's page: a click selects a block, Enter or a
// double-click opens it: the This Pull Request view's opens its overview, an
// open one in the list its worktree and a merged one its files and commits
// in This Pull Request. Space or
// Shift+Enter opens the overview, the arrow keys, Home and End move the
// selection, typing goes to the search box, and a group's header collapses
// it, as Left does the selected pull request's group; Down from the last
// pull request, or Up from the first of a group, opens a collapsed group
// next to it. The search box at the top sends each keystroke to the extension, which
// waits for typing to pause; Down moves into the list and Escape empties it,
// or when empty goes back to the list. The extension draws the list and sends it again when it
// changes; the selection and the box's text are the page's own.
const vscode = acquireVsCodeApi();
// The This Pull Request block's page also runs the review box's script, which
// can't ask for the API a second time
window.vscodeApi = vscode;
const list = document.getElementById("list");
const message = document.getElementById("message");
const query = document.getElementById("query");
const clear = document.getElementById("clear");
const state = vscode.getState() || {};
// The list in VS Code's floating overlay, which Escape closes
const overlay = document.body.classList.contains("overlay");
let selected = state.selected;
// The pull requests picked together, like Finder: Shift+click picks the range
// from the last one clicked, Cmd+click adds or takes one out. A drag of any
// of them carries them all. `selected` is always one of them.
let picked = new Set(selected === undefined ? [] : [selected]);
let anchor = selected;

const save = () => vscode.setState({ selected, query: query.value });
const blocks = () => [...list.querySelectorAll(".group:not(.collapsed) .pr")];
const numberOf = (block) => Number(block.dataset.number);
// What opening a block does: its files and commits when it has a Show Files
// and Commits button, else its overview when it has an Open Overview button,
// else its worktree when it has an Open in Worktree button, else GitHub
const openOf = (block) => ["showMerged", "openOverview", "open"].find((action) => block.querySelector(`button[data-action="${action}"]`)) || "openOnGitHub";

// `how` "toggle" adds this one or takes it out, "range" picks every block
// shown from the anchor to it, "keep" leaves the picked ones as they are;
// with none, only it is picked
function select(number, scroll, how) {
	const shown = blocks().map(numberOf);
	if (how === "range" && shown.includes(anchor) && shown.includes(number)) {
		const [from, to] = [shown.indexOf(anchor), shown.indexOf(number)].sort((a, b) => a - b);
		picked = new Set(shown.slice(from, to + 1));
	} else if (how === "toggle") {
		if (picked.has(number) && picked.size > 1) {
			picked.delete(number);
			number = [...picked].pop();
		} else picked.add(number);
		anchor = number;
	} else if (how !== "keep") {
		picked = new Set([number]);
		anchor = number;
	}
	picked.add(number);
	selected = number;
	save();
	for (const block of list.querySelectorAll(".pr")) {
		const on = picked.has(numberOf(block));
		block.classList.toggle("selected", on);
		block.setAttribute("aria-selected", String(on));
	}
	const block = list.querySelector(`.pr[data-number="${number}"]`);
	if (block && scroll) block.scrollIntoView({ block: "nearest" });
}

// The Load more row under the merged ones asks for more of them instead
function open(number) {
	const block = list.querySelector(`.pr[data-number="${number}"]`);
	if (block && block.classList.contains("more")) return block.classList.contains("loading") || vscode.postMessage({ type: "loadMore" });
	if (block) vscode.postMessage({ type: openOf(block), number });
}

list.addEventListener("click", (e) => {
	const block = e.target.closest(".pr");
	const button = e.target.closest("button[data-action]");
	if (button && block) return vscode.postMessage({ type: button.dataset.action, number: numberOf(block) });
	const header = e.target.closest(".header");
	if (header) return toggleGroup(header.parentElement);
	if (block) select(numberOf(block), false, block.classList.contains("more") ? undefined : e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : undefined);
	if (block && block.classList.contains("more")) open(numberOf(block));
});

list.addEventListener("dblclick", (e) => {
	const block = e.target.closest(".pr");
	if (block && !e.target.closest("button") && !block.classList.contains("more")) open(numberOf(block));
});

// The right-click menu acts on the block under it, so it's selected first
list.addEventListener("contextmenu", (e) => {
	const block = e.target.closest(".pr");
	if (block && !picked.has(numberOf(block))) select(numberOf(block));
});

function toggleGroup(group) {
	const collapsed = group.classList.toggle("collapsed");
	group.querySelector(".header").setAttribute("aria-expanded", String(!collapsed));
	vscode.postMessage({ type: "toggle", group: group.dataset.group });
}

// The first collapsed group below a block, which Down from the last block
// shown opens
function groupBelow(block) {
	const groups = [...list.querySelectorAll(".group")];
	return groups.slice(groups.indexOf(block.closest(".group")) + 1).find((group) => group.classList.contains("collapsed"));
}

// The collapsed group just above a block that is the first its group
// shows, which Up from it opens
function groupAbove(block) {
	const group = block.closest(".group");
	const first = [...group.querySelectorAll(".pr")].find((b) => !b.classList.contains("more"));
	if (first !== block) return undefined;
	const groups = [...list.querySelectorAll(".group")];
	const above = groups[groups.indexOf(group) - 1];
	return above && above.classList.contains("collapsed") ? above : undefined;
}

// The group Down opened, whose first pull request is selected once its rows
// are drawn, or Up opened, whose last is; a line saying it has none, or
// another key or click, stops the wait
let opened;
let openedFromBelow = false;
function selectOpened() {
	const group = opened && list.querySelector(`.group[data-group="${opened}"]`);
	if (!group || group.classList.contains("collapsed")) return (opened = undefined);
	const rows = [...group.querySelectorAll(".pr")].filter((block) => !block.classList.contains("more"));
	const first = openedFromBelow ? rows[rows.length - 1] : rows[0];
	if (first) {
		opened = undefined;
		return select(numberOf(first), true);
	}
	if (group.querySelector(".note")) opened = undefined;
}

list.addEventListener("mousedown", () => (opened = undefined));

list.addEventListener("keydown", (e) => {
	// A row's button reached with Tab is pressed, not the selected row
	if ((e.key === "Enter" || e.key === " ") && e.target && e.target.closest && e.target.closest("button")) return;
	// Escape with several picked keeps only the one last moved to
	if (e.key === "Escape" && picked.size > 1) {
		e.preventDefault();
		return select(selected);
	}
	const all = blocks();
	const at = all.findIndex((block) => numberOf(block) === selected);
	const below = at >= 0 && at === all.length - 1 ? groupBelow(all[at]) : undefined;
	const above = at >= 0 ? groupAbove(all[at]) : undefined;
	const action = window.PullRequestListKeys.listKey(e, at, all.length, { below: !!below, above: !!above });
	if (!action) return;
	e.preventDefault();
	opened = undefined;
	if (action.expand) {
		const group = action.above ? above : below;
		opened = group.dataset.group;
		openedFromBelow = !!action.above;
		toggleGroup(group);
		selectOpened();
	} else if (action.collapse) {
		// Left closes the selected pull request's group; the selection goes to
		// the next one shown below it, else the nearest above
		const group = all[at].closest(".group");
		toggleGroup(group);
		const next = all.find((block, i) => i > at && block.closest(".group") !== group) || all.filter((block, i) => i < at && block.closest(".group") !== group).pop();
		if (next) select(numberOf(next), true);
	} else if (action.move !== undefined) select(numberOf(all[action.move]), true);
	else if (action.extend !== undefined) select(numberOf(all[action.extend]), true, "range");
	else if (action.reorder) moveSelected(all[at], action.reorder);
	else if (action.open) open(selected);
	else if (action.overview && selected === -1) open(selected);
	else if (action.overview) vscode.postMessage({ type: "openOverview", number: selected });
	else if (action.search !== undefined) {
		// The search box is hidden in the This Pull Request view
		if (query.closest("[hidden]")) return;
		query.focus();
		if (action.search) {
			query.value += action.search;
			searchChanged();
		}
	}
});

// The Ready, Ready · Later, Draft and Draft · Later groups' blocks, the ones you can
// put in your own order
const ORDERED_GROUPS = ["ready", "ready-later", "draft", "draft-later"];
const orderable = (block) => !!block && !block.classList.contains("more") && ORDERED_GROUPS.includes((block.closest(".group") || {}).dataset?.group);
const groupBlocks = (block) => [...block.closest(".group").querySelectorAll(".pr")].filter((b) => !b.classList.contains("more"));

// Asks the extension to put pull requests just before another, in the order
// given, or at the end of `group` (their own when absent) when `before` is
// absent. `numbers` is one number or several.
const reorder = (numbers, before, group) => {
	const all = [].concat(numbers);
	vscode.postMessage({ type: "reorder", number: all[0], numbers: all, before: before === undefined ? null : before, group: group || null });
};

// Alt+Up or Alt+Down moves the selected block one place up or down its group
function moveSelected(block, step) {
	if (!orderable(block)) return;
	const rows = groupBlocks(block);
	const at = rows.indexOf(block);
	if (step < 0 && at > 0) reorder(numberOf(block), numberOf(rows[at - 1]));
	if (step > 0 && at < rows.length - 1) reorder(numberOf(block), rows[at + 2] ? numberOf(rows[at + 2]) : undefined);
}

// Dragging a block sets your order: a line shows where it will land, above
// or below the block under the pointer. Dropped into the other group, or onto
// its heading, it's also marked ready for review or made a draft.
let dragged;
// The blocks a drag carries: every picked one that can be ordered, in the
// order shown, when the dragged one is picked; else only it
let carried = [];
// The Ready or Draft heading, or an empty group's drop row, under the
// pointer, where a drop lands at the end of that group
const groupHeader = (e) => {
	const header = e.target.closest && e.target.closest(".header, .drop-here");
	return header && ORDERED_GROUPS.includes(header.dataset.group) ? header : undefined;
};
function clearDropLine() {
	for (const block of list.querySelectorAll(".drop-before, .drop-after, .drop-into, .drop-group")) block.classList.remove("drop-before", "drop-after", "drop-into", "drop-group");
}
// What a drop into the group does to the pull requests carried: a drop into
// Ready or Draft sets each one's draft state on GitHub, and a drop into or out
// of a Later group moves it in the Later list
function dropText(group) {
	const from = carried.map((b) => b.closest(".group").dataset.group);
	const draft = group.startsWith("draft");
	const later = group.endsWith("-later");
	const does = [];
	if (from.some((g) => g.startsWith("draft") !== draft)) does.push(draft ? "convert to draft" : "mark ready for review");
	if (from.some((g) => g.endsWith("-later") !== later)) does.push(later ? "move to Later" : "move out of Later");
	if (!does.length) does.push("move here");
	return "Drop to " + does.join(" and ");
}
// Each empty group's drop row reads as a placeholder out of a drag and says
// what a drop there does during one
function labelDropRows() {
	for (const row of list.querySelectorAll(".drop-here")) {
		row.textContent = dragged ? dropText(row.dataset.group) : "No pull requests";
		row.title = row.textContent;
	}
}
list.addEventListener("mousedown", (e) => {
	const block = e && e.target && e.target.closest && e.target.closest(".pr");
	if (orderable(block) && !e.target.closest("button")) block.draggable = true;
});
list.addEventListener("dragstart", (e) => {
	const block = e.target.closest && e.target.closest(".pr");
	if (!orderable(block)) return e.preventDefault();
	dragged = block;
	carried = picked.has(numberOf(block)) ? blocks().filter((b) => picked.has(numberOf(b)) && orderable(b)) : [block];
	if (!carried.includes(block)) carried = [block];
	for (const b of carried) b.classList.add("dragging");
	// The empty groups' drop rows light up while a drag is under way. Only
	// their colours change: Chromium drops a drag whose block moves while it starts.
	list.classList.add("dragging");
	labelDropRows();
	// The block's own dragend, as a redraw during the drag takes the block out
	// of the list and its dragend then never reaches the list
	block.addEventListener("dragend", endDrag, { once: true });
	e.dataTransfer.effectAllowed = "move";
	e.dataTransfer.setData("text/plain", String(numberOf(block)));
});
list.addEventListener("dragover", (e) => {
	const block = e.target.closest && e.target.closest(".pr");
	clearDropLine();
	const group = dragged && e.target.closest && e.target.closest(".group");
	if (group && ORDERED_GROUPS.includes(group.dataset.group)) group.classList.add("drop-group");
	const header = dragged && groupHeader(e);
	if (header) {
		e.preventDefault();
		e.dataTransfer.dropEffect = "move";
		return header.classList.add("drop-into");
	}
	if (!dragged || !orderable(block)) return;
	e.preventDefault();
	e.dataTransfer.dropEffect = "move";
	if (carried.includes(block)) return;
	const box = block.getBoundingClientRect();
	block.classList.add(e.clientY < box.top + box.height / 2 ? "drop-before" : "drop-after");
});
list.addEventListener("drop", (e) => {
	const block = e.target.closest && e.target.closest(".pr");
	const after = !!block && block.classList.contains("drop-after");
	clearDropLine();
	const header = dragged && groupHeader(e);
	if (header) {
		e.preventDefault();
		return reorder(carried.map(numberOf), undefined, header.dataset.group);
	}
	if (!dragged || !orderable(block) || carried.includes(block)) return;
	e.preventDefault();
	const rows = groupBlocks(block).filter((b) => !carried.includes(b));
	const next = after ? rows[rows.indexOf(block) + 1] : block;
	reorder(carried.map(numberOf), next ? numberOf(next) : undefined, block.closest(".group").dataset.group);
});
function endDrag() {
	clearDropLine();
	list.classList.remove("dragging");
	for (const b of carried) b.classList.remove("dragging");
	if (dragged) dragged.draggable = false;
	dragged = undefined;
	carried = [];
	labelDropRows();
}
list.addEventListener("dragend", endDrag);

// The list takes the keys when the view is focused, as from Cmd+5, unless
// something in it already has them, with this branch's block selected, or
// the first, when nothing shown is
function focusList(always) {
	if (!always && document.activeElement && document.activeElement !== document.body) return;
	list.focus();
	const all = blocks();
	if (all.some((block) => numberOf(block) === selected)) return select(selected, true);
	const start = all.find((block) => block.classList.contains("here")) || all[0];
	if (start) select(numberOf(start), true);
}
window.addEventListener("focus", () => focusList());

function searchChanged() {
	clear.hidden = !query.value;
	save();
	vscode.postMessage({ type: "search", text: query.value });
}

query.addEventListener("input", searchChanged);

// The list goes back to its top whenever the search box takes the cursor,
// so no pull request is left half under it
query.addEventListener("focus", () => window.scrollTo(0, 0));

query.addEventListener("keydown", (e) => {
	if (e.key === "Escape" && query.value) {
		e.preventDefault();
		query.value = "";
		searchChanged();
	} else if (e.key === "Escape") {
		e.preventDefault();
		if (overlay) vscode.postMessage({ type: "close" });
		else focusList(true);
	} else if (e.key === "ArrowDown") {
		e.preventDefault();
		const first = blocks()[0];
		list.focus();
		if (first) select(numberOf(first), true);
	} else if (e.key === "Enter") {
		e.preventDefault();
		const first = blocks()[0];
		if (first) {
			list.focus();
			select(numberOf(first), true);
		}
	}
});

clear.addEventListener("click", () => {
	query.value = "";
	searchChanged();
	query.focus();
});

// Cmd+F anywhere on the page goes to the search box, and in the overlay
// Escape anywhere else closes it
document.addEventListener("keydown", (e) => {
	if (overlay && e.key === "Escape" && !e.defaultPrevented) {
		e.preventDefault();
		return vscode.postMessage({ type: "close" });
	}
	if ((e.metaKey || e.ctrlKey) && e.key === "f") {
		e.preventDefault();
		query.focus();
		query.select();
	}
});

// The list as last drawn
let drawn;
// Each block's dot and note saying what's new since you last opened it,
// set in place
function showMarks(marks) {
	for (const block of list.querySelectorAll(".pr")) {
		const news = marks[numberOf(block)];
		if (news === undefined) continue;
		let dot = block.querySelector(".new");
		let note = block.querySelector(".news");
		if (!news) {
			if (dot) dot.remove();
			if (note) note.remove();
			continue;
		}
		if (!dot) {
			dot = document.createElement("span");
			dot.className = "new";
			block.querySelector(".title").after(dot);
		}
		if (!note) {
			note = document.createElement("span");
			note.className = "news";
			block.querySelector(".meta").before(note);
		}
		dot.title = news;
		dot.setAttribute("aria-label", news);
		note.textContent = news;
		note.title = news;
	}
	drawn = undefined;
}

window.addEventListener("message", (e) => {
	if (e.data.type === "focusSearch") {
		query.focus();
		query.select();
		return;
	}
	if (e.data.type === "focusList") return focusList(true);
	if (e.data.type === "marks") return showMarks(e.data.marks);
	if (e.data.type === "answered") return void sendAnswered(e.data.send);
	if (e.data.type === "opening") {
		opening = e.data.number;
		return showOpening();
	}
	if (e.data.type !== "render") return;
	// The side bar's list and the overlay's share one search: the box shows
	// what's searched, unless it has the cursor
	if (typeof e.data.query === "string" && document.activeElement !== query && query.value.trim() !== e.data.query) {
		query.value = e.data.query;
		clear.hidden = !query.value;
		save();
	}
	// The same list again draws nothing, so pictures don't flicker
	if (e.data.html !== drawn) {
		list.innerHTML = drawn = e.data.html;
		if (dragged) labelDropRows();
	}
	showMessage(e.data.message, e.data.actions);
	holdSends();
	select(selected, false, "keep");
	selectOpened();
	if (startOnFirst && document.activeElement === list) focusFirst();
	showOpening();
});

// The line above the list, and its buttons, such as Sign in and Retry
function showMessage(text, actions = []) {
	message.textContent = text || "";
	if (actions.length) {
		const row = document.createElement("div");
		row.className = "message-actions";
		for (const { action, label, primary } of actions) {
			const button = document.createElement("button");
			button.dataset.message = action;
			button.textContent = label;
			if (primary) button.className = "primary";
			row.append(button);
		}
		message.append(row);
	}
	message.hidden = !text;
}

// A button of the line above the list, such as Sign in or Create pull
// request, is off from its click until the extension has done what it asks
message.addEventListener("click", (e) => {
	const button = e.target.closest("button[data-message]");
	if (!button || button.disabled) return;
	const what = button.dataset.message;
	guardedSend({ type: what }, () => holdButton([...message.querySelectorAll("button[data-message]")].find((b) => b.dataset.message === what)));
});

// The block being opened in its worktree, which takes seconds before the
// window reloads: a spinner and what's happening in place of its details
let opening;
function showOpening() {
	for (const block of list.querySelectorAll(".pr")) block.classList.toggle("opening", numberOf(block) === opening);
}

// The overlay starts with the list taking the keys and its first pull
// request selected, or the first one drawn when the list hasn't come yet
let startOnFirst = overlay;
function focusFirst() {
	list.focus();
	const first = blocks().find((block) => block.dataset.number);
	if (!first) return;
	startOnFirst = false;
	select(numberOf(first), true);
}

// A page drawn again keeps what was typed, and the extension searches it
// again
if (overlay) focusFirst();
if (state.query) {
	query.value = state.query;
	searchChanged();
}
select(selected);
