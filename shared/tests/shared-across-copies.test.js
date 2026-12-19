const path = require("path");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();
const shared = path.join(__dirname, "..");

function copyOf(relative) {
	for (const key of Object.keys(require.cache)) if (key.startsWith(shared + path.sep) && !key.includes(`${path.sep}tests${path.sep}`)) delete require.cache[key];
	return require(path.join(shared, relative));
}

{
	const first = copyOf("upload.js");
	const second = copyOf("upload.js");
	check("each extension bundled apart carries its own copy of upload.js", first === second, false);
	const href = "https://github.com/user-attachments/assets/0000-invented-image";
	const bytes = Buffer.from("an invented picture");
	first.keepUploaded(`![shot.png](${href})`, "image/png", bytes);
	check("an image uploaded in one extension's comment box previews in another's", second.withUploadedImages(`<img src="${href}">`), `<img src="data:image/png;base64,${bytes.toString("base64")}">`);
	check("  and its Markdown preview shows the kept copy too", second.withUploadedMarkdownImages(`![shot.png](${href})`).startsWith("![shot.png](file://"), true);
}

{
	const first = copyOf("review/review.js");
	const second = copyOf("review/review.js");
	check("each extension bundled apart carries its own copy of review.js", first === second, false);
	const what = { owner: "acme", repo: "shop", db: 41, pending: false };
	first.useNamed([["PRRC_invented", what]]);
	check("a comment one extension's review loaded is named for REST in another", second.namedOf(["PRRC_invented", "PRRC_unknown"]), [["PRRC_invented", what]]);
}

check.done();
