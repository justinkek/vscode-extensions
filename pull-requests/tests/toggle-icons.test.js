// The Files view's on and off buttons: each pair shows one shape, grey while
// the setting is off and blue while it's on, and its tooltip ends "(off)" or
// "(on)". The filters that were buttons of their own are in the funnel.
const fs = require("fs");
const path = require("path");
const { checker } = require("../../test-support/fake-vscode");

const check = checker();
const root = path.join(__dirname, "..");
const { commands, menus } = require("../package.json").contributes;
const byId = Object.fromEntries(commands.map((c) => [c.command, c]));
const GREY = { light: "#424242", dark: "#C5C5C5" };
const BLUE = { light: "#005FB8", dark: "#3794FF" };
const PAIRS = [["pullRequests.filterFiles", "pullRequests.filterFilesOn"]];
const shape = (svg) => svg.replace(/#[0-9A-Fa-f]{6}/g, "");
const read = (icon, theme) => (typeof icon === "object" && fs.existsSync(path.join(root, icon[theme])) ? fs.readFileSync(path.join(root, icon[theme]), "utf8") : "");

for (const [off, on] of PAIRS) {
	const offIcon = byId[off].icon;
	const onIcon = byId[on].icon;
	for (const theme of ["light", "dark"]) {
		const offSvg = read(offIcon, theme);
		const onSvg = read(onIcon, theme);
		check(
			`${off} and ${on} draw the same shape in the ${theme} theme, grey while off and blue while on`,
			[!!offSvg && shape(offSvg) === shape(onSvg), offSvg.includes(GREY[theme]), onSvg.includes(BLUE[theme])],
			[true, true, true],
		);
	}
	check(`${off}'s tooltip ends "(off)" and ${on}'s "(on)", the same words before it`, [byId[off].title.endsWith(" (off)"), byId[on].title.endsWith(" (on)"), byId[off].title.replace(" (off)", "") === byId[on].title.replace(" (on)", "")], [true, true, true]);
	const shown = menus["view/title"].filter((m) => m.command === off || m.command === on);
	check(`${off} and ${on} take the same place in the Files view's title bar`, new Set(shown.map((m) => m.group)).size, 1);
}

{
	// Every button in the Files view's title bar with an off and an on form
	// says which it is in the same words
	const files = menus["view/title"].filter((m) => m.when.startsWith("view == pullRequests.files") && /^navigation/.test(m.group));
	const titles = files.map((m) => byId[m.command].title).filter((t) => /\((now|on|off)\b/.test(t));
	check("every on/off title in the Files view's title bar ends (on) or (off)", titles.filter((t) => !/ \((on|off)\)$/.test(t)), []);
	check(
		"Not Yet Viewed and Has Comments have no buttons of their own, as the funnel holds them",
		files.map((m) => m.command).filter((c) => /hideViewed|showViewed|onlyCommented|allFiles|sinceLastViewed|allChanges/.test(c)),
		[],
	);
	check("the range icon, which Markdown Diff draws its eye from, is diff-multiple with an eye in its bottom-right corner", /M8\.5 12\.5c/.test(read(byId["pullRequests.pickCommitRange"].icon, "light")), true);
	check(
		"Show Changes From has no button in the Files title bar, as its choices are rows of their own view",
		files.map((m) => m.command).filter((c) => /pickCommitRange/.test(c)),
		[],
	);
	const used = new Set(commands.flatMap((c) => (typeof c.icon === "object" ? [c.icon.light, c.icon.dark] : [])).map((p) => path.basename(p)));
	check("no toggle icon is left that no button uses", fs.readdirSync(path.join(root, "media")).filter((f) => f.startsWith("toggle-") && !used.has(f)), []);
}

check.done();
