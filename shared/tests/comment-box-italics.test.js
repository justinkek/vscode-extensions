// A comment box colours _ and __ as italic and bold only where GitHub would
// show them so: an underscore inside a word, as in FOO_BAR or snake_case, is
// plain text, while * marks italic and bold anywhere
const { checker } = require("../../test-support/fake-vscode");
const { commentBoxScript } = require("../comment-box");

const check = checker();
// A page stand-in: any property is a function, and calling it gives one too
const page = new Proxy(function () {}, { get: () => page, apply: () => page });
const colourMarkdown = new Function("document", "window", "addEventListener", commentBoxScript("textarea") + "\nreturn colourMarkdown;")(page, page, page);
const marked = (line) => [...colourMarkdown(line).matchAll(/<span class="t-(italic|bold)">(.*?)<\/span>/g)].map((m) => m[1] + " " + m[2]);

check("underscores inside words are not italic", marked("we could name the keys FOO_BAR, BAZ_QUX and so on."), []);
check("snake_case words are not italic", marked("rename snake_case_words and foo_bar_baz"), []);
check("double underscores inside a word are not bold", marked("call foo__bar__baz here"), []);
check("an underscore pair around words is italic", marked("an _real italic_ word"), ["italic _real italic_"]);
check("a one-letter italic with underscores is italic", marked("x _a_ y"), ["italic _a_"]);
check("a double underscore pair around words is bold", marked("a __strong__ word"), ["bold __strong__"]);
check("asterisks are italic even inside a word", marked("a *star* and un*frigging*believable"), ["italic *star*", "italic *frigging*"]);
check("double asterisks are bold", marked("a **bold** word"), ["bold **bold**"]);
check("an underscore pair with a space before the closing one is not italic", marked("a _b _c"), []);
check.done();
