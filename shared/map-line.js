// Following a line between two versions of a file, with no VS Code in it,
// so markdown-diff's comment placing can use it too

// A stretch of lines bigger than this many line pairs is split at the lines
// found once on each side before it is diffed
const MAX_PAIRS = 4_000_000;

// The longest run of anchors, [lineA, lineB] sorted by lineA, whose lineB
// rises too
function risingRun(anchors) {
	const tails = [];
	const before = new Array(anchors.length);
	anchors.forEach(([, lineB], index) => {
		let low = 0;
		let high = tails.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (anchors[tails[middle]][1] < lineB) low = middle + 1;
			else high = middle;
		}
		before[index] = low ? tails[low - 1] : -1;
		tails[low] = index;
	});
	const run = [];
	for (let index = tails.length ? tails.at(-1) : -1; index >= 0; index = before[index]) run.push(anchors[index]);
	return run.reverse();
}

// The lines found once in lines[low, high), each with its index
function linesOnce(lines, low, high) {
	const seen = new Map();
	for (let i = low; i < high; i++) seen.set(lines[i], seen.has(lines[i]) ? -1 : i);
	return seen;
}

// pairs[j] set to i + 1 for each b[j] kept as a[i], within a[aLow, aHigh)
// and b[bLow, bHigh). Lines found once on each side split a stretch too big
// to diff; a stretch with none is left unpaired
function pairStretch(a, b, aLow, aHigh, bLow, bHigh, pairs) {
	while (aLow < aHigh && bLow < bHigh && a[aLow] === b[bLow]) pairs[bLow++] = ++aLow;
	while (aHigh > aLow && bHigh > bLow && a[aHigh - 1] === b[bHigh - 1]) pairs[--bHigh] = aHigh--;
	const n = aHigh - aLow;
	const m = bHigh - bLow;
	if (!n || !m) return;
	if (n * m <= MAX_PAIRS) {
		// lengths[i * (m + 1) + j]: the longest run of kept lines from
		// a[aLow + i] and b[bLow + j] onwards
		const lengths = new Int32Array((n + 1) * (m + 1));
		for (let i = n - 1; i >= 0; i--)
			for (let j = m - 1; j >= 0; j--)
				lengths[i * (m + 1) + j] =
					a[aLow + i] === b[bLow + j]
						? lengths[(i + 1) * (m + 1) + j + 1] + 1
						: Math.max(lengths[(i + 1) * (m + 1) + j], lengths[i * (m + 1) + j + 1]);
		for (let i = 0, j = 0; i < n && j < m; ) {
			if (a[aLow + i] === b[bLow + j]) {
				pairs[bLow + j] = aLow + i + 1;
				i++, j++;
			} else if (lengths[(i + 1) * (m + 1) + j] >= lengths[i * (m + 1) + j + 1]) i++;
			else j++;
		}
		return;
	}
	const onceA = linesOnce(a, aLow, aHigh);
	const onceB = linesOnce(b, bLow, bHigh);
	const anchors = [];
	for (const [text, lineA] of onceA) {
		const lineB = onceB.get(text);
		if (lineA >= 0 && lineB !== undefined && lineB >= 0) anchors.push([lineA, lineB]);
	}
	anchors.sort((x, y) => x[0] - y[0]);
	const run = risingRun(anchors);
	if (!run.length) return;
	let fromA = aLow;
	let fromB = bLow;
	for (const [lineA, lineB] of run) {
		pairStretch(a, b, fromA, lineA, fromB, lineB, pairs);
		pairs[lineB] = lineA + 1;
		fromA = lineA + 1;
		fromB = lineB + 1;
	}
	pairStretch(a, b, fromA, aHigh, fromB, bHigh, pairs);
}


// Each line of b, by its 0-based index, paired with the 1-based line of a a
// line diff keeps it as, or 0 for a line b added or changed, or one in a
// stretch too big to diff with no line found once on each side
function pairLines(a, b) {
	const pairs = new Array(b.length).fill(0);
	pairStretch(a, b, 0, a.length, 0, b.length, pairs);
	return pairs;
}

// The line in `to` holding what `line` held in `from`: lines both texts keep
// are paired by a line diff, and any other line keeps its distance from the
// last kept line above it
function mapLine(from, to, line) {
	const a = from.split("\n");
	const b = to.split("\n");
	const last = b.length - 1;
	const clamp = (n) => Math.max(0, Math.min(n, last));
	// A line found once in each text is the same code, even when it moved
	const text = a[line];
	if (text && text.trim() && a.indexOf(text) === a.lastIndexOf(text)) {
		const at = b.indexOf(text);
		if (at >= 0 && at === b.lastIndexOf(text)) return at;
	}
	let above = [-1, -1];
	const pairs = pairLines(a, b);
	for (let j = 0; j < pairs.length; j++) {
		const i = pairs[j] - 1;
		if (i < 0) continue;
		if (i === line) return j;
		if (i > line) break;
		above = [i, j];
	}
	return clamp(above[1] + line - above[0]);
}

module.exports = { mapLine, pairLines };
