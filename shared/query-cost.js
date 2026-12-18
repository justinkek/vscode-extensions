// What a GraphQL query costs of GitHub's 5,000 points an hour, worked out
// the way GitHub does: each connection asked for (first: or last:) costs one
// request for every node of the connections around it, and every hundred
// requests is a point, one at the least
function queryCost(query) {
	let requests = 0;
	const stack = [1];
	const text = String(query);
	const pattern = /\(([^()]*)\)\s*\{|\{|\}/g;
	let match;
	while ((match = pattern.exec(text))) {
		if (match[0] === "}") {
			if (stack.length > 1) stack.pop();
			continue;
		}
		const parent = stack[stack.length - 1];
		const size = match[1] !== undefined && match[1].match(/\b(?:first|last):\s*(\d+)/);
		if (size) {
			requests += parent;
			stack.push(parent * Number(size[1]));
		} else stack.push(parent);
	}
	return Math.max(1, Math.round(requests / 100));
}

module.exports = { queryCost };
