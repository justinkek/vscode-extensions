// An HTML file drawn whole in a frame: each thread at the height of the element it's on, the element outlined and numbered, a line from the number to its thread, both lit while either is hovered, and a + on the element under the pointer: part of the page's script (see page.js), run in the page in order after the parts before it
module.exports = String.raw`const frame = document.getElementById("frame");
// Where each line's first drawn element is in the frame, as its script last
// said: { line: [left, top, width, height] }, and the line under the pointer
let frameLines = {};
let frameHovered = 0;
let frameHideTimer = 0;
const frameOrigin = frame ? new URL(frame.src).origin : "";
const framePath = frame ? new URL(frame.src).pathname : "";
const postFrame = (message) => frame && frame.contentWindow && frame.contentWindow.postMessage({ reviewPage: true, ...message }, frameOrigin);
// The element a row's thread is drawn beside: the row's own line's, else the
// nearest line above it with one drawn
function frameRect(line) {
	if (frameLines[line]) return frameLines[line];
	let best;
	for (const key of Object.keys(frameLines)) if (Number(key) <= line && (!best || Number(key) > best)) best = Number(key);
	return best ? frameLines[best] : undefined;
}
// The row a line falls in
function framePart(line) {
	let part;
	for (const p of document.querySelectorAll("#column .part")) if (Number(p.dataset.line) <= line) part = p;
	return part;
}
// A row holding something drawn: a thread Filter Comments hides doesn't count,
// so its row takes no number, outline or line
const shownIn = (part) => [...part.querySelectorAll(".thread, .new-comment, .skeleton")].some((el) => getComputedStyle(el).display !== "none");
function openParts() {
	const parts = [...document.querySelectorAll("#column .part")];
	for (const part of parts) part.classList.toggle("filtered-out", !shownIn(part));
	return parts.filter((part) => !part.classList.contains("filtered-out"));
}
const watchedParts = new WeakSet();
// How far the page in the frame can still scroll down, as its script last
// said, and how far the threads are moved up past it, so the wheel over the
// column reaches threads stacked below the page's end
let frameRoom = 0;
// How far down the page in the frame was, for the same html loaded again
let frameBack = returned ? Number(keptAt.frameY) || 0 : 0;
let columnShift = 0;
let columnOverflow = 0;
// How far the threads pushed down by those above them reach past the column's
// foot: no scroll of the page brings them up, so the wheel moves them first
let columnStuck = 0;
let frameLastY = null;
// Where each open row sits in the column before the threads are moved up
const columnTops = new Map();
const partSizes = typeof ResizeObserver === "function" ? new ResizeObserver(() => placeColumn()) : null;
// Each open row at its element's height, pushed down below the one before
// when they'd overlap, with its element's outline and number and the line
// between the two
function placeColumn() {
	if (!frame) return;
	const marks = document.getElementById("marks");
	const links = document.getElementById("links");
	const box = document.getElementById("frame-box").getBoundingClientRect();
	const column = document.getElementById("column").getBoundingClientRect();
	marks.textContent = "";
	links.textContent = "";
	// The comments on the whole file sit at the top of the column, so the
	// threads start under them
	const files = document.getElementById("file-comments");
	if (partSizes && files && !watchedParts.has(files)) watchedParts.add(files), partSizes.observe(files);
	// The column's heading says what it holds: the number of comments shown,
	// or how to start one when none is
	const head = document.getElementById("column-head");
	const shown = [...document.querySelectorAll("#column .part .thread, #file-comments .thread")].filter((t) => t.getClientRects().length).length;
	head.querySelector(".count").textContent = shown ? String(shown) : "";
	head.querySelector(".hint").hidden = shown > 0;
	const headBottom = head.getClientRects().length ? head.getBoundingClientRect().bottom - column.top : 0;
	if (files) files.style.top = Math.max(0, headBottom) + "px";
	let bottom = files && getComputedStyle(files).display !== "none" ? files.getBoundingClientRect().bottom - column.top + 8 : headBottom > 0 ? headBottom + 8 : -Infinity;
	let n = 0;
	const placed = [];
	let pushedBottom = -Infinity;
	for (const part of openParts()) {
		if (partSizes && !watchedParts.has(part)) watchedParts.add(part), partSizes.observe(part);
		const rect = frameRect(Number(part.dataset.line));
		const top = Math.max(rect ? rect[1] : bottom === -Infinity ? 0 : bottom, bottom);
		placed.push({ part, rect, top });
		bottom = top + part.offsetHeight + 8;
		if (!rect || top > rect[1] + 1) pushedBottom = bottom;
	}
	// Threads stacked past the column's foot can be brought up by the wheel
	// and by the column's scrollbar
	columnOverflow = Math.max(0, Math.round(bottom - column.height));
	columnStuck = Math.min(columnOverflow, Math.max(0, Math.round(pushedBottom - column.height)));
	columnShift = Math.min(columnShift, columnOverflow);
	const bar = document.getElementById("column-scroll");
	if (bar) {
		bar.style.top = Math.max(0, headBottom) + "px";
		bar.firstElementChild.style.height = Math.round(bar.clientHeight + columnOverflow) + "px";
		if (Math.abs(bar.scrollTop - columnShift) >= 1) bar.scrollTop = columnShift;
	}
	const outlines = new Map();
	const onPage = [];
	for (const { part, rect, top: placedTop } of placed) {
		n++;
		columnTops.set(part, placedTop);
		const top = placedTop - columnShift;
		part.style.top = top + "px";
		let number = part.querySelector(":scope > .number");
		if (!number) part.insertAdjacentHTML("afterbegin", '<span class="number"></span>'), (number = part.firstElementChild);
		number.classList.remove("above", "below");
		number.removeAttribute("role");
		number.removeAttribute("tabindex");
		number.removeAttribute("title");
		number.textContent = n;
		if (!rect) continue;
		// A click on a thread's number lines it up with its element
		number.setAttribute("role", "button");
		number.setAttribute("tabindex", "0");
		number.title = "Line up the page and this thread";
		const [left, y, width, height] = rect;
		// An element scrolled off the page takes no outline, number or line: its
		// thread's number points up or down to it
		const off = y + height <= 0 ? "above" : y >= box.height ? "below" : "";
		if (off) {
			number.classList.add(off);
			number.textContent = (off === "above" ? "↑ " : "↓ ") + n;
			number.title = "Scroll the page to its element";
			continue;
		}
		const line = part.dataset.line;
		// Each element on the page takes one outline, whatever number of
		// threads it holds
		const key = rect.join(",");
		let outline = outlines.get(key);
		if (!outline) {
			outline = document.createElement("div");
			outline.className = "outline";
			outline.dataset.line = line;
			outline.style.cssText = "left:" + left + "px;top:" + y + "px;width:" + width + "px;height:" + height + "px";
			marks.append(outline);
			outlines.set(key, outline);
		}
		outline.dataset.lines = (outline.dataset.lines ? outline.dataset.lines + " " : "") + line;
		onPage.push({ n, line, top, rect });
	}
	// The number sits outside the element, never on its text: to its right
	// where there's room, else above its top right corner, and only inside its
	// corner when it fills the page
	const spot = ([left, y, width], wide) => {
		const right = Math.round(left + width);
		const room = right + wide + 6 <= box.width;
		return { x: room ? right + 4 : Math.max(0, Math.min(right, box.width - 4) - wide - 4), y: room ? Math.max(0, y) + 2 : y >= 22 ? y - 20 : Math.max(0, y) + 2, w: wide };
	};
	const MARK = 18;
	const overlap = (a, b, gap) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + MARK + gap && b.y < a.y + MARK + gap;
	// Numbers that would be drawn over each other become one number holding
	// each of them in order, with a line from it to each thread
	const groups = [];
	for (const thread of onPage) {
		const own = spot(thread.rect, MARK);
		let group = groups.find((g) => overlap(g, own, 0));
		if (!group) {
			const marker = document.createElement("div");
			marker.className = "marker";
			marker.dataset.line = thread.line;
			marks.append(marker);
			group = { marker, threads: [], ...own };
			groups.push(group);
		}
		group.threads.push(thread);
		group.marker.dataset.lines = group.threads.map((t) => t.line).join(" ");
		group.marker.textContent = group.threads.map((t) => t.n).join(", ");
		Object.assign(group, spot(group.threads[0].rect, Math.max(MARK, group.marker.offsetWidth)));
	}
	// A number that would still touch one drawn before it moves down below it
	const drawn = [];
	for (const group of [...groups].sort((a, b) => a.y - b.y || a.x - b.x)) {
		for (let hit = drawn.find((d) => overlap(d, group, 2)); hit; hit = drawn.find((d) => overlap(d, group, 2))) group.y = hit.y + MARK + 2;
		drawn.push(group);
		group.marker.style.cssText = "left:" + group.x + "px;top:" + group.y + "px";
		for (const thread of group.threads) {
			// From the number on the element straight across to the page's right
			// edge, down that edge and into the number on its thread, so the line
			// doesn't cut across the page's own drawings
			const fromX = group.x + group.w;
			const fromY = group.y + 9;
			const edgeX = Math.max(fromX, box.width - 6);
			const toX = column.left - box.left + 8;
			const toY = thread.top + 17;
			const bend = Math.min(12, Math.abs(toY - fromY) / 2);
			const down = toY >= fromY ? 1 : -1;
			const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
			path.setAttribute(
				"d",
				Math.abs(toY - fromY) < 2
					? "M" + fromX + " " + fromY + " L" + toX + " " + toY
					: "M" + fromX + " " + fromY + " L" + (edgeX - bend) + " " + fromY + " Q" + edgeX + " " + fromY + " " + edgeX + " " + (fromY + down * bend) + " L" + edgeX + " " + (toY - down * bend) + " Q" + edgeX + " " + toY + " " + (edgeX + bend) + " " + toY + " L" + toX + " " + toY,
			);
			path.dataset.line = thread.line;
			links.append(path);
		}
	}
	lightUp(hotLine);
	pickOut(pickedLine);
}
// The thread, outline, number and line of one row lit, or none
let hotLine = 0;
function lightUp(line) {
	hotLine = line;
	for (const el of document.querySelectorAll("#marks .hot, #links .hot, #column .part.hot")) el.classList.remove("hot");
	if (!line) return;
	for (const el of document.querySelectorAll('#marks [data-lines~="' + line + '"], #links [data-line="' + line + '"]')) el.classList.add("hot");
	const part = document.querySelector('#column .part[data-line="' + line + '"]');
	if (part) part.classList.add("hot");
}
// The row picked out by a click on its number: every other number, outline,
// line and thread dimmed until a click on empty space, Escape, or another number
let pickedLine = 0;
function pickOut(line) {
	pickedLine = Number(line) || 0;
	document.body.classList.toggle("picking", !!pickedLine);
	for (const el of document.querySelectorAll("#marks .picked, #links .picked, #column .part.picked")) el.classList.remove("picked");
	if (!pickedLine) return;
	for (const el of document.querySelectorAll('#marks [data-lines~="' + pickedLine + '"], #links [data-line="' + pickedLine + '"]')) el.classList.add("picked");
	const part = document.querySelector('#column .part[data-line="' + pickedLine + '"]');
	if (part) part.classList.add("picked");
	else pickOut(0);
}
// A thread lined up with its element: the page scrolled so the element sits
// in the middle of the frame, and the threads moved so this one's middle is
// at the element's middle, each as far as it can go. The page says where it
// is once it has scrolled, and the threads follow it until it gets there
let lineUpTo = null;
let lineUpFlash = 0;
function lineUp(line) {
	line = Number(line);
	const rect = frameRect(line);
	const part = document.querySelector('#column .part[data-line="' + line + '"]');
	if (!rect || !part) return reveal(line);
	pickedLine = line;
	// The row's threads open, a resolved one as its resolved line opens it, so
	// the threads are placed at their open height, and the first takes the
	// keyboard
	const threads = [...part.querySelectorAll(".thread")].filter((thread) => getComputedStyle(thread).display !== "none");
	for (const thread of threads) {
		thread.classList.remove("collapsed");
		collapsed.delete(thread.dataset.id);
		if (thread.classList.contains("resolved")) thread.classList.add("open");
	}
	placeColumn();
	if (threads[0]) {
		threads[0].setAttribute("tabindex", "-1");
		threads[0].focus({ preventScroll: true });
	}
	const box = document.getElementById("frame-box").getBoundingClientRect();
	const want = Math.round(rect[1] + rect[3] / 2 - box.height / 2);
	const by = Math.max(-(frameLastY || 0), Math.min(frameRoom, want));
	lineUpTo = { line, y: (frameLastY || 0) + by, until: Date.now() + 2000 };
	if (Math.abs(by) >= 1) postFrame({ type: "scrollBy", x: 0, y: by });
	else lineUpThread(true);
	lightUp(String(line));
	clearTimeout(lineUpFlash);
	lineUpFlash = setTimeout(() => {
		const hovered = document.querySelector("#column .part:hover");
		lightUp(hovered ? hovered.dataset.line : 0);
	}, 1500);
}
function lineUpThread(arrived) {
	if (!lineUpTo) return;
	const { line, until } = lineUpTo;
	if (arrived || Date.now() > until) lineUpTo = null;
	const rect = frameRect(line);
	const part = document.querySelector('#column .part[data-line="' + line + '"]');
	if (!rect || !part || !columnTops.has(part)) return;
	const shift = Math.max(0, Math.min(columnOverflow, Math.round(columnTops.get(part) + part.offsetHeight / 2 - (rect[1] + rect[3] / 2))));
	if (Math.abs(shift - columnShift) < 1) return;
	columnShift = shift;
	placeColumn();
}
// The + on the corner of the element under the pointer, for a comment on the
// line it starts on, with the element outlined as a Markdown page marks the
// block its + is on. Its middle sits on the element's top left corner, so the
// pointer reaches it without leaving the element. While the pointer is on it,
// it stays with its element; once the pointer leaves the frame it's kept a
// moment, so it can be reached
let frameAddHeld = false;
function hideFrameAdd() {
	document.getElementById("frame-add").hidden = true;
	document.getElementById("frame-target").hidden = true;
}
function showFrameAdd(line, rect) {
	const add = document.getElementById("frame-add");
	const target = document.getElementById("frame-target");
	if (frameAddHeld) return;
	clearTimeout(frameHideTimer);
	const body = document.body.classList;
	if (!line || !rect || !body.contains("can-add") || !body.contains("comments") || body.contains("comments-hidden")) {
		frameHideTimer = setTimeout(() => add.matches(":hover") || hideFrameAdd(), 400);
		return;
	}
	const box = document.getElementById("frame-box");
	const [left, top, width, height] = rect;
	add.dataset.line = line;
	add.style.left = Math.max(2, Math.min(left - 8, box.clientWidth - 19)) + "px";
	add.style.top = Math.max(2, Math.min(top - 8, box.clientHeight - 19)) + "px";
	target.style.cssText = "left:" + left + "px;top:" + top + "px;width:" + width + "px;height:" + height + "px";
	add.hidden = false;
	target.hidden = false;
}
let frameHoverRect = null;
let frameScrollY = null;
let frameAddPointer = null;
// What the frame's script says: where its elements are now, and which one
// is under the pointer
function frameMessage(data) {
	if (!data || !data.reviewFrame) return;
	if (data.type === "layout") {
		frameLines = data.path === framePath && data.lines ? data.lines : {};
		frameRoom = Number(data.room) || 0;
		// Once the page itself goes back up, from the frame or anywhere else,
		// the threads drop back to their elements
		const y = Number(data.y) || 0;
		if (columnShift && frameLastY !== null && y < frameLastY - 1) columnShift = 0;
		frameLastY = y;
		placeColumn();
		if (lineUpTo) lineUpThread(Math.abs(y - lineUpTo.y) <= 1);
		if (frameBack && !openedAt.line) {
			if (Math.abs(data.y - frameBack) > 1) postFrame({ type: "scrollBy", x: 0, y: frameBack - data.y });
			if (document.readyState === "complete") frameBack = 0;
		} else vscode.setState({ ...vscode.getState(), frameY: Number(data.y) || 0 });
		// A scroll under a still pointer: the + it's on no longer sits on the
		// element now under it, so it goes, and the frame says what's there
		const scrolled = frameScrollY !== null && Math.abs((Number(data.y) || 0) - frameScrollY) > 1;
		frameScrollY = Number(data.y) || 0;
		if (scrolled && frameAddHeld && frameAddPointer) {
			frameAddHeld = false;
			hideFrameAdd();
			const at = frame.getBoundingClientRect();
			postFrame({ type: "pick", x: frameAddPointer[0] - at.left, y: frameAddPointer[1] - at.top });
		} else if (frameHovered && data.hover) showFrameAdd(frameHovered, (frameHoverRect = data.hover));
		if (revealing) postFrame({ type: "reveal", line: revealing }), document.readyState === "complete" && (revealing = 0);
	} else if (data.type === "hover") {
		frameHovered = Number(data.line) || 0;
		frameHoverRect = data.rect || null;
		const part = frameHovered && framePart(frameHovered);
		lightUp(part && !part.classList.contains("filtered-out") && part.querySelector(".thread, .new-comment") ? part.dataset.line : 0);
		showFrameAdd(frameHovered, frameHoverRect);
	} else if (data.type === "press") pickOut(0);
	else if (data.type === "contextmenu") {
		const at = frame.getBoundingClientRect();
		const line = Number(data.line) || 0;
		frame.dataset.vscodeContext = JSON.stringify(line > 0 ? { markdownDiffSource: true, markdownDiffSourceLine: line } : {});
		frame.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: at.left + (Number(data.x) || 0), clientY: at.top + (Number(data.y) || 0) }));
	}
	else if (data.type === "key") {
		const { key, code, shiftKey, altKey, ctrlKey, metaKey, repeat } = data;
		window.dispatchEvent(new KeyboardEvent("keydown", { key: String(key), code: String(code), shiftKey: !!shiftKey, altKey: !!altKey, ctrlKey: !!ctrlKey, metaKey: !!metaKey, repeat: !!repeat }));
	}
}
if (frame) {
	// The column is placed again whenever threads are drawn
	const drawRulerFirst = drawRuler;
	drawRuler = function () {
		drawRulerFirst();
		placeColumn();
	};
	// A line is shown by scrolling the frame to its element
	reveal = (line) => postFrame({ type: "reveal", line });
	const add = document.getElementById("frame-add");
	add.addEventListener("mouseenter", (e) => {
		frameAddHeld = true;
		frameAddPointer = [e.clientX, e.clientY];
		clearTimeout(frameHideTimer);
	});
	add.addEventListener("mouseleave", () => {
		frameAddHeld = false;
		frameAddPointer = null;
		showFrameAdd(frameHovered, frameHoverRect);
	});
	add.addEventListener("mousemove", (e) => (frameAddPointer = [e.clientX, e.clientY]));
	// The wheel over the + scrolls the page under it, as it would anywhere
	// else on the page
	add.addEventListener(
		"wheel",
		(e) => {
			e.preventDefault();
			frameAddPointer = [e.clientX, e.clientY];
			postFrame({ type: "scrollBy", x: e.deltaX, y: e.deltaY });
		},
		{ passive: false },
	);
	add.addEventListener("click", () => {
		const line = Number(add.dataset.line);
		const part = framePart(line);
		if (!part) return;
		const open = part.querySelector(".new-comment");
		if (open) return open.querySelector("textarea").focus();
		const box = newCommentBox(line, true);
		threadsFor(part, line).append(box);
		frameAddHeld = false;
		hideFrameAdd();
		placeColumn();
		box.querySelector("textarea").focus();
	});
	// Hovering a thread lights up its element
	const column = document.getElementById("column");
	column.addEventListener("mouseover", (e) => {
		const part = e.target.closest(".part");
		lightUp(part ? part.dataset.line : 0);
	});
	column.addEventListener("mouseleave", () => lightUp(0));
	// A thread's number, on the page or pointing up or down to its element
	// off the page, lines the thread up with its element, and lights both a
	// moment
	const threadNumber = (target) => target.closest && target.closest('#column .part > .number[role="button"]');
	column.addEventListener("click", (e) => {
		const number = threadNumber(e.target);
		if (number) lineUp(number.parentElement.dataset.line);
		else if (!(e.target.closest && e.target.closest(".part, #file-comments, #column-scroll"))) pickOut(0);
	});
	// Escape stops picking out a thread
	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape" && pickedLine) pickOut(0);
	});
	column.addEventListener("keydown", (e) => {
		const number = threadNumber(e.target);
		if (!number || (e.key !== "Enter" && e.key !== " ")) return;
		e.preventDefault();
		lineUp(number.parentElement.dataset.line);
	});
	// A number on the page does the same for its first thread, and the wheel
	// over it scrolls the page under it
	const marks = document.getElementById("marks");
	const pageNumber = (target) => target.closest && target.closest("#marks .marker");
	const firstLine = (marker) => (marker.dataset.lines || marker.dataset.line).split(" ")[0];
	marks.addEventListener("click", (e) => {
		const marker = pageNumber(e.target);
		if (marker) lineUp(firstLine(marker));
	});
	marks.addEventListener("mouseover", (e) => {
		const marker = pageNumber(e.target);
		if (marker) lightUp(firstLine(marker));
	});
	marks.addEventListener(
		"wheel",
		(e) => {
			if (!pageNumber(e.target)) return;
			e.preventDefault();
			postFrame({ type: "scrollBy", x: e.deltaX, y: e.deltaY });
		},
		{ passive: false },
	);
	// The wheel over the threads first moves up the threads pushed below the
	// column's foot by those above them, then scrolls the page in the frame,
	// which they follow; past the page's end it moves the threads up, so the
	// last one can be reached, and back down before the page scrolls up
	// again. A box
	// being typed in keeps the wheel only while its own text can still
	// scroll that way, and the comments on the whole file, the heading and
	// the resize edge over the column take the wheel as the threads do
	const textScrolls = (box, dy) => box && (dy < 0 ? box.scrollTop > 0 : box.scrollTop + box.clientHeight < box.scrollHeight - 1);
	const columnWheel = (e) => {
			if (textScrolls(e.target.closest && e.target.closest("textarea"), e.deltaY)) return;
			e.preventDefault();
			lineUpTo = null;
			let dy = e.deltaY;
			if (dy > 0) {
				const first = Math.min(dy, Math.max(0, columnStuck - columnShift));
				if (first) (columnShift += first), placeColumn();
				dy -= first;
				const page = Math.min(dy, frameRoom);
				if (page) postFrame({ type: "scrollBy", x: 0, y: page }), (frameRoom -= page);
				dy -= page;
				if (dy && columnShift < columnOverflow) (columnShift = Math.min(columnOverflow, columnShift + dy)), placeColumn();
			} else if (dy < 0) {
				const back = Math.min(-dy, columnShift);
				if (back) (columnShift -= back), placeColumn();
				dy += back;
				if (dy) postFrame({ type: "scrollBy", x: 0, y: dy });
			}
	};
	for (const el of [column, document.getElementById("file-comments"), document.getElementById("column-resize")])
		if (el) el.addEventListener("wheel", columnWheel, { passive: false });
	// The column's scrollbar moves the threads through the whole stack,
	// whatever the page and the wheel did
	const bar = document.getElementById("column-scroll");
	if (bar)
		bar.addEventListener("scroll", () => {
			if (Math.abs(bar.scrollTop - columnShift) < 1) return;
			columnShift = Math.round(bar.scrollTop);
			placeColumn();
		});
	// The comment column's left edge dragged to make it wider or narrower,
	// between 220 pixels and 60% of the window; a double-click puts it back to
	// its default, and the width is kept for the next page opened
	const resizer = document.getElementById("column-resize");
	if (resizer) {
		const columnMinimum = 220;
		const clampColumn = (width) => Math.round(Math.max(columnMinimum, Math.min(width, innerWidth * 0.6)));
		const setColumn = (width) => {
			if (width === null) document.body.style.removeProperty("--column-width");
			else document.body.style.setProperty("--column-width", clampColumn(width) + "px");
			placeColumn();
		};
		const keepColumn = (width) => {
			vscode.setState({ ...vscode.getState(), columnWidth: width });
			vscode.postMessage({ type: "columnWidth", width });
		};
		const columnNow = () => Math.round(document.getElementById("column").getBoundingClientRect().width);
		if (returned && keptAt.columnWidth) setColumn(keptAt.columnWidth);
		resizer.addEventListener("pointerdown", (e) => {
			if (e.button !== 0) return;
			e.preventDefault();
			resizer.setPointerCapture(e.pointerId);
			resizer.classList.add("dragging");
			document.body.classList.add("resizing-column");
		});
		resizer.addEventListener("pointermove", (e) => {
			if (!resizer.hasPointerCapture(e.pointerId)) return;
			setColumn(innerWidth - e.clientX);
		});
		const endDrag = (e) => {
			if (!resizer.hasPointerCapture(e.pointerId)) return;
			resizer.releasePointerCapture(e.pointerId);
			resizer.classList.remove("dragging");
			document.body.classList.remove("resizing-column");
			keepColumn(columnNow());
		};
		resizer.addEventListener("pointerup", endDrag);
		resizer.addEventListener("pointercancel", endDrag);
		resizer.addEventListener("dblclick", () => {
			setColumn(null);
			keepColumn(null);
		});
		resizer.addEventListener("keydown", (e) => {
			const step = e.key === "ArrowLeft" ? 20 : e.key === "ArrowRight" ? -20 : 0;
			if (!step) return;
			e.preventDefault();
			setColumn(columnNow() + step);
			keepColumn(columnNow());
		});
	}
	addEventListener("resize", () => placeColumn());
	frame.addEventListener("load", () => {
		frameLines = {};
		frameScrollY = null;
		placeColumn();
	});
}
`;
