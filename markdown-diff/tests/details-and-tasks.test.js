// A <details> block opens and closes from its summary, as GitHub's does, with
// the Markdown between its tags inside it and each line still numbered by
// its line of the file; and a task list item, - [ ] or - [x], shows as
// GitHub shows it: a disabled checkbox, in a list item with no bullet, in the
// plain page and in a diff. Run by test-markdown-diff.sh.
const fs = require("fs");
const path = require("path");
const { diffMarkdown, splitBlocks } = require("../diff");
const { renderRows } = require("../render");
const { onPage, run } = require("./page-test");

// Each block of the text as VS Code's preview renders it: HTML as it is, after
// the empty marker the preview puts before HTML, a list as its items, and
// anything else a paragraph, each marked with its line in the text
const ESCAPE = (s) => s.replace(/&(?!amp;)/g, "&amp;");
async function render(text) {
	const lines = text.split("\n");
	let html = "";
	for (let i = 0; i < lines.length; ) {
		if (!lines[i].trim()) {
			i++;
			continue;
		}
		let j = i;
		while (j < lines.length && lines[j].trim()) j++;
		const block = lines.slice(i, j);
		if (block[0].startsWith("<") && !/^<(ins|del)>/.test(block[0])) html += `<div class="code-line" data-line="${i}"></div>${block.join("\n")}`;
		else if (/^- /.test(block[0])) html += `<ul class="code-line" data-line="${i}">${block.map((l, k) => `<li class="code-line" data-line="${i + k}">${ESCAPE(l.slice(2))}</li>`).join("")}</ul>`;
		else if (/^# /.test(block[0])) html += `<h1 class="code-line" data-line="${i}">${ESCAPE(block[0].slice(2))}</h1>`;
		else html += `<p class="code-line" data-line="${i}">${ESCAPE(block.join("\n"))}</p>`;
		i = j;
	}
	return html;
}

const DOC = [
	"# Plan",
	"",
	"Intro.",
	"",
	"<details><summary>**2.5 Alex:** update the onboarding guide for Acme</summary>",
	"",
	"- [ ] Update the onboarding guide",
	"- [x] Send the files",
	"",
	"</details>",
	"",
	"After.",
].join("\n");

const THREADS = `window.postMessage({ type: "threads", enabled: true, canAdd: true, threads: [], pending: 0, filter: { resolved: true, unresolved: true } }, "*");`;
const wait = (test) => `for (let i = 0; i < 50 && !(${test}); i++) await new Promise((r) => setTimeout(r, 100));`;
const settle = `await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 100)));`;
const HELPERS = `const summary = () => document.querySelector("#inline summary");
const item = (text) => [...document.querySelectorAll("#inline li")].find((li) => li.textContent.includes(text));
const shown = (el) => !!el && el.checkVisibility() && el.getBoundingClientRect().height > 0;
const centre = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.left + Math.min(40, b.width / 2)), Math.round(b.top + b.height / 2)]; };
const numbers = () => [...document.querySelectorAll("#inline .part > .ln, #inline .part > .lines")].filter((l) => !l.hidden).map((l) => l.textContent);
const level = (line, el) => { const ln = [...document.querySelectorAll("#inline .part > .ln")].find((l) => l.textContent === line); return !!ln && Math.abs(ln.getBoundingClientRect().top - el.getBoundingClientRect().top) < 14; };`;

run(async (check) => {
	check(
		"a <details> block is one block up to its </details>, a fence with blank lines inside it included, and the blocks around it split as before",
		splitBlocks("Intro.\n\n<details><summary>s</summary>\n\n- [ ] a\n\n```\n</details>\n\nx\n```\n\n</details>\n\nOne\ntwo\n\nThree"),
		["Intro.", "<details><summary>s</summary>\n\n- [ ] a\n\n```\n</details>\n\nx\n```\n\n</details>", "One\ntwo", "Three"],
	);
	// A task list item rendered with its checkbox, without its bullet
	const rows = await renderRows(diffMarkdown(DOC, DOC), render);
	const html = rows.map((r) => r.inline).join("");
	check("a - [ ] item renders as a disabled, unticked checkbox, not the text [ ]", /<li class="task-list-item[^"]*"[^>]*><input type="checkbox" class="task-list-item-checkbox" disabled>\s*Update the onboarding/.test(html) && !html.includes("[ ]"), true);
	check("a - [x] item renders as a disabled, ticked checkbox", /<li class="task-list-item[^"]*"[^>]*><input type="checkbox" class="task-list-item-checkbox" disabled checked>\s*Send the files/.test(html) && !html.includes("[x]"), true);

	// A box ticked in the diff: the old unticked box taken out, the new ticked one put in
	const ticked = DOC.replace("- [ ] Update", "- [x] Update");
	const diff = await renderRows(diffMarkdown(DOC, ticked), render);
	const changed = diff.find((r) => r.kind === "changed");
	check(
		"a box ticked in a diff shows the old box marked removed and the new one, ticked, marked added",
		!!changed && /<del><input type="checkbox" class="task-list-item-checkbox" disabled><\/del><ins><input type="checkbox" class="task-list-item-checkbox" disabled checked><\/ins>\s*Update the onboarding/.test(changed.inline),
		true,
	);
	check("side by side, each side shows its own box", !!changed && [/<del><input[^>]*disabled>/.test(changed.left), /<ins><input[^>]*disabled checked>/.test(changed.right)], [true, true]);

	await onPage({ before: DOC, after: DOC, render }, async (page, app) => {
		await page(THREADS);
		await page(wait(`document.body.classList.contains("can-add")`));
		await page(settle);
		const start = await page(`${HELPERS} return { inside: !!item("Update the onboarding") && !!item("Update the onboarding").closest("details"), open: !!summary() && summary().parentElement.open, shown: shown(item("Update the onboarding")), numbers: numbers() };`);
		check("the Markdown between <details> and </details> renders inside the details, closed at first as GitHub's is, the block numbered by its range", start, { inside: true, open: false, shown: false, numbers: ["1", "3", "5-10", "12"] });
		check(
			"the task items have no bullet",
			await page(`${HELPERS} summary().click(); const s = [item("Update the onboarding"), item("Send the files")].map((li) => getComputedStyle(li).listStyleType); summary().click(); return s;`),
			["none", "none"],
		);
		await page(settle);

		const [x, y] = await page(`${HELPERS} return centre(summary());`);
		await app.press(x, y);
		await page(settle);
		if (process.env.DETAILS_SHOTS) fs.writeFileSync(path.join(process.env.DETAILS_SHOTS, "open.png"), await app.capture());
		const opened = await page(
			`${HELPERS} return { open: summary().parentElement.open, shown: shown(item("Update the onboarding")), numbers: numbers(), level: [level("5", summary()), level("7", item("Update the onboarding")), level("8", item("Send the files"))], box: !!document.querySelector("#inline .new-comment"), sent: window.__sent.filter((m) => m.type === "open" || m.type === "comment").length };`,
		);
		check(
			"a click on the summary opens it: the summary and its items are numbered by their lines of the file, and the click opens no comment and no text",
			opened,
			{ open: true, shown: true, numbers: ["1", "3", "5", "7", "8", "12"], level: [true, true, true], box: false, sent: 0 },
		);
		await app.press(x, y);
		await page(settle);
		check("a second click closes it again", await page(`${HELPERS} return { open: summary().parentElement.open, shown: shown(item("Update the onboarding")), numbers: numbers() };`), {
			open: false,
			shown: false,
			numbers: ["1", "3", "5-10", "12"],
		});

		// A comment still starts from the + beside a line, and Cmd+click still opens the text
		await app.press(x, y);
		await page(settle);
		const [ix, iy] = await page(`${HELPERS} return centre(item("Update the onboarding"));`);
		await app.pointer(ix, iy);
		await page(wait(`document.querySelector('#inline .part > .add') && document.querySelector('#inline .part > .add').dataset.line === "7"`));
		const plus = await page(`const a = [...document.querySelectorAll("#inline .part > .add")].find((a) => a.dataset.line === "7"); if (!a) return null; const b = a.getBoundingClientRect(); return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)];`);
		check("the + follows the pointer onto a task item's line", !!plus, true);
		if (plus) {
			await app.press(plus[0], plus[1]);
			await page(wait(`document.querySelector(".new-comment textarea")`));
			await app.type("on the task");
			await page(`document.querySelector(".new-comment .post.quiet").click();`);
			check("a comment from that + goes on the task's line", await page(`return window.__sent.filter((m) => m.type === "comment").map(({ line, body }) => ({ line, body }));`), [{ line: 7, body: "on the task" }]);
		}
		const after = await page(`return [...document.querySelectorAll("#inline p")].find((p) => p.textContent === "After.").getBoundingClientRect().toJSON();`);
		await page(`const p = [...document.querySelectorAll("#inline p")].find((p) => p.textContent === "After."); p.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));`);
		check("Cmd+click on a block still opens the text", await page(`return window.__sent.filter((m) => m.type === "open").length;`), 1);
		check("the block after the details is drawn", after.height > 0, true);
	});
});
