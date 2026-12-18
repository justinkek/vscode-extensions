const { checker } = require("../../test-support/fake-vscode");
const { newIssueUrl } = require("../comment-links");

const check = checker();
const url = "https://github.com/owner/repo/pull/7#discussion_r1";
const made = newIssueUrl({ url, body: "First line\n\nSecond", author: "sam" });
check("Reference in new issue opens a new issue on the comment's own repository", made.split("?")[0], "https://github.com/owner/repo/issues/new");
check(
	"its body quotes the comment, then says who posted it and where, as GitHub's does",
	decodeURIComponent(made.split("?body=")[1]),
	"> First line\n>\n> Second\n\n_Originally posted by @sam in https://github.com/owner/repo/pull/7#discussion_r1_",
);
check("a comment with no link on GitHub gives no address", newIssueUrl({ body: "hi", author: "sam" }), "");
check.done();
