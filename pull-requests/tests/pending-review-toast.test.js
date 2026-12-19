// Checks the warning a pending review gives: on screen whenever the pull
// request has a pending review, found or started in this window, one at a
// time, with Finish Your Review opening the overview at its review box and
// the warning shown again, until its cross or the review is sent; against a
// stand-in for VS Code.
const path = require("path");
const { fakeVscode, load, settle, checker } = require("../../test-support/fake-vscode");

const check = checker();
const fake = fakeVscode({ folders: ["/repo"] });
load(path.join(__dirname, ".."), fake.vscode);
const { PendingReview } = require("../pending-review");

const warnings = () => fake.messages.filter((m) => m.level === "warning");
const owner = { current: { number: 173 }, dir: "/repo", repo: "owner/repo" };
const context = { subscriptions: [], globalState: { get: () => undefined, update: async () => {} } };
// An answer that never comes, as a warning left on screen
const onScreen = () => new Promise(() => {});

(async () => {
	{
		let pending = 3;
		fake.commandResults["reviewComments.reviewState"] = () => ({ number: 173, pending, comments: [] });
		const opened = [];
		fake.commandResults["pullRequests.openOverview"] = (arg) => opened.push(arg);
		const review = new PendingReview(context, owner);
		fake.answers.push("Finish Your Review");
		await review.update();
		await settle();
		check("a pending review found by the window warns, naming its pull request and no count, with Finish Your Review", warnings()[0] && [warnings()[0].text, warnings()[0].items], ["You have a pending review on #173", ["Finish Your Review"]]);
		check("Finish Your Review opens the overview at its review box", opened, [{ number: 173, reviewBox: true }]);
		check("and the warning, closed by the click, shows again at once", warnings().length, 2);
		pending = 4;
		await review.update();
		await review.update();
		await settle();
		check("its cross hides it: asking again, even with more comments, doesn't warn again", warnings().length, 2);
		pending = 0;
		await review.update();
		pending = 1;
		fake.answers.push(onScreen);
		await review.update();
		await settle();
		check("once that review is sent, the next one warns again", warnings().map((m) => m.text).slice(2), ["You have a pending review on #173"]);
	}
	{
		fake.messages.length = 0;
		let pending = 2;
		fake.commandResults["reviewComments.reviewState"] = () => ({ number: 176, pending, comments: [] });
		const opened = [];
		fake.commandResults["pullRequests.openOverview"] = (arg) => opened.push(arg);
		const review = new PendingReview(context, { ...owner, current: { number: 176 } });
		let answer;
		fake.answers.push(() => new Promise((resolve) => (answer = resolve)));
		await review.update();
		await settle();
		pending = 0;
		await review.update();
		answer("Finish Your Review");
		await settle();
		check("once the review is sent, Finish Your Review on a warning still showing opens nothing and doesn't show it again", [opened.length, warnings().length], [0, 1]);
	}
	{
		fake.messages.length = 0;
		let pending = 0;
		fake.commandResults["reviewComments.reviewState"] = () => ({ number: 174, pending, comments: [] });
		const review = new PendingReview(context, { ...owner, current: { number: 174 } });
		await review.update();
		await settle();
		check("with no pending review there's no warning", warnings().length, 0);
		pending = 1;
		fake.answers.push(onScreen);
		await review.update();
		await settle();
		check("the first comment of a review started in this window warns", warnings().map((m) => m.text), ["You have a pending review on #174"]);
		pending = 2;
		await review.update();
		await review.update();
		await settle();
		check("and more comments, or asking again, while it's on screen don't add a second warning", warnings().length, 1);
		check("its text carries no count, so it never shows an old one", require("../pending-review").warningText(174), "You have a pending review on #174");
	}
	{
		fake.messages.length = 0;
		let state;
		fake.commandResults["reviewComments.reviewState"] = () => state;
		const review = new PendingReview(context, { ...owner, current: { number: 175 } });
		await review.update();
		state = { number: 175, pending: 1, comments: [] };
		fake.answers.push(onScreen);
		await review.update();
		await settle();
		check("an answer Markdown Diff couldn't give doesn't stop the warning once one comes", warnings().map((m) => m.text), ["You have a pending review on #175"]);
	}
	{
		fake.messages.length = 0;
		const switching = { ...owner, current: { number: 180 } };
		fake.commandResults["reviewComments.reviewState"] = () => ({ number: switching.current.number, pending: switching.current.number === 181 ? 2 : 0, comments: [] });
		const review = new PendingReview(context, switching);
		await review.update();
		switching.current = { number: 181 };
		fake.answers.push(onScreen);
		await review.update();
		await settle();
		check("switching to a pull request with a pending review warns for it", warnings().map((m) => m.text), ["You have a pending review on #181"]);
	}
	{
		fake.messages.length = 0;
		fake.commandResults["reviewComments.reviewState"] = () => ({ number: 190, pending: 2, comments: [] });
		const listening = { subscriptions: [], globalState: context.globalState };
		const review = new PendingReview(listening, { ...owner, current: { number: 190 } });
		let now = 1000;
		review.clock = () => now;
		review.listen();
		fake.answers.push(onScreen);
		await review.update();
		await settle();
		const doc = (name) => ({ document: { uri: fake.vscode.Uri.file(`/repo/${name}`) } });
		now += 5000;
		fake.fireWindowState({ focused: true });
		fake.fireActiveEditor(doc("a.md"));
		await settle();
		check("within 12 s of showing, coming back to the window or opening a file adds no second warning", warnings().length, 1);
		now += 8000;
		fake.answers.push(onScreen);
		fake.fireWindowState({ focused: true });
		await settle();
		check("once VS Code has moved it into its list after 12 s, coming back to the window shows it again", warnings().length, 2);
		now += 13000;
		fake.answers.push(onScreen);
		fake.fireActiveEditor(doc("b.md"));
		fake.fireActiveEditor(doc("b.md"));
		fake.fireWindowState({ focused: false });
		await settle();
		check("and so does opening another file, once per file opened, and not on leaving the window", warnings().length, 3);
		now += 13000;
		fake.answers.push(undefined);
		fake.fireActiveEditor(doc("c.md"));
		await settle();
		now += 13000;
		fake.fireWindowState({ focused: true });
		fake.fireActiveEditor(doc("d.md"));
		await settle();
		check("after its cross, neither shows it again", warnings().length, 4);
	}
	{
		fake.messages.length = 0;
		fake.commandResults["reviewComments.reviewState"] = () => ({ number: 192, pending: 10, comments: [] });
		const review = new PendingReview({ subscriptions: [], globalState: context.globalState }, { ...owner, current: { number: 192 } });
		let now = 1000;
		review.clock = () => now;
		review.listen();
		const shown = [];
		const held = () => new Promise((resolve) => shown.push(resolve));
		fake.answers.push(held);
		await review.update();
		await settle();
		now += 13000;
		fake.answers.push(held);
		fake.fireWindowState({ focused: true });
		await settle();
		// VS Code closes a notification with the same text when the same one is
		// shown again, and its answer comes back empty as a cross's does
		shown[0](undefined);
		await settle();
		now += 13000;
		fake.answers.push(held);
		fake.fireActiveEditor({ document: { uri: fake.vscode.Uri.file("/repo/gradle.properties") } });
		await settle();
		check("the earlier warning VS Code closes when the same one shows again doesn't count as its cross", warnings().length, 3);
	}
	{
		fake.statusBarItems.length = 0;
		let pending = 1;
		fake.commandResults["reviewComments.reviewState"] = () => ({ number: 191, pending, comments: [] });
		const review = new PendingReview({ subscriptions: [], globalState: context.globalState }, { ...owner, current: { number: 191 } });
		review.status = fake.vscode.window.createStatusBarItem("pullRequests.pendingReviewStatus");
		fake.answers.push(onScreen);
		await review.update();
		await settle();
		const item = fake.statusBarItems[0];
		check("while a review is pending, the status bar item has VS Code's warning colours", [item.visible, item.backgroundColor && item.backgroundColor.id, item.color && item.color.id], [true, "statusBarItem.warningBackground", "statusBarItem.warningForeground"]);
		pending = 0;
		await review.update();
		check("and none once it's sent", [item.visible, item.backgroundColor, item.color], [false, undefined, undefined]);
	}
	check.done();
})();
