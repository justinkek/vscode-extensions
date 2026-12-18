// Checks that Escape closes Find from one of its buttons, as from its text.
const { onPage, run } = require("./page-test");

run(async (check) => {
	await onPage({ before: "One.", after: "Two." }, async (page) => {
		const press = (selector) =>
			page(`openFind(); const el = findBox.querySelector("${selector}"); el.focus(); el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return findBox.hidden;`);
		check("Escape in the box closes it", await press("input"), true);
		check("Escape on Match Case closes it", await press("[data-option=matchCase]"), true);
		check("and on Next Match", await press(".next"), true);
	});
});
