// Checks that a comment sent twice goes to GitHub once
const { sendOnce } = require("../../shared/review/once");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();

(async () => {
	let clock = 0;
	const once = sendOnce({ againMs: 5000, now: () => clock });
	let sent = 0;
	let finish;
	const slow = () => new Promise((r) => (finish = r)).then(() => (sent++, true));
	const first = once("a", slow);
	const second = await once("a", slow);
	check("the same one sent while the first is going is dropped", second, { dropped: true });
	finish();
	await first;
	check("and the first goes through once", sent, 1);
	clock = 4000;
	check("sent again a moment after it went through, it's dropped", await once("a", async () => (sent++, true)), { dropped: true });
	check("another one goes", (await once("b", async () => (sent++, true))).dropped, undefined);
	clock = 9001;
	check("the same one later goes again", (await once("a", async () => (sent++, true))).dropped, undefined);
	check("so three went in all", sent, 3);
	await once("c", async () => false);
	check("one GitHub refused can be sent again at once", (await once("c", async () => true)).dropped, undefined);
	await once("d", async () => {
		throw new Error("no");
	}).catch(() => {});
	check("and so can one that failed", (await once("d", async () => true)).dropped, undefined);

	check.done();
})();
