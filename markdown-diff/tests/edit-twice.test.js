// Checks that Edit, picked again on a comment already being edited, keeps its
// text, and Cancel still puts the comment back.
const { onPage, run } = require("./page-test");
const { threadHtml } = require("../../shared/review/thread-html");

run(async (check) => {
	await onPage({ before: "One.", after: "Two." }, async (page) => {
		const at = await page(`const p = [...document.querySelectorAll("#inline .part[data-row]")].at(-1); return { row: Number(p.dataset.row), side: p.dataset.commentSide };`);
		const html = threadHtml({ id: "T1", resolved: false, comments: [{ id: "C1", author: "kim", canEdit: true, body: "Hm", at: "2026-11-01T00:00:00Z", reactions: [] }] }, ["<p>Hm</p>"], Date.now(), { login: "kim" });
		await page(`window.postMessage(${JSON.stringify({ type: "threads", enabled: true, canAdd: true, threads: [{ ...at, html }], pending: 0, filter: { resolved: true, unresolved: true } })}, "*"); await new Promise((r) => setTimeout(r, 200)); return true;`);
		const COMMENT = "#inline .thread .comment";
		const typed = await page(`
			const comment = document.querySelector("${COMMENT}");
			comment.querySelector(".edit").click();
			comment.querySelector(".body textarea").value = "Hm, longer";
			comment.querySelector(".edit").click();
			return comment.querySelector(".body textarea").value;
		`);
		check("Edit picked again keeps the text typed", typed, "Hm, longer");
		const back = await page(`const comment = document.querySelector("${COMMENT}"); comment.querySelector(".cancel-edit").click(); return [!!comment.querySelector(".body textarea"), comment.querySelector(".body").textContent.trim()];`);
		check("and Cancel puts the comment back", back, [false, "Hm"]);
	});
});
