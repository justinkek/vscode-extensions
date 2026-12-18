// Checks that text too long to be given to gh, which then can't be started,
// is said to be too long, not reported as `spawn E2BIG`
const { checker } = require("../../test-support/fake-vscode");
const { exec } = require("../gh");

const check = checker();

(async () => {
	// Past what macOS lets one command be given; echo, so nothing is sent
	const said = await exec("/bin/echo", ["x".repeat(3 * 1024 * 1024)], __dirname).then(
		() => "no error",
		(err) => err.message,
	);
	check("a comment too long to send says so", said, "This is too long to send: GitHub takes a comment of at most 65,536 characters.");
	check("a command given a little runs as before", (await exec("/bin/echo", ["shop"], __dirname)).trim(), "shop");
	check.done();
})();
