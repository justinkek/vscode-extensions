// The tests' shared wait: it returns as soon as what it waits for holds,
// gives a busy machine half a minute before it gives up, and never throws
const { until, UNTIL_MS, checker } = require("../fake-vscode");

const check = checker();

(async () => {
	check("it gives up after half a minute unless told otherwise", UNTIL_MS, 30000);

	let ready = false;
	setTimeout(() => (ready = true), 50);
	let started = Date.now();
	await until(() => ready);
	const took = Date.now() - started;
	check("it returns soon after what it waits for holds", [ready, took < 1000], [true, true]);

	started = Date.now();
	await until(() => false, 100);
	const gaveUp = Date.now() - started;
	check("it gives up after the time it's given", gaveUp >= 100 && gaveUp < 2000, true);

	check.done();
})();
