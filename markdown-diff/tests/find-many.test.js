// Checks that Find on a rendered page takes a very large number of matches.
const { onPage, run } = require("./page-test");

run(async (check) => {
	const text = Array.from({ length: 100 }, () => "e ".repeat(2000)).join("\n\n");
	await onPage({ before: text, after: text }, async (page) => {
		const seen = await page(`unfold(); findInput.value = "e"; findBox.hidden = false; try { search(); } catch (err) { return err.message; } return findCount.textContent;`);
		check("200,000 matches are counted and shown", seen, "1 of 200000");
		check("and stepped through", await page(`try { step(-1); } catch (err) { return err.message; } return findCount.textContent;`), "200000 of 200000");
	});
});
