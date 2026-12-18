// Runs the paste command against a stand-in for VS Code and for osascript,
// which reports the clipboard's files and whether it holds a picture.
const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeVscode, fakeContext, load, checker } = require("../../test-support/fake-vscode");

const check = checker();
const home = fs.mkdtempSync(path.join(os.tmpdir(), "terminal-paste-home-"));
process.env.HOME = home;
const root = path.join(home, ".local", "state", "terminal-paste");

// Pastes once with this clipboard; returns what reached the terminal and the
// commands run.
async function paste({ text = "", files = [], image = false, osascriptFails = false, terminal = true, settings = {} }) {
	const fake = fakeVscode({ settings });
	fake.clipboardText = text;
	const sent = [];
	const asked = [];
	if (terminal) fake.vscode.window.activeTerminal = { sendText: (data, newline) => sent.push([data, newline]) };
	const execFile = (file, args, done) => {
		asked.push([file, ...args.slice(0, 3)]);
		done(osascriptFails ? new Error("osascript failed") : null, JSON.stringify({ files, image }) + "\n");
	};
	const ext = load(path.join(__dirname, ".."), fake.vscode, { child_process: { ...childProcess, execFile } });
	const context = fakeContext();
	ext.activate(context);
	await fake.run("terminalImagePaste.paste");
	return {
		sent,
		executed: fake.executed,
		asked,
		registered: fake.registered(),
		subscriptions: context.subscriptions.length,
	};
}

(async () => {
	const image = await paste({ image: true });
	check("registers the paste command", image.registered, ["terminalImagePaste.paste"]);
	check("the command is a subscription, so it goes when the extension does", image.subscriptions, 1);
	check("an image-only clipboard sends Ctrl+V with no newline", image.sent, [["\u0016", false]]);
	check("and skips VS Code's own paste", image.executed, []);
	check("the clipboard is read with JavaScript for Automation", image.asked, [["osascript", "-l", "JavaScript", "-e"]]);

	const text = await paste({ text: "hello", image: true });
	check("text on the clipboard pastes as usual, even beside an image", text.executed, ["workbench.action.terminal.paste"]);
	check("and sends nothing itself", text.sent, []);

	const nothing = await paste({});
	check("an empty clipboard without an image pastes as usual", [nothing.sent, nothing.executed], [[], ["workbench.action.terminal.paste"]]);

	const failed = await paste({ image: true, osascriptFails: true });
	check("osascript failing pastes as usual", [failed.sent, failed.executed], [[], ["workbench.action.terminal.paste"]]);

	const platform = Object.getOwnPropertyDescriptor(process, "platform");
	Object.defineProperty(process, "platform", { value: "linux" });
	let elsewhere;
	try {
		elsewhere = await paste({ image: true, files: ["/tmp/a.png"] });
	} finally {
		Object.defineProperty(process, "platform", platform);
	}
	check("off macOS it runs no osascript and pastes as usual", [elsewhere.asked, elsewhere.sent, elsewhere.executed], [[], [], ["workbench.action.terminal.paste"]]);
	const { keybindings } = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).contributes;
	check("and Cmd+V is bound only on macOS, so another platform's own paste key stays", keybindings.map((k) => [k.key, k.when]), [["cmd+v", "terminalFocus && isMac"]]);

	const noTerminal = await paste({ image: true, terminal: false });
	check("with no terminal open it pastes as usual", [noTerminal.asked, noTerminal.executed], [[], ["workbench.action.terminal.paste"]]);

	// Files copied in Finder: the clipboard also holds their names as text and
	// an icon picture, and neither is what reaches the terminal
	const source = fs.mkdtempSync(path.join(os.tmpdir(), "terminal-paste-source-"));
	const report = path.join(source, "Quarterly report.pdf");
	const notes = path.join(source, "notes.txt");
	fs.writeFileSync(report, "report");
	fs.writeFileSync(notes, "notes");
	fs.mkdirSync(path.join(source, "other"));
	const sameName = path.join(source, "other", "notes.txt");
	fs.writeFileSync(sameName, "other notes");

	const copied = await paste({ text: "Quarterly report.pdf", files: [report, notes, sameName], image: true });
	check("copied files skip VS Code's own paste", copied.executed, []);
	check("and type one line with no newline", [copied.sent.length, copied.sent[0] && copied.sent[0][1]], [1, false]);
	const typed = copied.sent[0][0];
	const folders = () => fs.readdirSync(root).filter((name) => name !== "kept.json");
	const [dir] = folders();
	const kept = path.join(root, dir);
	check("each copied file is copied into one new folder under the paste folder", folders().length, 1);
	check(
		"and the paths of the copies are typed, quoted where they need it, with a space after",
		typed,
		`'${path.join(kept, "Quarterly report.pdf")}' ${path.join(kept, "notes.txt")} ${path.join(kept, "2", "notes.txt")} `,
	);
	check(
		"the copies hold the files' contents, a second file of one name in a numbered folder",
		[path.join(kept, "Quarterly report.pdf"), path.join(kept, "notes.txt"), path.join(kept, "2", "notes.txt")].map((f) => fs.readFileSync(f, "utf8")),
		["report", "notes", "other notes"],
	);

	const folder = path.join(source, "drafts");
	fs.mkdirSync(folder);
	fs.writeFileSync(path.join(folder, "first.md"), "first");
	const old = path.join(root, "2000-01-01T00-00-00-000Z");
	fs.mkdirSync(old);
	fs.utimesSync(old, new Date("2000-01-01"), new Date("2000-01-01"));
	const copiedFolder = await paste({ files: [folder] });
	const folderTarget = copiedFolder.sent[0][0].trim();
	check("a copied folder is copied whole", fs.readFileSync(path.join(folderTarget, "first.md"), "utf8"), "first");
	check("a paste removes paste folders over a week old", fs.existsSync(old), false);
	check("and keeps newer ones", fs.existsSync(kept), true);

	const moved = await paste({ files: [notes], settings: { "terminalImagePaste.pasteFolder": "~/elsewhere/pastes" } });
	const movedTarget = moved.sent[0] && moved.sent[0][0].trim();
	check(
		"terminalImagePaste.pasteFolder says where the copies are kept",
		[path.dirname(path.dirname(movedTarget || "")), fs.existsSync(movedTarget || "")],
		[path.join(home, "elsewhere", "pastes"), true],
	);

	const missing = await paste({ files: [path.join(source, "gone.txt")] });
	check("a file that can't be copied types nothing", missing.sent, []);

	fs.rmSync(home, { recursive: true, force: true });
	fs.rmSync(source, { recursive: true, force: true });
	check.done();
})();
