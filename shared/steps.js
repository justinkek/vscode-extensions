// The longest common subsequence of two lists, as steps: "same" (in both),
// "removed" (only in a) and "added" (only in b), in order.
// key: what two items are compared by, the items themselves at first
function steps(a, b, key = (x) => x) {
	const n = a.length;
	const m = b.length;
	const ka = a.map(key);
	const kb = b.map(key);
	const longest = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let i = n - 1; i >= 0; i--)
		for (let j = m - 1; j >= 0; j--)
			longest[i][j] = ka[i] === kb[j] ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1]);
	const out = [];
	let i = 0;
	let j = 0;
	while (i < n || j < m) {
		if (i < n && j < m && ka[i] === kb[j]) {
			out.push({ kind: "same", text: a[i], a: i, b: j });
			i++;
			j++;
		} else if (i < n && (j === m || longest[i + 1][j] >= longest[i][j + 1]))
			out.push({ kind: "removed", text: a[i], a: i++ });
		else out.push({ kind: "added", text: b[j], b: j++ });
	}
	return out;
}

module.exports = { steps };
