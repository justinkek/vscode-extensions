// A mermaid block is drawn as its diagram, as GitHub draws one: in the
// theme in use, with its code a click away, and with its code and the error
// when it fails to parse. A comment on a diagram goes on its block, and on
// its code a line each. A changed diagram shows old beside new.
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { diffMarkdown } = require("../diff");
const { pageHtml } = require("../page");
const { onPage, run } = require("./page-test");

const SCRIPT = path.join(__dirname, "..", "node_modules", "mermaid", "dist", "mermaid.min.js");

const DRAWN = "Intro.\n\n```mermaid\ngraph TD\n  A-->B\n```\n\n```mermaid\ngraph TD\n  A-->\n```\n\nEnd.";
const OLD = "Intro.\n\n```mermaid\ngraph TD\n  A-->B\n```\n\nEnd.";
const NEW = "Intro.\n\n```mermaid\ngraph TD\n  A-->B\n  B-->C\n```\n\nEnd.";

const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// VS Code's renderer as it draws a fenced block: the line on its <code>
const render = async (text) => {
	const fence = text.match(/^```(\w*)\n([\s\S]*?)\n```$/);
	if (!fence) return `<p class="code-line" data-line="0">${escape(text)}</p>`;
	return `<pre><code class="code-line language-${fence[1]}" data-line="0">${escape(fence[2])}\n</code></pre>`;
};

const THREADS = `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: [], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
const wait = (test) => `for (let i = 0; i < 100 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const PART = `const part = (row, side = "inline") => document.querySelector('#' + (side === "inline" ? "inline" : "sides") + ' .part[data-row="' + row + '"][data-side="' + side + '"]');
const numbers = (row) => [...part(row).querySelectorAll(":scope > .ln, :scope > .lines")].filter((l) => !l.hidden).map((l) => l.textContent);`;

run(async (check) => {
	const pinned = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).dependencies.mermaid;
	check("mermaid is pinned to one version", /^\d+\.\d+\.\d+$/.test(pinned), true);
	const locked = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package-lock.json"), "utf8")).packages["node_modules/mermaid"];
	check("the lock holds that version with its integrity", [locked.version, /^sha512-/.test(locked.integrity)], [pinned, true]);
	check.ok("mermaid is installed from the lock", fs.existsSync(SCRIPT), "no node_modules/mermaid: run install.sh --apply");

	check(
		"a changed diagram is the old one beside the new, not its code line by line",
		diffMarkdown(OLD, NEW).map((p) => p.kind),
		["same", "replaced", "same"],
	);
	check(
		"a changed code block of another language still shows line by line",
		diffMarkdown(OLD.replace("mermaid", "js"), NEW.replace("mermaid", "js")).map((p) => p.block || p.kind),
		["same", "code", "same"],
	);

	const html = pageHtml({ css: (n) => n, title: "a.md", rows: [], layout: "inline", mermaid: "https://file+.vscode-resource/mermaid.min.js" });
	const nonce = html.match(/script-src 'nonce-([^']+)'/)[1];
	check("Mermaid loads by the page's nonce, so no other script can", html.includes(`<script nonce="${nonce}" src="https://file+.vscode-resource/mermaid.min.js"></script>`), true);
	check("the policy lets in no script by where it comes from", /script-src [^;]*vscode-resource/.test(html), false);
	check("without Mermaid, no script loads it", pageHtml({ css: (n) => n, title: "a.md", rows: [], layout: "inline" }).includes("mermaid.min.js"), false);

	const mermaid = pathToFileURL(SCRIPT).href;
	const source = { left: DRAWN.split("\n"), right: DRAWN.split("\n") };
	await onPage({ before: DRAWN, after: DRAWN, render, options: { mermaid, source } }, async (page, app) => {
		await page(THREADS);
		await page(wait(`document.body.classList.contains("can-add") && document.querySelector(".mermaid-diagram svg") && document.querySelector(".mermaid-error")`));
		const drawn = await page(`${PART} const p = part(1); return { svg: !!p.querySelector(".mermaid-diagram svg"), code: !p.querySelector("pre").hidden };`);
		check("a mermaid block is drawn as its diagram, its code hidden", drawn, { svg: true, code: false });
		check("the diagram's block keeps its range of lines, so a comment goes on the block", await page(`${PART} return numbers(1);`), ["3-6"]);
		const failed = await page(
			`${PART} const p = part(2); return { svg: !!p.querySelector("svg"), code: !p.querySelector("pre").hidden, error: p.querySelector(".mermaid-error").textContent.split("\\n")[0], toggle: !!p.querySelector(".mermaid-toggle") };`,
		);
		check("a diagram that fails to parse shows its code with the error under it", failed, { svg: false, code: true, error: "Unable to render rich display", toggle: false });
		check("the code of one that fails is numbered line by line", await page(`${PART} return numbers(2);`), ["8", "9", "10", "11"]);
		check("the page threw nothing", await page("return window.__errors;"), []);

		await page(`${PART} part(1).querySelector(".mermaid-toggle").click(); await new Promise((r) => setTimeout(r, 100));`);
		const source = await page(`${PART} const p = part(1); return { code: !p.querySelector("pre").hidden, diagram: !p.querySelector(".mermaid-diagram").hidden, button: p.querySelector(".mermaid-toggle").textContent };`);
		check("Show source shows the code in the diagram's place", source, { code: true, diagram: false, button: "Show diagram" });
		check("the code shown is numbered line by line", await page(`${PART} return numbers(1);`), ["3", "4", "5", "6"]);
		const [x, y] = await page(`${PART} part(1).scrollIntoView({ block: "center" }); const ln = [...part(1).querySelectorAll(":scope > .ln")].find((l) => l.textContent === "4").getBoundingClientRect(); const code = part(1).querySelector("code").getBoundingClientRect(); return [Math.round(code.left + 40), Math.round(ln.top + ln.height / 2)];`);
		await app.pointer(x, y);
		await page(wait(`document.querySelector('#inline .part[data-row="1"] > .add').dataset.line`));
		check("the + on the code goes on the line under the pointer, as on any code block", await page(`${PART} return part(1).querySelector(":scope > .add").dataset.line;`), "4");
		await page(`${PART} part(1).querySelector(".mermaid-toggle").click(); await new Promise((r) => setTimeout(r, 100));`);
		check("Show diagram draws it again", await page(`${PART} return [part(1).querySelector("pre").hidden, numbers(1)];`), [true, ["3-6"]]);

		const box = await page(`${PART} part(1).scrollIntoView({ block: "center" }); const b = part(1).querySelector(".mermaid-diagram").getBoundingClientRect(); return [Math.round(b.left + 20), Math.round(b.top + b.height / 2)];`);
		await app.pointer(box[0], box[1]);
		await page(wait(`(() => { const a = document.querySelector('#inline .part[data-row="1"] > .add'); return a && getComputedStyle(a).display !== "none"; })()`));
		const plus = await page(`${PART} const a = part(1).querySelector(":scope > .add").getBoundingClientRect(); return [Math.round(a.left + a.width / 2), Math.round(a.top + a.height / 2)];`);
		await app.press(plus[0], plus[1]);
		await page(wait(`document.querySelector(".new-comment textarea")`));
		await app.type("on the diagram");
		await page(`document.querySelector(".new-comment .post.quiet").click();`);
		const sent = await page(`return window.__sent.filter((m) => m.type === "comment").map(({ row, side, line, body }) => ({ row, side, line, body }));`);
		check("a comment on the diagram goes on its block", sent, [{ row: 1, side: "right", body: "on the diagram" }]);

		const light = await page(`${PART} return [mermaidDrawnIn, part(1).querySelector(".mermaid-diagram").innerHTML.length > 0];`);
		await page(`document.body.classList.add("vscode-dark");`);
		await page(wait(`mermaidDrawnIn === "dark" && document.querySelector('#inline .part[data-row="1"] .mermaid-diagram svg')`));
		await page(`await mermaidDrawing;`);
		const dark = await page(`${PART} return [mermaidDrawnIn, !!part(1).querySelector(".mermaid-diagram svg"), part(1).querySelectorAll(".mermaid-diagram").length];`);
		check("the diagram follows VS Code's theme, drawn again when it turns dark", [light, dark], [["default", true], ["dark", true, 1]]);
		if (process.env.MERMAID_SHOTS) fs.writeFileSync(path.join(process.env.MERMAID_SHOTS, "dark.png"), await app.capture());
	});

	const sides = { left: OLD.split("\n"), right: NEW.split("\n") };
	await onPage({ before: OLD, after: NEW, render, options: { mermaid, source: sides, layout: "sides" } }, async (page) => {
		await page(wait(`document.querySelectorAll(".mermaid-diagram svg").length >= 4`));
		const shown = await page(
			`${PART} return ["left", "right", "inline"].map((side) => [...part(1, side).querySelectorAll(".mermaid-diagram")].map((d) => !!d.querySelector("svg") && (d.closest(".removed") ? "old" : d.closest(".added") ? "new" : "unmarked")));`,
		);
		check("a changed diagram shows old beside new, and inline old above new", shown, [["old"], ["new"], ["old", "new"]]);
	});
});
