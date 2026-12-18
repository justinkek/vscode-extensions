// The Actions page's script: rows open and close by click or Enter, and
// buttons and links go to the extension. Cmd+F's find box is
// shared/find-box.js, run after it
const vscode = acquireVsCodeApi();
const page = document.getElementById("page");
// A log group by its step and its place among that step's groups, so a group
// opened stays open when another step's log is drawn above it
function groupKey(details) {
	const step = details.closest("li.step");
	const row = step && step.querySelector("[data-toggle]");
	const own = step ? [...step.querySelectorAll("details.log-group")].indexOf(details) : -1;
	return `${row ? row.dataset.toggle : ""}#${own}`;
}

// The step a log is of
const stepOf = (log) => {
	const row = log.closest("li.step").querySelector("[data-toggle]");
	return row && row.dataset.toggle;
};
// What the keyboard can be on, known again once the page is drawn again
const CONTROLS = "[data-toggle], button[data-act], a[href], details.log-group > summary";
function controlOf(el) {
	if (!el || !page.contains(el) || !el.matches(CONTROLS)) return undefined;
	if (el.matches("summary")) return "group " + groupKey(el.parentElement);
	return el.dataset.toggle || (el.dataset.act ? `${el.dataset.act} ${el.dataset.run}` : "link " + el.href);
}

// A run's Re-run or Cancel sent through guardedSend (shared/send-guard.js):
// its buttons stay off, through the page being drawn again, until the
// extension answers that send
const holdRun = (run) => () => {
	for (const b of page.querySelectorAll("button[data-act][data-run]")) if (b.dataset.run === run) holdButton(b);
};

window.addEventListener("message", (e) => {
	const msg = e.data;
	if (msg.type === "acted") return void sendAnswered(msg.send);
	if (msg.type !== "render") return;
	const opened = new Set([...page.querySelectorAll("details.log-group")].filter((d) => d.open).map(groupKey));
	const y = window.scrollY;
	const focused = controlOf(document.activeElement);
	const scrolled = new Map([...page.querySelectorAll(".log")].filter((l) => l.scrollTop).map((l) => [stepOf(l), l.scrollTop]));
	page.innerHTML = msg.html;
	page.querySelectorAll("details.log-group").forEach((d) => opened.has(groupKey(d)) && (d.open = true));
	holdSends();
	for (const l of page.querySelectorAll(".log")) l.scrollTop = scrolled.get(stepOf(l)) || 0;
	const again = focused && [...page.querySelectorAll(CONTROLS)].find((el) => controlOf(el) === focused);
	if (again) again.focus({ preventScroll: true });
	window.scrollTo(0, y);
	findRedraw();
});

// A running run's time, and the total's, counts up each second between the
// extension's redraws; duration() is actions.js's own, given to the page
const tick = () => {
	for (const el of page.querySelectorAll(".took[data-since]")) el.textContent = duration(el.dataset.since);
};
setInterval(tick, 1000);

page.addEventListener("click", (e) => {
	const a = e.target.closest("a[href]");
	if (a) {
		e.preventDefault();
		return vscode.postMessage({ type: "link", href: a.href });
	}
	const button = e.target.closest("button[data-act]");
	if (button) {
		if (button.disabled) return;
		return guardedSend({ type: button.dataset.act, run: button.dataset.run }, holdRun(button.dataset.run));
	}
	// Anywhere on a row but its buttons opens or closes it
	const row = e.target.closest(".row");
	const toggle = row && row.querySelector(":scope > [data-toggle]");
	if (toggle && !e.target.closest(".buttons")) return vscode.postMessage({ type: "toggle", key: toggle.dataset.toggle });
});

page.addEventListener("keydown", (e) => {
	const row = e.target.closest && e.target.closest("[data-toggle]");
	// A button or link in the row is pressed, not the row
	if (row && !e.target.closest(".buttons") && (e.key === "Enter" || e.key === " ")) {
		e.preventDefault();
		return vscode.postMessage({ type: "toggle", key: row.dataset.toggle });
	}
});
