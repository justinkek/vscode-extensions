"use strict";

function quoted(body) {
	return String(body || "")
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((line) => (line ? `> ${line}` : ">"))
		.join("\n");
}

function newIssueUrl({ url, body, author } = {}) {
	const repository = String(url || "").match(/^(https:\/\/[^/]+\/[^/]+\/[^/]+)\//);
	if (!repository) return "";
	const text = `${quoted(body)}\n\n_Originally posted by @${author || "ghost"} in ${url}_`;
	return `${repository[1]}/issues/new?body=${encodeURIComponent(text)}`;
}

module.exports = { newIssueUrl, quoted };
