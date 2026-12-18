// A file's bytes as text, as VS Code reads the worktree's copy: UTF-16 by
// its byte order mark, and UTF-8 otherwise, its mark left out
function textOf(bytes) {
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.subarray(3).toString("utf8");
	return bytes.toString("utf8");
}

module.exports = { textOf };
