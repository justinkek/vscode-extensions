// Checks that Save on an edited comment sends nothing when it's empty or the
// same as it was.
const { onPage, run } = require("./page-test");
const { threadHtml } = require("../../shared/review/thread-html");

run(async (check) => {
	await onPage({ before: "One.", after: "Two." }, async (page) => {
		const at = await page(`const p = [...document.querySelectorAll("#inline .part[data-row]")].at(-1); return { row: Number(p.dataset.row), side: p.dataset.commentSide };`);
		const html = threadHtml({ id: "T1", resolved: false, comments: [{ id: "C1", author: "kim", canEdit: true, body: "Hm", at: "2026-11-01T00:00:00Z", reactions: [] }] }, ["<p>Hm</p>"], Date.now(), { login: "kim" });
		await page(`window.postMessage(${JSON.stringify({ type: "threads", enabled: true, canAdd: true, threads: [{ ...at, html }], pending: 0, filter: { resolved: true, unresolved: true } })}, "*"); await new Promise((r) => setTimeout(r, 200)); return true;`);
		const COMMENT = "#inline .thread .comment";
		const save = (text) =>
			page(`
				const comment = document.querySelector("${COMMENT}");
				if (!comment.querySelector(".body textarea")) comment.querySelector(".edit").click();
				const area = comment.querySelector(".body textarea");
				if (${JSON.stringify(text)} !== null) area.value = ${JSON.stringify(text)};
				comment.querySelector(".save").click();
				return [window.__sent.filter((m) => m.type === "edit").length, !!comment.querySelector(".body textarea")];
			`);
		check("an empty comment isn't sent, and stays open", await save("  "), [0, true]);
		check("one that's the same isn't sent, and closes", await save("Hm"), [0, false]);
		check("showing the comment as it was", await page(`return document.querySelector("${COMMENT} .body").textContent.trim();`), "Hm");
		check("a changed one is sent", await save("Hmm"), [1, true]);
	});
});
