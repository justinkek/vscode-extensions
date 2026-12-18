// A control's title drawn by the page itself a moment after the pointer rests
// on it, since VS Code's page frame draws none. The title moves to data-tip so
// a tooltip of the system's own never shows beside it. Every page the
// extensions draw in a tab or view loads it. An element with
// data-tip-at="pointer", such as a graph's line, shows it beside the pointer,
// and it stays as the pointer moves on to another with the same text.

const TIP_CSS = `#tip { position: fixed; z-index: 50; max-width: 320px; padding: 3px 8px; border: 1px solid var(--vscode-editorHoverWidget-border, var(--vscode-widget-border, rgba(128, 128, 128, 0.4))); border-radius: 4px; background: var(--vscode-editorHoverWidget-background, var(--vscode-editorWidget-background)); color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground)); box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.3)); font-family: var(--vscode-font-family); font-size: 12px; line-height: 1.4; white-space: pre-line; pointer-events: none; }
#tip[hidden] { display: none; }`;

const TIP_SCRIPT = String.raw`(() => {
	const tip = document.createElement("div");
	tip.id = "tip";
	tip.setAttribute("role", "tooltip");
	tip.hidden = true;
	document.body.append(tip);
	let tipTimer;
	let tipFor;
	let pointer = { x: 0, y: 0 };
	function hideTip() {
		clearTimeout(tipTimer);
		tipFor = undefined;
		tip.hidden = true;
	}
	// A card of the page's own showing, such as a commit's, keeps it hidden
	const cardShown = () => [...document.querySelectorAll('[role="tooltip"]')].some((card) => card !== tip && !card.hidden);
	function showTip(el) {
		if (!el.isConnected || cardShown()) return;
		tip.textContent = el.dataset.tip;
		tip.hidden = false;
		const box =
			el.dataset.tipAt === "pointer" ? { left: pointer.x, width: 0, top: pointer.y - 4, bottom: pointer.y + 12 } : el.getBoundingClientRect();
		const left = Math.max(4, Math.min(box.left + box.width / 2 - tip.offsetWidth / 2, window.innerWidth - tip.offsetWidth - 4));
		const below = box.bottom + 6 + tip.offsetHeight <= window.innerHeight;
		tip.style.left = left + "px";
		tip.style.top = (below ? box.bottom + 6 : box.top - 6 - tip.offsetHeight) + "px";
	}
	document.addEventListener("mouseover", (e) => {
		const el = e.target.closest && e.target.closest("[title], [data-tip]");
		pointer = { x: e.clientX, y: e.clientY };
		if (el === tipFor) return;
		if (el && tipFor && !tip.hidden && el.dataset.tipAt && el.dataset.tip === tip.textContent) {
			tipFor = el;
			return showTip(el);
		}
		hideTip();
		if (!el) return;
		if (el.hasAttribute("title")) {
			if (el.title) el.dataset.tip = el.title;
			el.removeAttribute("title");
		}
		if (!el.dataset.tip) return;
		tipFor = el;
		tipTimer = setTimeout(() => showTip(el), 400);
	});
	document.addEventListener("mousedown", hideTip, true);
	document.addEventListener("keydown", hideTip, true);
	document.addEventListener("scroll", hideTip, true);
	document.documentElement.addEventListener("mouseleave", hideTip);
})();`;

module.exports = { TIP_CSS, TIP_SCRIPT };
