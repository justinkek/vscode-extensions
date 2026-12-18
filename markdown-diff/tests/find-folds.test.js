// Checks that Find, open while the page is drawn again, still finds text in
// the folded blocks, as it did when it was opened.
const { onPage, run } = require("./page-test");

run(async (check) => {
	const lines = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} about stores.`);
	const before = lines.join("\n\n");
	const after = lines.map((l, i) => (i === 59 ? `${l} More.` : l)).join("\n\n");
	let state;
	await onPage({ before, after }, async (page) => {
		check("the page folds the blocks that are the same", await page(`return document.querySelectorAll("#inline .part.folded").length > 0;`), true);
		await page(`openFind(); findInput.value = "Paragraph"; search(); return true;`);
		check("Find opens the folds and counts every block", await page(`return found.length;`), 60);
		state = await page(`return window.__state;`);
	});
	await onPage({ before, after, state }, async (page) => {
		await page(`await new Promise((r) => setTimeout(r, 200)); return true;`);
		check("drawn again with Find open, it counts every block still", await page(`return [findBox.hidden, found.length];`), [false, 60]);
	});
});
