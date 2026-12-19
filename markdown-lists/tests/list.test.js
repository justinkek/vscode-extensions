// Checks what Enter types at the end of a Markdown list item, for the editor
// and the page's comment boxes alike, and when a line is in a code block
const { nextListItem, enterInList, inFence, tabInList } = require("../../shared/list");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();

check("a numbered item starts the next number", nextListItem("1. shall we bake pie"), { insert: "\n2. " });
check("and with a bracket", nextListItem("9) text"), { insert: "\n10) " });
check("a - item starts another", nextListItem("- a"), { insert: "\n- " });
check("and a * or + item", [nextListItem("* a"), nextListItem("+ a")], [{ insert: "\n* " }, { insert: "\n+ " }]);
check("its indent and gap stay", nextListItem("   -  nested"), { insert: "\n   -  " });
check(
	"a task item starts an unticked one",
	[nextListItem("- [ ] do"), nextListItem("- [x] done")],
	[{ insert: "\n- [ ] " }, { insert: "\n- [ ] " }],
);
check("and so does a numbered one", nextListItem("1. [X] done"), { insert: "\n2. [ ] " });
check(
	"an empty item ends the list",
	[nextListItem("2. "), nextListItem("- "), nextListItem("  -   ")],
	[{ end: true }, { end: true }, { end: true }],
);
check("and so does an empty task item", [nextListItem("- [ ] "), nextListItem("- [ ]")], [{ end: true }, { end: true }]);
check(
	"a line that isn't an item is plain",
	["text", "1.no gap", "-no gap", "", "#1. heading"].map(nextListItem),
	[undefined, undefined, undefined, undefined, undefined],
);
// The text after Enter at a line and column, with "|" where the cursor goes
function after(text, line, character) {
	const lines = text.split("\n");
	const change = enterInList(lines, line, character);
	if (!change) return undefined;
	const offset = (all, [row, column]) => all.split("\n").slice(0, row).reduce((sum, l) => sum + l.length + 1, 0) + column;
	const result = text.slice(0, offset(text, change.from)) + change.text + text.slice(offset(text, change.to));
	const at = offset(result, change.cursor);
	return result.slice(0, at) + "|" + result.slice(at);
}
check("Enter at the end of a list adds the next number", after("1. a\n2. b", 1, 4), "1. a\n2. b\n3. |");
check("Enter part-way through renumbers the items after it", after("1. a\n2. b\n3. c", 0, 4), "1. a\n2. |\n3. b\n4. c");
check("with the text after the cursor moving to the new item", after("1. ab\n2. c", 0, 4), "1. a\n2. |b\n3. c");
check(
	"passing over nested bullets and blank lines, and keeping their text",
	after("1. a\n   - x\n   - y\n\n2. b\n3. c", 0, 4),
	"1. a\n2. |\n   - x\n   - y\n\n3. b\n4. c",
);
check(
	"and stopping at the first line at that indent that isn't an item",
	after("1. a\n2. b\ntext\n3. c", 0, 4),
	"1. a\n2. |\n3. b\ntext\n3. c",
);
check("an item with the other mark ends the run", after("1. a\n2) b", 0, 4), "1. a\n2. |\n2) b");
check("a nested numbered list renumbers only itself", after("1. a\n   1. x\n   2. y\n2. b", 1, 7), "1. a\n   1. x\n   2. |\n   3. y\n2. b");
check("an empty item part-way through ends the list and renumbers after it", after("1. a\n2. \n3. b\n4. c", 1, 3), "1. a\n|\n2. b\n3. c");
check("an empty item at the end just ends the list", after("1. a\n2. ", 1, 3), "1. a\n|");
check("a bullet list isn't renumbered", after("- a\n- b", 0, 3), "- a\n- |\n- b");
check("a line that isn't an item gives nothing", after("text", 0, 4), undefined);
check("a line under an open fence is in a code block", inFence(["text", "```js", "- a"]), true);
check("and after its close it isn't", inFence(["```", "- a", "```"]), false);
check("a shorter or other fence doesn't close it", [inFence(["````", "```"]), inFence(["```", "~~~"])], [true, true]);
check("tildes fence too", inFence(["~~~"]), true);

// The text after Tab, or Shift+Tab with outdent, on lines start to end
function tabbed(text, start, end, outdent) {
	const change = tabInList(text.split("\n"), start, end, outdent);
	return change && change.lines.join("\n");
}
check("Tab nests a numbered item under the one above, starting at 1", tabbed("1. a\n2. b\n3. c", 1, 1), "1. a\n   1. b\n2. c");
check("a second Tab'd item numbers on from the first", tabbed("1. a\n   1. b\n2. c", 2, 2), "1. a\n   1. b\n   2. c");
check("and lines up under a wider number's text", tabbed("10. a\n11. b", 1, 1), "10. a\n    1. b");
check("a bullet keeps its mark, two spaces in", tabbed("- a\n- b", 1, 1), "- a\n  - b");
check("a selection nests every item it touches", tabbed("1. a\n2. b\n3. c", 1, 2), "1. a\n   1. b\n   2. c");
check("Shift+Tab moves it out, numbered on from its parent", tabbed("1. a\n   1. b\n   2. c", 2, 2, true), "1. a\n   1. b\n2. c");
check("and renumbers the items after it", tabbed("1. a\n   1. b\n   2. c\n2. d", 1, 2, true), "1. a\n2. b\n3. c\n4. d");
check("Shift+Tab on a top-level item changes nothing", tabbed("1. a", 0, 0, true), "1. a");
check("Tab off a list gives nothing, so it moves focus as before", tabbed("text", 0, 0), undefined);
check(
	"the cursor keeps its place in the item's text",
	(() => {
		const change = tabInList(["1. a", "2. bc"], 1, 1);
		return [change.shift(1, 4), change.shift(1, 0), change.from, change.to, change.text];
	})(),
	[7, 0, [1, 0], [1, 5], "   1. bc"],
);
check("Enter on an empty nested item moves it out a level", after("1. a\n   1. b\n   2. \n2. c", 2, 6), "1. a\n   1. b\n2. |\n3. c");
check("and on an empty top-level item still ends the list", after("1. a\n2. ", 1, 3), "1. a\n|");

// Letter lists, as numbered ones
check("a lettered item starts the next letter", [nextListItem("A. removed files"), nextListItem("b) text"), nextListItem("I. one")], [{ insert: "\nB. " }, { insert: "\nc) " }, { insert: "\nJ. " }]);
check("an empty lettered item ends the list", nextListItem("B. "), { end: true });
check("a word ending in a dot is no item", [nextListItem("e.g. this"), nextListItem("Ab. text")], [undefined, undefined]);
check("Enter in a lettered list re-letters the items after it", after("A. a\nB. b\nC. c", 0, 4), "A. a\nB. |\nC. b\nD. c");
check("Enter on an empty lettered item re-letters the rest", after("A. a\nB. \nC. c", 1, 3), "A. a\n|\nB. c");
check("a numbered list after a lettered one keeps its numbers", after("A. a\n1. b", 0, 4), "A. a\nB. |\n1. b");
check("Tab nests a lettered item, starting at its first letter", tabbed("A. a\nB. b\nC. c", 1, 1), "A. a\n   A. b\nB. c");
check("and lower case from a", tabbed("a. x\nb. y", 1, 1), "a. x\n   a. y");
check("Shift+Tab takes it back out, re-lettering both levels", tabbed("A. a\n   A. b\nB. c", 1, 1, true), "A. a\nB. b\nC. c");
check("Enter after the Z item starts a plain line", [after("Y. one\nZ. two", 1, 6), after("y) one\nz) two", 1, 6)], ["Y. one\nZ. two\n|", "y) one\nz) two\n|"]);
check("Enter in a list that would pass Z starts a plain line and re-letters nothing", after("W. w\nX. a\nY. b\nZ. c", 1, 4), "W. w\nX. a\n|\nY. b\nZ. c");
check("Shift+Tab out under a Z item keeps its own letter, never a second Z", tabbed("Y. a\nZ. b\n   A. c", 2, 2, true), "Y. a\nZ. b\nA. c");
check("a lone lettered line that isn't A is no list", [after("I. Introduction", 0, 15), after("Some text\nI. Introduction", 1, 15)], [undefined, undefined]);
check("a lettered item under another one continues", [after("H. one\nI. two", 1, 6), after("a) x\nb) y", 1, 4)], ["H. one\nI. two\nJ. |", "a) x\nb) y\nc) |"]);
check("a list that starts at A or a continues from its first line", [after("A. one", 0, 6), after("a. one", 0, 6), after("A) one", 0, 6), after("a) one", 0, 6)], ["A. one\nB. |", "a. one\nb. |", "A) one\nB) |", "a) one\nb) |"]);
check("a B item under a numbered one is no list", after("1. one\nB. two", 1, 6), undefined);

check.done();
