// The comments kept for each PDF: added, replied to, resolved and deleted,
// each PDF's apart, and read back by a store made afresh, as after VS Code
// starts again.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");
const { CommentStore } = require("../comments");

const check = checker();
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-comments."));
const store = new CommentStore(path.join(folder, "storage"), "someone");
const A = "/docs/a.pdf";
const B = "/docs/b.pdf";
const box = { x: 0.1, y: 0.1, width: 0.3, height: 0.03 };

check("a PDF with no comments has no threads", store.threads(A), []);
let threads = store.handle(A, { type: "add", page: 2, quote: "the text", box, body: "  first  " });
check("adding a comment starts a thread on its page and text", threads.map((t) => [t.page, t.quote, t.box, t.resolved, t.comments.map((c) => [c.author, c.body])]), [[2, "the text", box, false, [["someone", "first"]]]]);
check("an empty comment adds nothing", store.handle(A, { type: "add", page: 1, quote: "", box, body: "  " }).length, 1);
const id = threads[0].id;
store.handle(A, { type: "reply", id, body: "second" });
store.handle(A, { type: "resolve", id, resolved: true });
store.handle(B, { type: "add", page: 1, quote: "", box: { x: 0.5, y: 0.5, width: 0, height: 0 }, body: "on b" });
const again = new CommentStore(path.join(folder, "storage"), "someone");
check("a store made afresh reads the replies and the resolving back", again.threads(A).map((t) => [t.resolved, t.comments.map((c) => c.body)]), [[true, ["first", "second"]]]);
check("each PDF keeps its own threads", again.threads(B).map((t) => t.comments[0].body), ["on b"]);
again.handle(A, { type: "delete", id });
check("deleting a PDF's last thread leaves the PDF out of the file", Object.keys(JSON.parse(fs.readFileSync(path.join(folder, "storage", "comments.json"), "utf8"))), [B]);
fs.rmSync(folder, { recursive: true, force: true });
check.done();
