// What a pull request changes of each file beside its lines: its permissions,
// and whether it is a file, a symlink or a submodule, from git's raw diff,
// with no VS Code in it. GitHub's API gives a file whose permissions alone
// change no changed lines, which is also what it gives one too big to count.

// git diff --raw -z --no-abbrev, as each file's
// { oldMode, newMode, oldBlob, newBlob, status, old }
function rawEntries(out) {
	const parts = String(out || "").split("\0");
	const entries = new Map();
	for (let i = 0; i + 1 < parts.length; ) {
		const head = parts[i].match(/^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])/);
		if (!head) {
			i++;
			continue;
		}
		const [, oldMode, newMode, oldBlob, newBlob, status] = head;
		const moved = status === "R" || status === "C";
		const old = moved ? parts[i + 1] : undefined;
		const file = parts[i + (moved ? 2 : 1)];
		if (file) entries.set(file, { oldMode, newMode, oldBlob, newBlob, status, ...(old ? { old } : {}) });
		i += moved ? 3 : 2;
	}
	return entries;
}

const onBothSides = (entry) => !!entry && !!entry.oldMode && !/^0+$/.test(entry.oldMode) && !/^0+$/.test(entry.newMode);
// Whether its content is the same on both sides
const sameContent = (entry) => onBothSides(entry) && entry.oldBlob === entry.newBlob;

const KINDS = { 120: "a symlink", 160: "a submodule" };
const kindOf = (mode) => KINDS[mode.slice(0, 3)] || "a file";

// A mode as `ls -l` prints it
const LISTED = { 100644: "-rw-r--r--", 100755: "-rwxr-xr-x", 120000: "lrwxr-xr-x", 160000: "drwxr-xr-x" };
const listed = (mode) => LISTED[mode] || mode;

// What a mode change did, in words: { text, modes }; nothing when the modes
// are the same
function modeChange(entry) {
	if (!onBothSides(entry) || entry.oldMode === entry.newMode) return undefined;
	const { oldMode, newMode } = entry;
	const modes = `${listed(oldMode)} → ${listed(newMode)}`;
	const [was, now] = [kindOf(oldMode), kindOf(newMode)];
	if (was !== now) return { text: `now ${now}, was ${was}`, modes, kind: true };
	return { text: newMode === "100755" ? "made executable" : oldMode === "100755" ? "no longer executable" : "permissions changed", modes };
}

// The mode change of a file that changes nothing else, though it may have
// been moved
const modeOnly = (entry) => (sameContent(entry) ? modeChange(entry) : undefined);

// A file moved with nothing else changed
const movedOnly = (entry) => sameContent(entry) && !!entry.old && !modeChange(entry);

// git's id for a file with nothing in it
const EMPTY = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
// Whether a file added or deleted has nothing in it
const emptyFile = (entry) => !!entry && [entry.oldBlob, entry.newBlob].includes(EMPTY);

// Whether an added file can be run
const addedExecutable = (entry) => !!entry && entry.newMode === "100755" && /^0+$/.test(entry.oldMode);

module.exports = { rawEntries, addedExecutable, emptyFile, onBothSides, sameContent, modeChange, modeOnly, movedOnly };
