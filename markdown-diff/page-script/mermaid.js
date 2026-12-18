// Each mermaid block drawn as its diagram, as GitHub draws one: part of the page's script (see page.js), run in the page in
// order after the parts before it
module.exports = String.raw`// Mermaid's theme for VS Code's: its dark one for a dark or high contrast
// dark theme, its default for a light one
function mermaidTheme() {
	const theme = document.body.classList;
	return theme.contains("vscode-dark") || (theme.contains("vscode-high-contrast") && !theme.contains("vscode-high-contrast-light")) ? "dark" : "default";
}
// The block around a mermaid block's code, which holds its diagram or its
// error beside the code, its code as written, and the element the renderer
// recorded its line on, the <pre> or the <code> inside it
function mermaidBlockOf(pre) {
	if (pre.parentElement.classList.contains("mermaid-block")) return pre.parentElement;
	const code = pre.querySelector("code");
	const block = document.createElement("div");
	block.className = "mermaid-block";
	block.dataset.source = code.textContent;
	const marked = [pre, code].find((el) => el.matches(".code-line[data-line]"));
	if (marked) {
		block.dataset.markedOn = marked === pre ? "pre" : "code";
		block.dataset.line = marked.dataset.line;
	}
	pre.before(block);
	block.append(pre);
	return block;
}
// Shows a block's diagram, or its code when it has none or view is
// "source". The line the renderer recorded moves to the one shown, so the
// page numbers that and a comment goes on it: the diagram is one place, the
// code a line each
function showMermaid(block, view) {
	const pre = block.querySelector(":scope > pre");
	const code = pre.querySelector("code");
	const diagram = block.querySelector(":scope > .mermaid-diagram");
	const source = block.dataset.markedOn === "pre" ? pre : code;
	const shown = view !== "source" && diagram ? diagram : source;
	for (const el of [pre, code, diagram]) {
		if (!el) continue;
		el.classList.remove("code-line");
		delete el.dataset.line;
	}
	if (block.dataset.line !== undefined) {
		shown.classList.add("code-line");
		shown.dataset.line = block.dataset.line;
	}
	pre.hidden = shown === diagram;
	if (diagram) diagram.hidden = shown !== diagram;
	block.dataset.view = shown === diagram ? "diagram" : "source";
	const toggle = block.querySelector(".mermaid-toggle");
	if (toggle) toggle.textContent = shown === diagram ? "Show source" : "Show diagram";
}
// The button in a drawn block's corner that swaps its diagram and its code
function mermaidTools(block) {
	const tools = document.createElement("div");
	tools.className = "mermaid-tools";
	const toggle = document.createElement("button");
	toggle.className = "mermaid-toggle";
	toggle.addEventListener("click", (e) => {
		e.stopPropagation();
		showMermaid(block, block.dataset.view === "diagram" ? "source" : "diagram");
		drawRuler();
	});
	tools.append(toggle);
	return tools;
}
// Draws one block, keeping the view it had. One that fails to parse shows its
// code with Mermaid's error under it, as GitHub does
let mermaidIds = 0;
async function drawMermaidBlock(block) {
	for (const el of block.querySelectorAll(":scope > .mermaid-diagram, :scope > .mermaid-error, :scope > .mermaid-tools")) el.remove();
	const pre = block.querySelector(":scope > pre");
	const id = "mermaid-diagram-" + ++mermaidIds;
	try {
		await mermaid.parse(block.dataset.source);
		const { svg } = await mermaid.render(id, block.dataset.source);
		const diagram = document.createElement("div");
		diagram.className = "mermaid-diagram";
		diagram.innerHTML = svg;
		pre.after(diagram);
		block.append(mermaidTools(block));
		showMermaid(block, block.dataset.view);
	} catch (err) {
		// What Mermaid leaves in the page while it draws one that fails
		for (const left of [document.getElementById(id), document.getElementById("d" + id)]) if (left && !left.closest(".part")) left.remove();
		const error = document.createElement("div");
		error.className = "mermaid-error";
		error.textContent = "Unable to render rich display\n\n" + String((err && err.message) || err).trim();
		pre.after(error);
		showMermaid(block, "source");
	}
}
// Every mermaid block on the page drawn in the theme in use, then numbered
// again, as a diagram is a different height from its code. Comments are left
// as their code
let mermaidDrawnIn;
async function drawMermaid() {
	if (typeof mermaid === "undefined") return;
	mermaidDrawnIn = mermaidTheme();
	mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: mermaidDrawnIn });
	const blocks = [...document.querySelectorAll(".part pre > code.language-mermaid")]
		.map((code) => code.parentElement)
		.filter((pre) => !pre.closest(".threads"))
		.map(mermaidBlockOf);
	for (const block of blocks) await drawMermaidBlock(block);
	if (blocks.length) drawRuler();
}
// Drawn again when VS Code's theme changes between dark and light, one
// drawing after another
let mermaidDrawing = drawMermaid();
new MutationObserver(() => {
	if (typeof mermaid !== "undefined" && mermaidTheme() !== mermaidDrawnIn) mermaidDrawing = mermaidDrawing.then(drawMermaid, drawMermaid);
}).observe(document.body, { attributes: true, attributeFilter: ["class"] });
`;
