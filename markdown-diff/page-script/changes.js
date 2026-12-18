// The changes stepped through and the scroll bar's thumb: part of the page's script (see page.js), run in the page in
// order after the parts before it
module.exports = String.raw`// A list item whose own text, its nested lists aside, is all added or all
// removed has its number or bullet marked as well
for (const li of document.querySelectorAll("li")) {
	const own = li.cloneNode(true);
	own.querySelectorAll("ul, ol").forEach((el) => el.remove());
	const text = (els) => els.map((el) => el.textContent).join("").replace(/\s/g, "");
	const all = text([own]);
	if (!all) continue;
	if (text([...own.querySelectorAll("ins")]) === all) li.classList.add("item-added");
	else if (text([...own.querySelectorAll("del")]) === all) li.classList.add("item-removed");
}
// The changed rows the scroll bar marks, in order: each a run of rows next to
// each other that aren't the same in both files. current is the change last
// stepped to.
const changes = [];
for (const el of document.querySelectorAll("#inline .part")) {
	const row = Number(el.dataset.row);
	if (el.classList.contains("same")) continue;
	const last = changes[changes.length - 1];
	if (last && last[last.length - 1] === row - 1) last.push(row);
	else changes.push([row]);
}
let current = 0;
const shown = () => document.getElementById(document.body.classList.contains("inline") ? "inline" : "sides");
const cellsOf = (rows) => rows.flatMap((row) => [...shown().querySelectorAll('[data-row="' + row + '"]')]);
// What a block highlights, each stepped to on its own: a changed list's items
// with marked words of their own, a changed table's marked rows and a changed
// code block's runs of marked lines. Any other block that isn't the same in
// both files is one.
function marked(part) {
	if (!part.classList.contains("changed")) return [[part]];
	const ownMarks = (li) => [...li.querySelectorAll("ins, del")].some((m) => m.closest("li") === li);
	const items = [...part.querySelectorAll("li")].filter(ownMarks).map((li) => [li]);
	const rows = [...part.querySelectorAll("tr.added, tr.removed, tr.row-changed")].map((tr) => [tr]);
	const runs = [];
	for (const pre of part.querySelectorAll(".diff-code")) {
		let run = null;
		for (const line of pre.querySelectorAll(".dl")) {
			if (!line.matches(".added, .removed, .changed")) run = null;
			else if (run) run.push(line);
			else runs.push((run = [line]));
		}
	}
	const all = [...items, ...rows, ...runs];
	return all.length ? all : [[part]];
}
// The changes stepped through, top to bottom: each thing highlighted, with
// the two sides' copies of one, side by side, as one
function stops() {
	const found = [];
	for (const part of shown().querySelectorAll(".part:not(.same, .empty)"))
		for (const els of marked(part)) {
			const boxes = els.map((el) => el.getBoundingClientRect());
			found.push({ el: els[0], top: Math.min(...boxes.map((b) => b.top)), bottom: Math.max(...boxes.map((b) => b.bottom)) });
		}
	found.sort((a, b) => a.top - b.top);
	const joined = [];
	for (const stop of found) {
		const last = joined[joined.length - 1];
		if (last && stop.top < last.bottom - 1 && stop.bottom > last.top + 1) last.bottom = Math.max(last.bottom, stop.bottom);
		else joined.push({ ...stop });
	}
	return joined;
}
// How many changes there are, and once stepped to, which one is shown, for
// the status bar; a file on its own has none
const tellChange = (stepped, total) => {
	vscode.setState({ ...vscode.getState(), step: { drawn: DRAWN, current, stepped } });
	vscode.postMessage({ type: "change", current: stepped ? current + 1 : null, total: document.body.classList.contains("single") ? 0 : total });
};
// The change stepped to before the same html loaded again
const keptStep = keptAt.step && keptAt.step.drawn === DRAWN && keptAt.step.stepped ? keptAt.step : undefined;
if (keptStep) current = keptStep.current;
tellChange(!!keptStep, stops().length);
function go(i) {
	const list = stops();
	if (!list.length) return;
	current = (i + list.length) % list.length;
	tellChange(true, list.length);
	list[current].el.scrollIntoView({ block: "center", behavior: "instant" });
}

// The scroll bar: a mark per changed block, placed as far down as it is,
// and the thumb for the part on screen
const ruler = document.getElementById("ruler");
const thumb = document.createElement("div");
thumb.id = "thumb";
function drawThumb() {
	const height = document.documentElement.scrollHeight;
	thumb.style.top = (scrollY / height) * 100 + "%";
	thumb.style.height = (innerHeight / height) * 100 + "%";
}
`;
