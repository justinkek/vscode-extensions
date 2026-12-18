// Checks the overview's review and merge boxes say they're working: the
// button clicked says what it's doing and the others wait, until GitHub's
// answer; an error gives the buttons back with the typed text kept. The page
// is loaded in a hidden window of VS Code's own Electron, with its real
// script, and the extension's side against a stand-in for VS Code.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");
const { launch } = require("../../markdown-diff/tests/page-window");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { overviewPage, overviewBody } = require("../overview");
const media = path.join(__dirname, "..", "media");

const HEAD = `<head><script>acquireVsCodeApi = () => ({ postMessage(m) { (window.__posted = window.__posted || []).push(m) }, setState(s) { window.__state = s }, getState() { return window.__state } });</script>`;
const file = (dir, name, html) => {
	const out = path.join(dir, name);
	fs.writeFileSync(out, html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<head>", HEAD));
	return out;
};

const overview = {
	number: 9,
	title: "Add cart",
	url: "https://github.com/owner/repo/pull/9",
	state: "OPEN",
	headOid: "abc1234567",
	author: "ana",
	body: "",
	bodyHtml: "<p>Adds a cart.</p>",
	canEdit: true,
	timeline: [],
	checks: [],
	reviewers: [],
	assignees: [],
	labels: [],
	issues: [],
};
const body = overviewBody(overview, Date.now(), "main", { login: "bo" });
const pageOf = (opts) => overviewPage({ cspSource: "", nonce: "n", style: `file://${media}/overview.css`, script: `file://${media}/overview.js`, ...opts });

(async () => {
	{
		const source = fs.readFileSync(path.join(__dirname, "..", "overview.js"), "utf8");
		const handler = source.slice(source.indexOf('if (["review", "discardReview"'));
		check("a review or merge that worked answers the page once it's drawn again with GitHub's answer", handler.indexOf("await page.refresh()") < handler.indexOf('post(answerTo(msg, { type: "acted"'), true);
	}

	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-box-busy-test-"));
	let app;
	let timeout;
	const limit = () =>
		(timeout = setTimeout(() => {
			console.log("  KO  the working state tests finished within 60 seconds");
			(app ? app.finish() : Promise.resolve()).then(() => process.exit(1));
		}, 60000));
	try {
		const shown = file(dir, "overview.html", pageOf({ body }));
		app = await launch(shown, { locked: limit });
		const { open, page, resize, capture } = app;
		await resize(800, 900);
		const wait = (ms = 80) => page(`await new Promise((r) => setTimeout(r, ${ms})); return true;`);
		const buttons = () =>
			page(`return [...document.querySelectorAll("section.review [data-review], section.merge [data-act]")].map((b) => [b.textContent, b.disabled, b.getAttribute("aria-busy")]);`);
		const answer = (msg) => page(`window.postMessage({ send: (window.__posted || []).map((m) => m.send).filter(Boolean).at(-1), ...${JSON.stringify(msg)} }, "*"); return true;`);

		await open(shown);
		await wait();
		await page(`document.getElementById("reviewText").value = "Looks good"; document.querySelector('[data-review="APPROVE"]').click(); return true;`);
		await wait();
		const approving = await buttons();
		check(
			"Approve says Approving… while GitHub is asked, and the review and merge buttons wait",
			approving.filter(([, , busy]) => busy).map(([text]) => text).concat(approving.every(([, disabled]) => disabled)),
			["Approving…", true],
		);
		check("and the review is sent", await page(`return window.__posted.filter((m) => m.type === "review").map((m) => [m.event, m.body]);`), [["APPROVE", "Looks good"]]);
		const shot = process.env.REVIEW_BOX_BUSY_SHOT;
		if (shot) fs.writeFileSync(shot, await capture());

		await answer({ type: "acted", error: "GitHub didn't take the review", box: "review" });
		await wait();
		const back = await buttons();
		check(
			"an error gives the buttons back as they were, says what went wrong and keeps the comment",
			[back.map(([text]) => text).includes("Approve"), back.some(([, disabled, busy]) => disabled || busy), await page(`return [document.getElementById("reviewError").textContent, document.getElementById("reviewText").value];`)],
			[true, false, ["GitHub didn't take the review", "Looks good"]],
		);

		await page(`const text = document.getElementById("reviewText"); text.focus(); text.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })); return true;`);
		await wait();
		check("⌘Enter in the overall comment says Commenting… on Comment", (await buttons()).filter(([, , busy]) => busy).map(([text]) => text), ["Commenting…"]);
		await page(`const text = document.getElementById("reviewText"); text.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })); return true;`);
		await wait();
		check("⌘Enter again while Comment is sending sends no second review", await page(`return window.__posted.filter((m) => m.type === "review").map((m) => m.event);`), ["APPROVE", "COMMENT"]);
		await answer({ type: "render", html: body });
		await answer({ type: "acted", box: "review" });
		await wait();
		check("GitHub's answer drawn gives the buttons back", (await buttons()).some(([, disabled, busy]) => disabled || busy), false);

		await page(`document.querySelector('[data-act="close"]').click(); return true;`);
		await wait();
		check("Close pull request says Closing…", (await buttons()).filter(([, , busy]) => busy).map(([text]) => text), ["Closing…"]);
		await answer({ type: "acted", error: "no" });
		await wait();
		check("and gets its name back with an error", (await buttons()).some(([text]) => text === "Close pull request"), true);
	} catch (err) {
		check("the working state tests ran", err.stack, undefined);
	} finally {
		clearTimeout(timeout);
		if (app) await app.finish();
		fs.rmSync(dir, { recursive: true, force: true });
	}
	await settle();
	check.done();
})();
