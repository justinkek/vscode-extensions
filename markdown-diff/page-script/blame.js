// Annotate: each line's commit beside its number, and its hover: part of the page's script (see page.js), run in the page in
// order after the parts before it
module.exports = String.raw`// Annotate: the date and author of each line's commit, beside its number,
// with the commit in its hover; blame null says the file has none
let blameShown;
// Where the page opens, which the blame coming after moves
const openedAt = { line: revealing, scrollY: (vscode.getState() || {}).scrollY };
addEventListener("message", ({ data }) => {
	if (data.type !== "blame") return;
	document.querySelectorAll(".part > .blame").forEach((el) => el.remove());
	document.querySelectorAll(".part.blamed").forEach((el) => el.classList.remove("blamed"));
	blameHover.hidden = true;
	blameShown = data.blame;
	if (data.blame === undefined) return;
	for (const part of document.querySelectorAll('.part[data-comment-side="right"]')) {
		const column = document.createElement("div");
		column.className = "blame";
		part.classList.add("blamed");
		part.prepend(column);
	}
	drawRuler();
	if (!data.again) return;
	if (revealing || openedAt.line) reveal(revealing || openedAt.line);
	else if (openedAt.scrollY) scrollTo(0, openedAt.scrollY);
});
// The newest commit among lines start to end, from 1
function newestBlame(start, end) {
	let newest;
	for (let n = start; blameShown && n <= end; n++) {
		const c = blameShown.commits[blameShown.lines[n - 1]];
		if (c && (!newest || c.time > newest.time)) newest = c;
	}
	return newest;
}
// Each block's blame: one entry per numbered line, on that line's row, in its
// commit's shade from just above its row down to the next line's, so the
// shade and the line beside the content run unbroken. A line with no number
// of its own, such as a blank one or a table's |---|, takes the commit of
// the numbered line above it
const BLAME_ABOVE = 12;
function blameRows(part) {
	const labels = [...part.querySelectorAll(":scope > .ln")];
	const range = part.querySelector(":scope > .lines");
	const [start, end = start] = (range?.textContent || "").split("-").map(Number);
	const rows = labels.length
		? labels.map((el) => ({ line: Number(el.textContent), top: parseFloat(el.style.top || 0) }))
		: [{ line: start, top: parseFloat(range?.style.top || 0) }];
	return rows.map((row, i) => ({ ...row, last: i + 1 < rows.length ? rows[i + 1].line - 1 : end || row.line }));
}
function joinBlame() {
	let above;
	for (const part of document.querySelectorAll(".part.blamed")) {
		const column = part.querySelector(":scope > .blame");
		column.style.top = "0";
		const top = part.getBoundingClientRect().top;
		if (above && above.parentElement === part.parentElement) {
			const bottom = above.getBoundingClientRect().bottom;
			if (top >= bottom) column.style.top = bottom - top + "px";
		}
		above = part;
		const offset = parseFloat(column.style.top);
		const height = column.getBoundingClientRect().height;
		const rows = blameRows(part);
		column.replaceChildren(
			...rows.map((row, i) => {
				const commit = newestBlame(row.line, row.last);
				const entry = document.createElement("div");
				entry.className = "entry";
				entry.dataset.hover = commit ? commit.hover : "No blame for this file";
				const from = i === 0 ? 0 : row.top - offset - BLAME_ABOVE;
				const to = i + 1 < rows.length ? rows[i + 1].top - offset - BLAME_ABOVE : height;
				entry.style.top = from + "px";
				entry.style.height = Math.max(0, to - from) + "px";
				if (commit) {
					entry.style.background = commit.background;
					entry.style.borderRightColor = commit.line;
				}
				const who = document.createElement("div");
				who.className = "who";
				who.style.top = row.top - offset - from + "px";
				if (commit && commit.avatar) {
					const img = document.createElement("img");
					img.src = commit.avatar;
					who.append(img);
				}
				who.append(commit ? commit.text : "");
				entry.append(who);
				return entry;
			}),
		);
	}
}
// The blame's hover, in VS Code's hover box: the author and date, the full
// message and the short sha, as text files show them. It opens on the
// column and stays while the mouse is on the column or the box
const blameHover = document.createElement("div");
blameHover.id = "blame-hover";
blameHover.hidden = true;
document.body.append(blameHover);
let blameHoverTimer;
function showBlameHover(column, y) {
	clearTimeout(blameHoverTimer);
	const parts = column.dataset.hover.split("\n\n");
	blameHover.replaceChildren();
	parts.forEach((text, i) => {
		const el = document.createElement("div");
		el.textContent = text;
		el.className = i === 0 ? "who" : i === parts.length - 1 && parts.length > 2 ? "sha" : "message";
		blameHover.append(el);
	});
	blameHover.hidden = false;
	const rect = column.getBoundingClientRect();
	blameHover.style.left = rect.right + 4 + "px";
	blameHover.style.top = Math.max(4, Math.min(y, innerHeight - blameHover.offsetHeight - 4)) + "px";
}
function hideBlameHoverSoon() {
	clearTimeout(blameHoverTimer);
	blameHoverTimer = setTimeout(() => (blameHover.hidden = true), 300);
}
addEventListener("mouseover", (e) => {
	const column = e.target.closest && e.target.closest(".part > .blame > .entry");
	if (column) {
		if (blameHover.hidden || blameHover.dataset.for !== column.dataset.hover) showBlameHover(column, e.clientY);
		blameHover.dataset.for = column.dataset.hover;
		clearTimeout(blameHoverTimer);
	} else if (e.target.closest && e.target.closest("#blame-hover")) clearTimeout(blameHoverTimer);
	else if (!blameHover.hidden) hideBlameHoverSoon();
});
`;
