// Checks that an HTML file is marked with the lines its elements start on,
// that its rows follow those lines, that the page draws it in a frame beside
// a column of rows, and that the frame's server serves only its folder
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { annotate, htmlRows, FrameServer, FRAME_HELPER } = require("../html-page");
const { pageHtml } = require("../page");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();

const get = (url, host) =>
	new Promise((resolve, reject) => {
		const u = new URL(url);
		http
			.get({ hostname: u.hostname, port: u.port, path: u.pathname, headers: host ? { Host: host } : {} }, (res) => {
				let body = "";
				res.on("data", (c) => (body += c));
				res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"], body }));
			})
			.on("error", reject);
	});

(async () => {
	const sample = [
		"<!DOCTYPE html>",
		"<html>",
		"<head><title>Plans <b>x</b></title>",
		'<style>p > a { color: red } /* <div> */</style>',
		"</head>",
		"<body>",
		'<h1 class="top">Plans</h1>',
		"<!-- <p>not a tag</p> -->",
		'<div data-x="a > b">',
		"  <p>Plan A",
		"  costs $10</p>",
		"</div>",
		"<script>if (1 < 2) document.title = '<p>';</script>",
		"</body>",
		"</html>",
	].join("\n");
	const { html, lines } = annotate(sample);
	check("each element is marked with the line it starts on", lines, [6, 7, 9, 10]);
	check("a tag's mark goes after its name, its attributes kept", html.includes('<h1 data-source-line="7" class="top">'), true);
	check("a > inside a quoted attribute doesn't end the tag", html.includes('<div data-source-line="9" data-x="a > b">'), true);
	check("nothing in a comment, a title, a style or a script is marked", [html.includes("<!-- <p>not a tag</p> -->"), html.includes("<title>Plans <b>x</b></title>"), html.includes("/* <div> */"), html.includes("document.title = '<p>'")], [true, true, true, true]);
	check("the html, head and script tags themselves aren't marked", /<(html|head|script|style|title) data-source-line/.test(html), false);
	check("the frame's script loads just before </body>", html.includes('<script src="__review-frame.js" data-review-frame></script></body>'), true);
	check("a file with no </body> gets it at the end", annotate("<p>one</p>").html.endsWith('<script src="__review-frame.js" data-review-frame></script>'), true);
	check("an element already marked is left as it is", annotate('<p data-source-line="40">x</p>', { helper: false }).html, '<p data-source-line="40">x</p>');

	const rows = htmlRows(sample);
	check(
		"the rows run from each line an element starts on to the line before the next, the first from line 1",
		rows.map((r) => [r.after.start, r.after.end]),
		[[1, 5], [6, 6], [7, 8], [9, 9], [10, 15]],
	);
	check("every row is the same on both sides and draws nothing itself", rows.every((r) => r.kind === "same" && r.inline === ""), true);
	check("a file with no element is one row", htmlRows("just text\nmore").map((r) => [r.after.start, r.after.end]), [[1, 2]]);

	const page = pageHtml({ css: (n) => n, title: "plans.html", rows, frame: { url: "http://127.0.0.1:4100/abc/plans.html", origin: "http://127.0.0.1:4100" } });
	check("the page draws the file in a frame from the server", page.includes('<iframe id="frame" src="http://127.0.0.1:4100/abc/plans.html"'), true);
	check("the frame may run scripts but not move the page it's in", /sandbox="[^"]*allow-scripts[^"]*"/.test(page) && !/allow-top-navigation/.test(page), true);
	check("the page may load a frame from the server and nowhere else", /frame-src http:\/\/127\.0\.0\.1:4100;/.test(page) || /frame-src http:\/\/127\.0\.0\.1:4100"/.test(page), true);
	check("each row is a place in the column, at its first line", (page.match(/<div class="part same" data-row="\d+" data-side="inline" data-comment-side="right" data-line="\d+">/g) || []).length, rows.length);
	check("the column's rows carry no + of their own, the frame's + does", [(page.match(/(?<!id="frame-add" )class="add"/g) || []).length, /id="frame-add" class="add"/.test(page)], [0, true]);
	check("the page is one column wide, laid out for the frame", /<body class="vscode-body inline single html-page"/.test(page), true);
	check("a Markdown page gets no frame", /<iframe|frame-src/.test(pageHtml({ css: (n) => n, title: "a.md", rows: [] })), false);

	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "html-page-"));
	fs.mkdirSync(path.join(dir, "site", "css"), { recursive: true });
	fs.writeFileSync(path.join(dir, "site", "css", "plain.css"), "p { margin: 0 }");
	fs.writeFileSync(path.join(dir, "site", "plans.html"), "<p>on disk</p>");
	fs.writeFileSync(path.join(dir, "site", "other.html"), "<p>other</p>");
	fs.writeFileSync(path.join(os.tmpdir(), "outside-html-page.txt"), "secret");
	const server = new FrameServer();
	let text = "<body>\n<p>as the page has it</p>\n</body>";
	const entry = await server.serve({ root: dir, file: path.join(dir, "site", "plans.html"), text: () => text });
	check("the address is on this computer, under a secret part, then the file's path", /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/site\/plans\.html$/.test(entry.url), true);
	const file = await get(entry.url);
	check("the file is served as the page holds it, marked, with the frame's script", [file.status, file.type, file.body], [200, "text/html; charset=utf-8", '<body data-source-line="1">\n<p data-source-line="2">as the page has it</p>\n<script src="__review-frame.js" data-review-frame></script></body>']);
	text = "<p>changed</p>";
	check("and as it is after the page changes it", (await get(entry.url)).body.startsWith('<p data-source-line="1">changed</p>'), true);
	check("its folder's files are served from disk", (await get(entry.url.replace("plans.html", "css/plain.css"))).body, "p { margin: 0 }");
	check("another HTML file there is marked too", (await get(entry.url.replace("plans.html", "other.html"))).body.startsWith('<p data-source-line="1">other</p>'), true);
	check("the frame's script is served beside the file", (await get(entry.url.replace("plans.html", "__review-frame.js"))).body, FRAME_HELPER);
	const outside = entry.url.replace(/\/site\/plans\.html$/, "/..%2F..%2Foutside-html-page.txt");
	check("nothing outside the folder is served", (await get(outside)).status, 403);
	check("a wrong secret part gets nothing", (await get(entry.url.replace(/\/[0-9a-f]{32}\//, "/0123/"))).status, 404);
	check("a request naming another host gets nothing, so no other site can reach it", (await get(entry.url, "example.test")).status, 403);
	const second = await server.serve({ root: dir, file: path.join(dir, "site", "other.html"), text: () => "<p>two</p>" });
	check("a second page shares the server, with its own secret part", [new URL(second.url).port, second.url === entry.url], [new URL(entry.url).port, false]);
	entry.dispose();
	check("the server stays while a page still uses it", (await get(second.url)).status, 200);
	second.dispose();
	check("and closes once the last page lets it go", server.server, undefined);
	fs.rmSync(dir, { recursive: true, force: true });
	fs.rmSync(path.join(os.tmpdir(), "outside-html-page.txt"), { force: true });

	check.done();
})();
