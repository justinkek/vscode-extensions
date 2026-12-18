// Where an export is saved: Downloads, under a name nothing else has, or where
// the save dialog says
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

// What the temporary folders, and a copy on its way into Downloads, are named
const WORK = "save-export-";
const PART = ".save-export-";
const OLD_MS = 24 * 60 * 60 * 1000;

// The Downloads folder, when it's a folder this user can write to
function downloadsFolder(home = os.homedir()) {
	const folder = path.join(home, "Downloads");
	try {
		if (!fs.statSync(folder).isDirectory()) return undefined;
		fs.accessSync(folder, fs.constants.W_OK);
		return folder;
	} catch {
		return undefined;
	}
}

// A copy that never goes over a file already there, and leaves none of itself
// when it fails
function copyNew(from, to) {
	try {
		fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
	} catch (error) {
		if (error.code !== "EEXIST") fs.rmSync(to, { force: true });
		throw error;
	}
}

// Calls put(file) with name in folder, numbered as a browser numbers a
// download whose name is taken - name, then "name (1)", "name (2)"... - until
// one isn't there yet
function firstFree(folder, name, put) {
	const extension = path.extname(name);
	const stem = name.slice(0, name.length - extension.length);
	for (let n = 0; ; n++) {
		const candidate = path.join(folder, n ? `${stem} (${n})${extension}` : name);
		try {
			put(candidate);
			return candidate;
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
		}
	}
}

// Puts the finished file at made in folder under a name nothing else has. A
// link takes the name with the whole file in one step. A folder on another
// disk can't be linked to, so the file is first copied to a hidden name in it;
// a disk without links gets a copy under the name itself.
function placeIn(folder, name, made) {
	try {
		return firstFree(folder, name, (to) => fs.linkSync(made, to));
	} catch {}
	const part = path.join(folder, PART + crypto.randomUUID());
	try {
		copyNew(made, part);
		return firstFree(folder, name, (to) => fs.linkSync(part, to));
	} catch {
		return firstFree(folder, name, (to) => copyNew(made, to));
	} finally {
		fs.rmSync(part, { force: true });
	}
}

// What an export stopped partway, by a window reload, left over a day ago
function removeOld(folder, prefixes) {
	let names = [];
	try {
		names = fs.readdirSync(folder);
	} catch {}
	for (const name of names) {
		if (!prefixes.some((prefix) => name.startsWith(prefix))) continue;
		const left = path.join(folder, name);
		try {
			if (Date.now() - fs.lstatSync(left).mtimeMs > OLD_MS) fs.rmSync(left, { recursive: true, force: true });
		} catch {}
	}
}

// Writes an export with write(path) to a temporary folder, and once it's whole
// puts it in Downloads under a name nothing else has, or where the save dialog
// says when Downloads can't be written, then offers to open it, unless
// kind.open is false, or show it in Finder. A name's leading dots are left
// off, as Finder hides a file that starts with one.
async function saveExport(vscode, { kind, name: given, folder }, write) {
	const name = given.replace(/^\.+/, "");
	const ask = () => vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(folder, name)), filters: kind.filters, title: kind.title });
	const downloads = downloadsFolder();
	removeOld(os.tmpdir(), [WORK, "markdown-export-"]);
	if (downloads) removeOld(downloads, [PART]);
	let target;
	let placed;
	if (!downloads) {
		target = await ask();
		if (!target) return undefined;
	}
	let work;
	try {
		work = fs.mkdtempSync(path.join(os.tmpdir(), WORK));
		const made = path.join(work, `export${path.extname(name)}`);
		await write(made);
		if (downloads) {
			try {
				placed = placeIn(downloads, name, made);
				target = vscode.Uri.file(placed);
			} catch {
				target = await ask();
				if (!target) return undefined;
			}
		}
		if (!placed) fs.copyFileSync(made, target.fsPath);
	} catch (error) {
		return vscode.window.showErrorMessage(`${kind.title} failed: ${error.message}`);
	} finally {
		if (work) fs.rmSync(work, { recursive: true, force: true });
	}
	const where = placed ? "Downloads" : path.basename(path.dirname(target.fsPath));
	const choice = await vscode.window.showInformationMessage(`Saved ${path.basename(target.fsPath)} to ${where}`, ...(kind.open === false ? [] : ["Open"]), "Show in Finder");
	if (choice === "Open") await vscode.env.openExternal(target);
	else if (choice === "Show in Finder") await vscode.commands.executeCommand("revealFileInOS", target);
	return target;
}

module.exports = { saveExport };
