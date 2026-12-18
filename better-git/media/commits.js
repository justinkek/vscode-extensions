// The Commits page: draws the rows the extension sends, keeps the
// selection, and posts clicks, drags, buttons, the search and filters back
(function () {
	const vscode = acquireVsCodeApi();
	const list = document.getElementById("list");
	const message = document.getElementById("message");
	// The page in VS Code's floating overlay, which Escape closes
	const overlay = document.body.classList.contains("overlay");
	const icons = {
		copy: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"/><path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"/></svg>',
		code: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m11.28 3.22 4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734L13.94 8l-3.72-3.72a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215Zm-6.56 0a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042L2.06 8l3.72 3.72a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L.47 8.53a.75.75 0 0 1 0-1.06Z"/></svg>',
		commit: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11.93 8.5a4.002 4.002 0 0 1-7.86 0H.75a.75.75 0 0 1 0-1.5h3.32a4.002 4.002 0 0 1 7.86 0h3.32a.75.75 0 0 1 0 1.5Zm-1.43-.75a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z"/></svg>',
		success: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"/></svg>',
		failure: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.749.749 0 0 1 1.275.326.749.749 0 0 1-.215.734L9.06 8l3.22 3.22a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L8 9.06l-3.22 3.22a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z"/></svg>',
		cloud: '<svg class="cloud" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 13A3.5 3.5 0 0 1 4 6.03a4.5 4.5 0 0 1 8.72.7A3 3 0 0 1 12 13Zm0-1.5H12a1.5 1.5 0 0 0 .2-2.99l-.62-.08-.1-.62a3 3 0 0 0-5.87-.33l-.18.66-.69-.02A2 2 0 0 0 4.5 11.5Z"/></svg>',
		pending: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z"/></svg>',
	};
	// Each lane's colour from the theme at full strength: a theme colour that's
	// partly see-through, as some charts colours are, would draw a focused lane
	// pale, and brighter where two of its pieces overlap, so the page drops its
	// see-through part, again whenever the theme changes. A faint lane mixes
	// this full-strength colour into the background, in the page's CSS
	const LANE_COLOURS = ["blue", "green", "orange", "purple", "yellow", "red"];
	const rgbaOf = (text) => {
		const value = String(text || "").trim();
		let m = value.match(/^#([0-9a-f]{3,8})$/i);
		if (m) {
			let hex = m[1];
			if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("");
			if (hex.length !== 6 && hex.length !== 8) return undefined;
			const n = (i) => parseInt(hex.slice(i, i + 2), 16);
			return [n(0), n(2), n(4), hex.length === 8 ? n(6) / 255 : 1];
		}
		m = value.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i);
		if (!m) return undefined;
		const alpha = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
		return [Number(m[1]), Number(m[2]), Number(m[3]), alpha];
	};
	const opaque = ([r, g, b]) => `rgb(${[r, g, b].map(Math.round).join(", ")})`;
	function paintLanes() {
		const root = document.documentElement;
		if (!root || typeof getComputedStyle !== "function") return;
		const vars = getComputedStyle(root);
		// Written only when a colour changes, as writing it changes the style
		// this watches
		LANE_COLOURS.forEach((name, i) => {
			const colour = rgbaOf(vars.getPropertyValue(`--vscode-charts-${name}`));
			const key = `--lane-${i}-solid`;
			const solid = colour ? opaque(colour) : "";
			if (root.style.getPropertyValue(key) === solid) return;
			if (solid) root.style.setProperty(key, solid);
			else root.style.removeProperty(key);
		});
	}
	paintLanes();
	if (typeof MutationObserver === "function") {
		const repaint = new MutationObserver(paintLanes);
		if (document.documentElement) repaint.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
		repaint.observe(document.body, { attributes: true, attributeFilter: ["class"] });
	}
	const moreButton = document.getElementById("more");
	const newerButton = document.getElementById("newer");
	const query = document.getElementById("query");
	const authorButton = document.getElementById("author");
	const authorList = document.getElementById("authors");
	const whenButton = document.getElementById("when");
	const dates = document.getElementById("dates");
	const since = document.getElementById("since");
	const until = document.getElementById("until");
	const clearButton = document.getElementById("clearFilters");
	const byId = (id) => document.getElementById(id);
	const pathButton = byId("pathButton");
	const pathChip = byId("pathChip");
	const pathEdit = byId("pathEdit");
	const paths = byId("paths");
	const pathInput = byId("path");
	const pathMatches = byId("pathMatches");
	// The folder's files and folders for the path search, asked for when the
	// menu opens, and the file open in the editor
	let files;
	let currentFile;
	let active = 0;
	let state = vscode.getState() || {};
	let rows = state.rows || [];
	let statuses = state.statuses || {};
	let github = !!state.github;
	let width = state.width === undefined ? 1 : state.width;
	let filter = state.filter || {};
	let authors = state.authors || [];
	let more = !!state.more;
	// How many newer commits the extension hasn't loaded above the list, and
	// how many older ones below it, once counted
	let newer = Number(state.newer) || 0;
	let older = state.older;
	let loadingNewer = false;
	let loading = false;
	let base = state.base;
	// The pull request whose commits the branch menu can show, by number
	let pull = state.pull;
	let selected = new Set(state.selected || []);
	let anchor = state.anchor;
	let dragging;
	// The list draws at most WINDOW of the commits it has, from the `start`th;
	// Load older and Load newer move that window STEP commits at a time
	const WINDOW = 300;
	const STEP = 100;
	let start = state.start || 0;
	let loadingOlder = false;
	// Whether the overlay has put the keys on a row yet; it does that once, so
	// a redraw after focus drops to the page leaves the list where it is
	let placed = false;
	// The checkout whose HEAD row the page last scrolled into the middle; it
	// does that when it opens and again after each new checkout
	let centred;
	const headSha = () => {
		for (const g of rows) for (const c of g.commits) if ((c.refs || []).some((r) => r.kind === "head")) return c.sha;
		return undefined;
	};

	const save = () => vscode.setState({ rows, statuses, github, width, filter, authors, more, newer, older, base, pull, selected: [...selected], anchor, start, focus });
	const ownOf = (sha) => rows.some((g) => g.commits.some((c) => c.sha === sha && c.own));
	const pullOf = (sha) => {
		for (const g of rows) for (const c of g.commits) if (c.sha === sha) return c.pull || 0;
		return 0;
	};
	const pullEndedOf = (sha) => {
		for (const g of rows) for (const c of g.commits) if (c.sha === sha) return !!c.pullEnded;
		return false;
	};
	const pullOpenOf = (sha) => {
		for (const g of rows) for (const c of g.commits) if (c.sha === sha) return !!c.pullOpen;
		return false;
	};

	// The graph's column for a row: a lane every 14 pixels, the dot level with
	// the subject, and a line to another lane bending within 14 pixels of it
	const LANE = 14;
	const DOT = 17;
	const SVG = "http://www.w3.org/2000/svg";
	const x = (i) => LANE / 2 + i * LANE;
	const svgEl = (tag, attrs) => {
		const node = document.createElementNS(SVG, tag);
		for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
		return node;
	};
	// A lane's line, and over it a wider see-through one that names the branch
	// the lane leads to when it's hovered and focuses that branch when clicked.
	// With only a `tip` to show, it takes no click
	const line = (svg, x1, y1, x2, y2, colour, name, dashed, dotted, dim, tip) => {
		const drawn = svgEl("line", { x1, y1, x2, y2, class: `lane-${colour}${dashed ? " dashed" : ""}${dotted ? " dotted" : ""}${dim ? " dim" : ""}` });
		if (name && !dashed) drawn.setAttribute("data-branch", name);
		svg.append(drawn);
		if (!name && !tip) return;
		const hit = svgEl("line", { x1, y1, x2, y2, class: name ? "hit" : "hit inert" });
		hit.setAttribute("data-tip", name ? focusTitle(name, tip) : tip);
		hit.setAttribute("data-tip-at", "pointer");
		if (name)
			hit.addEventListener("click", (e) => {
				e.stopPropagation();
				focusBranch(name);
			});
		svg.append(hit);
	};
	// The branch drawn in full, the one checked out unless another is named
	let focus = state.focus;
	const focusTitle = (name, tip) =>
		name === focus ? `${tip || name}. Click to focus the branch checked out again` : `${tip || name}. Click to focus ${tip && tip !== name ? name : "this branch"}`;
	const focusBranch = (name) => post({ type: "focus", branch: name });
	// The branch of the row under the pointer and of the row the keys are on:
	// each one's lines are lit, and a redraw lights them again
	const lit = { hovered: undefined, focused: undefined };
	function relight() {
		for (const node of document.querySelectorAll("line.dim, circle.dim")) {
			const branch = node.getAttribute("data-branch");
			node.classList.toggle("lit", !!branch && (branch === lit.hovered || branch === lit.focused));
		}
	}
	function light(branch, on, by) {
		if (on) lit[by] = branch;
		else if (lit[by] === branch) lit[by] = undefined;
		relight();
	}
	function graphCell(graph, through, dim) {
		const cell = el("div", "graph");
		if (!width) {
			cell.classList.add("none");
			return cell;
		}
		cell.style.width = `${width * LANE}px`;
		const svg = svgEl("svg", { "aria-hidden": "true" });
		if (through) for (const [i, colour, dashed, dotted, faint, tip] of through) line(svg, x(i), 0, x(i), "100%", colour, undefined, dashed, dotted, faint, tip);
		if (graph) {
			// The dashed line from a squashed branch's tip to the commit it became
			const at = { top: 0, dot: DOT, bottom: "100%" };
			for (const [x1, y1, x2, y2, title] of graph.dashed || []) line(svg, x(x1), at[y1], x(x2), at[y2], "ended", undefined, true, false, false, title);
			for (const [from, to, colour, name, dotted, faint, tip] of graph.top) line(svg, x(from), 0, x(to), DOT, colour, name, false, dotted, faint, tip);
			for (const [from, to, colour, name, dotted, faint, tip] of graph.bottom)
				if (from === to) line(svg, x(from), DOT, x(to), "100%", colour, name, false, dotted, faint, tip);
				else {
					line(svg, x(from), DOT, x(to), DOT + LANE, colour, name, false, dotted, faint, tip);
					line(svg, x(to), DOT + LANE, x(to), "100%", colour, name, false, dotted, faint, tip);
				}
			const dot = svgEl("circle", { cx: x(graph.lane), cy: DOT, r: 4, class: `dot lane-${graph.colour}${dim ? " dim" : ""}` });
			if (graph.branch) dot.setAttribute("data-branch", graph.branch);
			const tip = graph.tip || graph.branch;
			if (tip) {
				dot.setAttribute("data-tip", tip);
				dot.setAttribute("data-tip-at", "pointer");
			}
			svg.append(dot);
		}
		cell.append(svg);
		return cell;
	}

	// The search box and the author and date filters over the list, as
	// GitHub's commits page has them
	// A role filters only once a person is picked
	const filtered = () => ["query", "author", "role", "since", "until", "path", "signature", "checks", "branch"].some((key) => filter[key] && (key !== "role" || filter.author));
	// The default branch's own name, without its remote
	const baseName = () => String(base || "main").replace(/^[^/]+\//, "");
	// The menus that each pick one value of the filter, their first choice
	// being no filter at all
	const menus = [
		{
			key: "role",
			button: byId("role"),
			list: byId("roles"),
			choices: () => [
				["", "Author or co-author", "Show the commits they wrote or co-wrote"],
				["author", "Author", "Show only the commits they wrote"],
				["coauthor", "Co-author", "Show only the commits that name them in a Co-authored-by line"],
				["committer", "Committer", "Show only the commits they committed"],
				["signer", "Signer", "Show only the commits they signed"],
			],
		},
		{
			key: "branch",
			button: byId("branch"),
			list: byId("branches"),
			choices: () => [
				["all", "All branches", "Show the commits of this branch and the ones beside it"],
				["", "This branch only", "Show only the commits on the branch checked out"],
				...(base ? [["ahead", `Not on ${baseName()} yet`, `Show only this branch's commits that aren't on ${baseName()}`]] : []),
				...(pull ? [["pull", `Pull request #${pull}`, `Show only pull request #${pull}'s commits, as its Commits tab on GitHub lists them`]] : []),
			],
		},
		{
			key: "signature",
			button: byId("signature"),
			list: byId("signatures"),
			choices: () => [
				["", "Any signature", "Show every commit, signed or not"],
				["verified", "Verified", "Show only the commits GitHub marks Verified"],
				["unverified", "Unverified", "Show only the commits GitHub doesn't mark Verified, and the ones not pushed yet"],
			],
		},
		{
			key: "checks",
			button: byId("checksFilter"),
			list: byId("checkStates"),
			choices: () => [
				["", "Any checks", "Show every commit, whatever its checks"],
				["success", CHECK_WORDS.success, "Show only the commits whose checks all passed"],
				["failure", CHECK_WORDS.failure, "Show only the commits with a failed check"],
				["pending", CHECK_WORDS.pending, "Show only the commits whose checks are still running"],
			],
		},
	];
	function drawChoices(menu) {
		menu.list.replaceChildren(
			...menu.choices().map(([value, label, title]) => {
				const on = value === (filter[menu.key] || "");
				const b = el("button", `choice${on ? " on" : ""}`);
				b.setAttribute("role", "option");
				b.setAttribute("aria-selected", String(on));
				b.title = title;
				b.append(el("span", "", label));
				b.addEventListener("click", () => {
					closePopups();
					sendFilter({ [menu.key]: value });
				});
				return b;
			}),
		);
	}
	const sendFilter = (next) => {
		filter = { ...filter, ...next };
		for (const key of Object.keys(filter)) if (!filter[key]) delete filter[key];
		drawFilters();
		save();
		post({ type: "filter", filter });
	};
	let typing;
	query.addEventListener("input", () => {
		clearTimeout(typing);
		typing = setTimeout(() => sendFilter({ query: query.value.trim() }), 250);
	});
	query.addEventListener("keydown", (e) => {
		if (e.key === "Escape" && query.value) {
			e.preventDefault();
			e.stopPropagation();
			clearTimeout(typing);
			query.value = "";
			sendFilter({ query: "" });
		} else if (e.key === "Enter") {
			clearTimeout(typing);
			sendFilter({ query: query.value.trim() });
		} else if (e.key === "ArrowDown") {
			const first = list.querySelector(".commit");
			if (first) {
				e.preventDefault();
				select(new Set([first.dataset.sha]), first.dataset.sha);
				first.focus();
			}
		}
	});
	const tagButton = byId("tagButton");
	const tagList = byId("tagList");
	const tagFilter = byId("tagFilter");
	const tagMatches = byId("tagMatches");
	const popups = [[authorButton, authorList], [whenButton, dates], ...menus.map((m) => [m.button, m.list]), [pathButton, paths], [tagButton, tagList]];
	// A popup kept inside a narrow view, measured again whenever its rows
	// change its width
	const keepInside = (p) => {
		p.style.left = "0px";
		const over = p.getBoundingClientRect().right - (window.innerWidth - 8);
		if (over > 0) p.style.left = `${-over}px`;
	};
	const closePopups = (except) => {
		for (const [b, p] of popups)
			if (p !== except) {
				p.hidden = true;
				b.setAttribute("aria-expanded", "false");
			}
	};
	for (const [b, p] of popups)
		b.addEventListener("click", (e) => {
			e.stopPropagation();
			closePopups(p);
			p.hidden = !p.hidden;
			b.setAttribute("aria-expanded", String(!p.hidden));
			if (!p.hidden && p === authorList) drawAuthors();
			const menu = menus.find((m) => m.list === p);
			if (!p.hidden && menu) drawChoices(menu);
			if (!p.hidden) {
				keepInside(p);
				const focus = p.querySelector("button.on, input, button");
				if (focus) focus.focus();
			}
		});
	for (const [, p] of popups) p.addEventListener("click", (e) => e.stopPropagation());
	document.addEventListener("click", () => closePopups());
	const face = (src, name) => {
		const img = el("img", "avatar");
		if (src) img.src = src;
		img.alt = "";
		img.title = name;
		return img;
	};
	// The people seen in the role picked, the person picked always among them
	const ROLE_WORDS = { "": "as author or co-author", author: "as author", coauthor: "as co-author", committer: "as committer", signer: "as signer" };
	const inRole = (person) => {
		if (!person.roles || person.email === filter.author) return true;
		return filter.role ? person.roles.includes(filter.role) : person.roles.includes("author") || person.roles.includes("coauthor");
	};
	function drawAuthors() {
		const choice = (person) => {
			const on = (person ? person.email : "") === (filter.author || "");
			const b = el("button", `choice${on ? " on" : ""}`);
			b.setAttribute("role", "option");
			b.setAttribute("aria-selected", String(on));
			b.title = person ? `Show only commits by ${person.name}, ${ROLE_WORDS[filter.role || ""]}` : "Show everyone's commits";
			if (person) b.append(face(person.src, person.name));
			b.append(el("span", "", person ? person.name : "All users"));
			b.addEventListener("click", () => {
				closePopups();
				sendFilter({ author: person ? person.email : "" });
			});
			return b;
		};
		// The roles first, so a role can be picked before the person
		const roleRow = el("div", "roles");
		roleRow.setAttribute("role", "group");
		roleRow.setAttribute("aria-label", "Their commits as");
		for (const [value, label, title] of menus[0].choices()) {
			const on = value === (filter.role || "");
			const b = el("button", `role${on ? " on" : ""}`, label);
			b.setAttribute("aria-pressed", String(on));
			b.title = title.replace("they", "the person picked");
			b.addEventListener("click", (e) => {
				e.stopPropagation();
				sendFilter({ role: value });
				drawAuthors();
			});
			roleRow.append(b);
		}
		authorList.replaceChildren(el("div", "heading", "Their commits as"), roleRow, el("hr"), choice(undefined), ...authors.filter(inRole).map(choice));
	}
	for (const listbox of [authorList, ...menus.map((m) => m.list)])
		listbox.addEventListener("keydown", (e) => {
			if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
			e.preventDefault();
			const all = [...listbox.querySelectorAll("button")];
			const at = all.indexOf(document.activeElement);
			const next = all[Math.min(all.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))];
			if (next) next.focus();
		});
	// How well `text` holds the letters of `wanted` in order, as Cmd+P
	// matches: undefined when it doesn't, else { score, at } with the matched
	// letters' places. A run of letters, a letter starting a word, and letters
	// in the file's own name score higher
	function fuzzy(wanted, text) {
		const want = wanted.toLowerCase();
		const hay = text.toLowerCase();
		if (!want) return { score: 0, at: [] };
		const name = text.replace(/\/$/, "").lastIndexOf("/") + 1;
		const starts = (i) => i === 0 || "/._- ".includes(text[i - 1]) || (/[a-z]/.test(text[i - 1]) && /[A-Z]/.test(text[i]));
		let best;
		for (let first = hay.indexOf(want[0]); first >= 0; first = hay.indexOf(want[0], first + 1)) {
			const at = [first];
			for (let k = 1, i = first + 1; k < want.length; k++, i++) {
				// A letter starting a word, or the very next one, before any other
				let next = hay.indexOf(want[k], i);
				if (next < 0) break;
				if (next !== i) for (let j = next; j >= 0 && j < hay.length; j = hay.indexOf(want[k], j + 1)) if (starts(j)) { next = j; break; }
				at.push(next);
				i = next;
			}
			if (at.length < want.length) break;
			let score = 0;
			at.forEach((i, k) => {
				score += 1;
				if (k && at[k - 1] === i - 1) score += 5;
				if (starts(i)) score += 8;
				if (i >= name) score += 2;
			});
			score -= text.length / 100;
			if (!best || score > best.score) best = { score, at };
		}
		return best;
	}
	// The path search's rows: the file open in the editor first, then the
	// files and folders the typed letters match, best first, or a pattern as
	// it's typed
	function matchesOf(wanted) {
		const text = wanted.trim();
		if (/[*?[]/.test(text)) return [{ path: text, label: "Commits to files matching", at: [] }];
		const out = [];
		if (currentFile) {
			const m = fuzzy(text, currentFile);
			if (m) out.push({ path: currentFile, label: "Current file", at: m.at });
		}
		if (!files) return out;
		const found = [];
		for (const file of files) {
			if (file === currentFile) continue;
			const m = fuzzy(text, file);
			if (m) found.push({ path: file, score: m.score, at: m.at });
		}
		found.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
		return out.concat(found.slice(0, text ? 50 : 20));
	}
	let shownMatches = [];
	function drawMatches() {
		shownMatches = matchesOf(pathInput.value);
		active = Math.min(active, Math.max(0, shownMatches.length - 1));
		pathMatches.replaceChildren(
			...shownMatches.map((m, i) => {
				const b = el("button", `match${i === active ? " active" : ""}`);
				b.setAttribute("role", "option");
				b.setAttribute("aria-selected", String(i === active));
				b.title = m.path;
				if (m.label) b.append(el("span", "label", m.label));
				const name = el("span", "name");
				const at = new Set(m.at);
				let run = "";
				let bold = false;
				const flush = () => run && (name.append(bold ? el("b", "", run) : run), (run = ""));
				for (let i = 0; i < m.path.length; i++) {
					if (at.has(i) !== bold) {
						flush();
						bold = at.has(i);
					}
					run += m.path[i];
				}
				flush();
				b.append(name);
				b.addEventListener("click", (e) => {
					e.stopPropagation();
					pick(m.path);
				});
				return b;
			}),
		);
		if (!paths.hidden) keepInside(paths);
	}
	const pick = (wanted) => {
		closePopups();
		sendFilter({ path: wanted.trim() });
	};
	const askFiles = () => {
		if (!paths.hidden) post({ type: "files" });
		active = 0;
		drawMatches();
	};
	pathButton.addEventListener("click", askFiles);
	// The file or folder: found as it's typed, picked with the arrow keys and
	// Enter or a click, changed from its chip, taken away with the chip's ×.
	// Enter with no row picks what was typed
	pathInput.addEventListener("input", () => {
		active = 0;
		drawMatches();
	});
	pathInput.addEventListener("keydown", (e) => {
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			if (!shownMatches.length) return;
			active = (active + (e.key === "ArrowDown" ? 1 : -1) + shownMatches.length) % shownMatches.length;
			drawMatches();
			return;
		}
		if (e.key !== "Enter") return;
		e.preventDefault();
		const row = shownMatches[active];
		pick(row ? row.path : pathInput.value);
	});
	pathEdit.addEventListener("click", (e) => {
		e.stopPropagation();
		closePopups(paths);
		paths.hidden = false;
		pathButton.setAttribute("aria-expanded", "true");
		keepInside(paths);
		pathInput.value = filter.path || "";
		pathInput.focus();
		pathInput.select();
		askFiles();
	});
	byId("pathClear").addEventListener("click", (e) => {
		e.stopPropagation();
		pathInput.value = "";
		sendFilter({ path: "" });
	});
	byId("anyFile").addEventListener("click", () => {
		closePopups();
		pathInput.value = "";
		sendFilter({ path: "" });
	});
	const dateChanged = () => sendFilter({ since: since.value, until: until.value });
	since.addEventListener("change", dateChanged);
	until.addEventListener("change", dateChanged);
	document.getElementById("anyTime").addEventListener("click", () => {
		closePopups();
		since.value = "";
		until.value = "";
		sendFilter({ since: "", until: "" });
	});
	// Go to main and Go to HEAD focus that branch and scroll to its newest commit
	const goMain = document.getElementById("goMain");
	const goHead = document.getElementById("goHead");
	goMain.addEventListener("click", () => post({ type: "goTo", to: "main" }));
	goHead.addEventListener("click", () => post({ type: "goTo", to: "head" }));
	// The Tags menu: the repository's tags, newest first, asked for each time
	// it opens, with a box to narrow them once there are more than
	// TAG_FILTER_FROM. Picking one scrolls to its commit
	const TAG_FILTER_FROM = 10;
	let tags;
	const goToTag = (name) => {
		closePopups();
		post({ type: "goToTag", name });
	};
	function drawTags() {
		tagFilter.hidden = !tags || tags.length <= TAG_FILTER_FROM;
		if (!tags) return tagMatches.replaceChildren(el("div", "note", "Listing the tags…"));
		if (!tags.length) return tagMatches.replaceChildren(el("div", "note", "This repository has no tags."));
		const wanted = tagFilter.hidden ? "" : tagFilter.value.trim().toLowerCase();
		const shown = tags.filter((t) => t.name.toLowerCase().includes(wanted));
		if (!shown.length) return tagMatches.replaceChildren(el("div", "note", "No tag matches."));
		tagMatches.replaceChildren(
			...shown.map((t) => {
				const b = el("button", "tag-choice");
				b.setAttribute("role", "option");
				b.dataset.tag = t.name;
				b.title = `Scroll to ${t.name}'s commit, ${t.sha.slice(0, 7)}`;
				b.append(el("span", "name", t.name));
				if (t.time) b.append(el("span", "when", new Date(t.time * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })));
				b.addEventListener("click", () => goToTag(t.name));
				return b;
			}),
		);
		keepInside(tagList);
	}
	tagButton.addEventListener("click", () => {
		if (tagList.hidden) return;
		tags = undefined;
		tagFilter.value = "";
		drawTags();
		post({ type: "tags" });
	});
	tagFilter.addEventListener("input", drawTags);
	tagFilter.addEventListener("keydown", (e) => {
		const first = tagMatches.querySelector("button");
		if (e.key === "ArrowDown" && first) {
			e.preventDefault();
			first.focus();
		} else if (e.key === "Enter" && first) {
			e.preventDefault();
			goToTag(first.dataset.tag);
		}
	});
	tagMatches.addEventListener("keydown", (e) => {
		if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
		e.preventDefault();
		const all = [...tagMatches.querySelectorAll("button")];
		const at = all.indexOf(document.activeElement);
		if (e.key === "ArrowUp" && at === 0 && !tagFilter.hidden) return tagFilter.focus();
		const next = all[Math.min(all.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))];
		if (next) next.focus();
	});
	clearButton.addEventListener("click", () => {
		query.value = "";
		since.value = "";
		until.value = "";
		pathInput.value = "";
		filter = {};
		drawFilters();
		save();
		post({ type: "filter", filter });
	});
	// "Oct 30, 2026" from "2026-10-30"
	const shortDay = (day) => new Date(`${day}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
	function drawFilters() {
		if (document.activeElement !== query) query.value = filter.query || "";
		const person = authors.find((p) => p.email === filter.author);
		authorButton.replaceChildren(...(person ? [face(person.src, person.name)] : []), el("span", "", person ? person.name : filter.author || "All users"));
		authorButton.classList.toggle("on", !!filter.author);
		byId("rolePick").hidden = !filter.author;
		since.value = filter.since || "";
		until.value = filter.until || "";
		whenButton.textContent =
			filter.since && filter.until ? `${shortDay(filter.since)} - ${shortDay(filter.until)}` : filter.since ? `Since ${shortDay(filter.since)}` : filter.until ? `Until ${shortDay(filter.until)}` : "All time";
		whenButton.classList.toggle("on", !!(filter.since || filter.until));
		for (const menu of menus) {
			const choice = menu.choices().find(([value]) => value === (filter[menu.key] || "")) || menu.choices()[0];
			menu.button.replaceChildren(el("span", "", choice[1]));
			menu.button.classList.toggle("on", !!filter[menu.key]);
			if (!menu.list.hidden) drawChoices(menu);
		}
		// GitHub alone says which commits are verified and how their checks went
		for (const pick of document.querySelectorAll(".pick.github")) pick.hidden = !github;
		pathButton.hidden = !!filter.path;
		pathChip.hidden = !filter.path;
		pathEdit.textContent = filter.path || "";
		pathEdit.title = filter.path ? `Showing the commits that changed ${filter.path}. Change it` : "";
		if (document.activeElement !== pathInput) pathInput.value = filter.path || "";
		clearButton.hidden = !filtered();
		// Go to main names the default branch, and shows only with one to go to
		const trunkName = base ? base.replace(/^[^/]+\//, "") : "";
		goMain.hidden = !trunkName;
		goMain.textContent = `Go to ${trunkName || "main"}`;
		goMain.title = `Focus ${trunkName || "the default branch"} and scroll to its newest commit`;
		if (!authorList.hidden) drawAuthors();
	}
	const order = () => rows.flatMap((g) => g.commits.map((c) => c.sha));
	const lastStart = () => Math.max(0, order().length - WINDOW);
	const moveWindow = (to) => {
		start = Math.min(lastStart(), Math.max(0, to));
		draw();
		save();
	};
	moreButton.addEventListener("click", () => {
		if (start < lastStart()) return moveWindow(start + STEP);
		loadingOlder = true;
		loading = true;
		drawMore();
		post({ type: "more" });
	});
	// A load button's label: how many commits a click shows, and how many are
	// left on that side in all once that's known
	const count = (n) => n.toLocaleString("en-US");
	const loadLabel = (step, left, side) => `Load ${count(step)} ${side} commit${step === 1 ? "" : "s"}${left === undefined ? "" : ` (${count(left)} more)`}`;
	// The commits below the window: the page's own past its end, then the
	// extension's not loaded yet, once counted
	function olderLeft() {
		const own = Math.max(0, order().length - start - WINDOW);
		if (own) return { step: Math.min(STEP, own), left: older === undefined ? undefined : own + older };
		if (older === undefined) return { step: STEP };
		return { step: Math.min(STEP, older), left: older };
	}
	function drawMore() {
		const { step, left } = olderLeft();
		moreButton.hidden = !more && !loading && start >= lastStart();
		moreButton.disabled = loading;
		moreButton.classList.toggle("loading", loading);
		moreButton.textContent = loading ? "Loading commits…" : step ? loadLabel(step, left, "older") : "Load older commits";
		moreButton.setAttribute("aria-busy", String(loading));
	}
	// Load newer moves the window up over commits the page has, else asks the
	// extension for the ones it left above the list
	newerButton.addEventListener("click", () => {
		if (start > 0) return moveWindow(start - STEP);
		if (!newer || loadingNewer) return;
		loadingNewer = true;
		drawNewer();
		post({ type: "newer" });
	});
	function drawNewer() {
		newerButton.hidden = start === 0 && !newer;
		newerButton.disabled = loadingNewer;
		newerButton.classList.toggle("loading", loadingNewer);
		const step = Math.min(STEP, start || newer);
		newerButton.textContent = loadingNewer ? "Loading commits…" : loadLabel(step, start + newer, "newer");
		newerButton.setAttribute("aria-busy", String(loadingNewer));
	}
	// The lanes passing into a row from above, as a day heading over it draws them
	const throughOf = (graph) =>
		graph
			? [
					...graph.top.map(([from, , colour, name, dotted, dim, tip]) => (tip || name ? [from, colour, false, !!dotted, !!dim, tip || name] : dim ? [from, colour, false, !!dotted, true] : dotted ? [from, colour, false, true] : [from, colour])),
					...(graph.dashed || []).filter((d) => d[1] === "top" || d[3] === "top").map((d) => [d[1] === "top" ? d[0] : d[2], "ended", true, false, false, d[4]]),
				]
			: [];
	// The days cut to the commits the window draws; a day cut at the top
	// takes the lanes passing into its first drawn commit, and keeps the rows
	// of left-out commits that sit among the ones it draws
	function windowed() {
		let index = 0;
		const out = [];
		for (const g of rows) {
			const first = index;
			const commits = g.commits.filter(() => {
				const on = index >= start && index < start + WINDOW;
				index++;
				return on;
			});
			if (!commits.length) continue;
			const drawn = new Set(commits.map((c) => c.sha));
			const whole = commits.at(-1) === g.commits.at(-1);
			const hidden = (g.hidden || []).filter((h) => (h.before ? drawn.has(h.before) : whole));
			out.push(first < start ? { ...g, commits, hidden, through: throughOf(commits[0].graph) } : g.commits.length === commits.length ? g : { ...g, commits, hidden });
		}
		return out;
	}
	const post = (msg) => vscode.postMessage(msg);
	const el = (tag, cls, text) => {
		const node = document.createElement(tag);
		if (cls) node.className = cls;
		if (text !== undefined) node.textContent = text;
		return node;
	};
	const button = (cls, title, svg, onClick) => {
		const b = el("button", `icon ${cls}`);
		b.title = title;
		b.setAttribute("aria-label", title);
		b.innerHTML = svg;
		b.addEventListener("click", (e) => {
			e.stopPropagation();
			onClick();
		});
		return b;
	};

	// The card a commit shows when hovered for HOVER_MS: its whole message,
	// SHA, signature, who wrote and committed it when, the drawn branches
	// holding it and its pull request. The rest of what it says is on the
	// page already; the extension sends the message, people and branches
	const HOVER_MS = 500;
	const MESSAGE_LINES = 8;
	const hover = el("div", "hovercard");
	hover.id = "hovercard";
	hover.setAttribute("role", "tooltip");
	hover.hidden = true;
	document.body.append(hover);
	let hoverTimer;
	// The commit the card is for, and the card of the commit it was shown over
	let hovered;
	let hoveredCard;
	const details = new Map();
	const person = (p) => `${p.name} <${p.email}>`;
	function hideHover() {
		clearTimeout(hoverTimer);
		hovered = undefined;
		hoveredCard = undefined;
		hover.hidden = true;
	}
	function signatureLine(c) {
		if (!c.pushed && c.merged) return "Merged, its branch deleted since";
		if (!c.pushed) return c.signedBy ? `Not pushed yet · signed by ${c.signedBy}` : "Not pushed yet";
		const s = statuses[c.sha];
		if (!s || s.unknown) return c.signedBy ? `Signed by ${c.signedBy}` : "";
		const signer = s.signer ? s.signer.name : c.signedBy;
		if (s.verified) return signer ? `Verified · signed by ${signer}` : "Verified";
		if (!s.signed) return "Unverified · not signed";
		return `Unverified${signer ? ` · signed by ${signer}` : ""}${s.reason ? ` · ${s.reason}` : ""}`;
	}
	function drawHover(c) {
		const d = details.get(c.sha);
		const lines = d ? d.message.split("\n") : [c.subject];
		const message = el("div", "message");
		lines.slice(0, MESSAGE_LINES).forEach((text, i) => message.append(el("div", i ? "body" : "subject", text || "\u00a0")));
		if (lines.length > MESSAGE_LINES) message.append(el("div", "body more", "…"));
		const rows = [message, el("code", "full-sha", c.sha)];
		const field = (label, text) => {
			const line = el("div", "field");
			line.append(el("span", "label", label), el("span", "value", text));
			return line;
		};
		const signature = signatureLine(c);
		if (signature) rows.push(field("Signature", signature));
		if (d) {
			rows.push(field("Authored", `${person(d.author)} · ${d.author.when}`));
			const same = d.committer.name === d.author.name && d.committer.email === d.author.email && d.committer.time === d.author.time;
			if (!same) rows.push(field("Committed", `${person(d.committer)} · ${d.committer.when}`));
			if (d.branches.length) rows.push(field("On", d.branches.join(" · ")));
		}
		if (c.pull) {
			const about = (d && d.pull) || { number: c.pull };
			const s = statuses[c.sha];
			const parts = [`#${about.number}${about.title ? ` ${about.title}` : ""}`];
			if (about.state) parts.push(about.state.toLowerCase());
			if (s && s.state) parts.push(`checks ${s.passed}/${s.total}`);
			rows.push(field("Pull request", parts.join(" · ")));
		} else {
			const s = statuses[c.sha];
			if (s && s.state) rows.push(field("Checks", `${s.passed} of ${s.total} passed`));
		}
		hover.replaceChildren(...rows);
	}
	// Below the card, or above it when there's no room below, and never past
	// the panel's sides
	function placeHover(card) {
		const box = card.getBoundingClientRect();
		hover.style.left = "0px";
		hover.style.top = "0px";
		const size = hover.getBoundingClientRect();
		const width = size.right - size.left;
		const height = size.bottom - size.top;
		const left = Math.max(4, Math.min(box.left + 16, window.innerWidth - width - 4));
		const below = box.bottom + 4;
		const top = below + height <= window.innerHeight - 4 ? below : Math.max(4, box.top - height - 4);
		hover.style.left = `${left}px`;
		hover.style.top = `${top}px`;
	}
	function showHover(c, card) {
		// A control's tooltip gives way to the card
		const tip = document.getElementById("tip");
		if (tip) tip.hidden = true;
		hovered = c;
		hoveredCard = card;
		drawHover(c);
		hover.hidden = false;
		placeHover(card);
		if (!details.has(c.sha)) post({ type: "details", sha: c.sha, ...(c.pull ? { pull: c.pull } : {}) });
	}
	function hoverable(card, c) {
		card.addEventListener("mouseenter", () => {
			clearTimeout(hoverTimer);
			hoverTimer = setTimeout(() => showHover(c, card), HOVER_MS);
		});
		card.addEventListener("mouseleave", hideHover);
		card.addEventListener("mousedown", hideHover);
	}
	window.addEventListener("scroll", hideHover, true);
	// The pointer leaving the page, or VS Code leaving the front, takes it away
	document.addEventListener("mouseleave", hideHover);
	window.addEventListener("blur", hideHover);

	// The right-click menu reads which commit, whether several are picked, and
	// whether they're all the branch's own, which alone can be rewritten, and
// its pull request, with whether that's still open
	function contextOf(sha) {
		const multi = selected.size > 1 && selected.has(sha);
		const own = multi ? [...selected].every(ownOf) : ownOf(sha);
		return JSON.stringify({ webviewSection: "commit", sha, betterGitMulti: multi, betterGitOwn: own, betterGitPull: pullOf(sha), betterGitPullOpen: pullOpenOf(sha), betterGitPullEnded: pullEndedOf(sha), preventDefaultContextMenuItems: true });
	}
	function select(next, from) {
		const all = order();
		selected = new Set(all.filter((s) => next.has(s)));
		if (from !== undefined) anchor = from;
		for (const row of list.querySelectorAll(".commit")) {
			const on = selected.has(row.dataset.sha);
			row.classList.toggle("selected", on);
			row.setAttribute("aria-selected", String(on));
			const card = row.querySelector(".card");
			if (card) card.dataset.vscodeContext = contextOf(row.dataset.sha);
		}
		save();
		post({ type: "select", shas: [...selected] });
	}
	// The commit whose changed files show under its row, and each commit's
	// files once the extension has listed them: { files } or { problem }
	let opened;
	const changed = new Map();
	const commitBySha = (sha) => rows.flatMap((g) => g.commits).find((c) => c.sha === sha);
	// A commit's row drawn again in place, keeping the list where it is
	function redrawRow(sha) {
		const node = list.querySelector(`.commit[data-sha="${sha}"]`);
		const c = commitBySha(sha);
		if (!node || !c) return;
		const focused = node.contains(document.activeElement);
		const next = row(c);
		node.replaceWith(next);
		if (focused) next.focus();
		relight();
	}
	// One click on a commit shows the files it changed under its row, a
	// click on it again hides them, as does a click on another commit
	function toggleFiles(sha) {
		const was = opened;
		opened = opened === sha ? undefined : sha;
		if (was) redrawRow(was);
		if (opened) {
			// Files git couldn't list before are asked for again
			const known = changed.get(opened);
			if (!known || known.problem) post({ type: "changes", sha: opened });
			redrawRow(opened);
		}
	}
	function changesList(c) {
		const box = el("div", "changes");
		box.setAttribute("role", "list");
		box.setAttribute("aria-label", `Files ${c.short} changed`);
		const known = changed.get(c.sha);
		if (!known) box.append(el("div", "note", "Listing the files…"));
		else if (known.problem) box.append(el("div", "note", `Couldn't list the files: ${known.problem}`));
		else if (!known.files.length) box.append(el("div", "note", "This commit changes no files."));
		else
			for (const f of known.files) {
				const b = el("button", "change");
				b.setAttribute("role", "listitem");
				b.title = `${f.from ? `${f.from} → ` : ""}${f.path}. Open its changes in ${c.short}`;
				const name = f.path.split("/").pop();
				const folder = f.path.slice(0, f.path.length - name.length).replace(/\/$/, "");
				b.append(el("span", `status status-${f.status}`, f.status), el("span", "name", name));
				if (folder) b.append(el("span", "folder", folder));
				if (f.mode) b.append(el("span", "lines", f.mode));
				if (!f.mode || f.added !== 0 || f.deleted !== 0) b.append(f.added === undefined ? el("span", "lines", "binary") : el("span", "lines", `+${f.added} −${f.deleted}`));
				b.addEventListener("click", (e) => {
					e.stopPropagation();
					post({ type: "openChange", sha: c.sha, path: f.path });
				});
				b.addEventListener("dblclick", (e) => e.stopPropagation());
				box.append(b);
			}
		return box;
	}
	// A click picks one, Cmd or Ctrl adds or takes one away, Shift picks a run;
	// a plain click also shows or hides its files; a double-click opens it
	function clicked(sha, e) {
		const all = order();
		if (e.shiftKey && anchor && all.includes(anchor)) {
			const [from, to] = [all.indexOf(anchor), all.indexOf(sha)].sort((x, y) => x - y);
			return select(new Set(all.slice(from, to + 1)));
		}
		if (e.metaKey || e.ctrlKey) {
			const next = new Set(selected);
			next.has(sha) ? next.delete(sha) : next.add(sha);
			return select(next, sha);
		}
		select(new Set([sha]), sha);
		// A double-click's second click leaves the files as its first set them
		if (!(e.detail > 1)) toggleFiles(sha);
	}

	function checks(sha) {
		const s = statuses[sha];
		const box = el("span", "checks");
		if (!s || !s.state) return box;
		box.classList.add(s.state);
		box.title = `${CHECK_WORDS[s.state]}: ${s.passed} of ${s.total} passed`;
		box.innerHTML = icons[s.state];
		box.append(el("span", "", `${s.passed} / ${s.total}`));
		return box;
	}
	function badge(c) {
		const titled = (node, title) => ((node.title = title), node);
		if (!c.pushed && c.merged) return titled(el("span", "badge merged", "Merged"), "Pushed to a pull request that merged, whose branch was deleted since");
		if (!c.pushed) return titled(el("span", "badge unpushed", "Not pushed"), c.signedBy ? `Not pushed yet. Signed by ${c.signedBy}` : "Not pushed yet");
		const s = statuses[c.sha];
		if (!s || s.unknown) return el("span", "badge-space");
		const signer = s.signer ? s.signer.name : c.signedBy;
		if (s.verified) return titled(el("span", "badge verified", "Verified"), signer ? `Signed by ${signer}. GitHub verified the signature` : "GitHub verified this commit's signature");
		if (!s.signed) return titled(el("span", "badge unverified", "Unverified"), "This commit isn't signed");
		const why = s.reason ? `: ${s.reason}` : "";
		return titled(el("span", "badge unverified", "Unverified"), signer ? `Signed by ${signer}, but GitHub couldn't verify the signature${why}` : `GitHub couldn't verify this commit's signature${why}`);
	}

	function row(c) {
		const item = el("div", "commit");
		item.dataset.sha = c.sha;
		item.setAttribute("role", "option");
		item.tabIndex = -1;
		const main = el("div", "main");
		const title = el("div", "title");
		// The branches, tags and HEAD at this commit, each in its lane's colour
		for (const ref of c.refs || []) {
			const chip = el("span", `ref ${ref.kind}${c.graph ? ` lane-${c.graph.colour}` : ""}`, ref.name);
			chip.title = { head: "HEAD: the commit checked out", local: `Local branch ${ref.name}`, remote: `Remote branch ${ref.name}`, tag: `Tag ${ref.name}` }[ref.kind];
			// A local branch its remote copy is at too: one label, with a cloud
			if (ref.remotes && ref.remotes.length) {
				chip.classList.add("synced");
				chip.insertAdjacentHTML("beforeend", icons.cloud);
				chip.title = `${ref.name}, also on ${ref.remotes.join(" and ")}`;
			}
			// A branch's label focuses it, as its line does, from the mouse or,
			// reached with Tab, from Enter or Space
			if (ref.kind === "local" || ref.kind === "remote") {
				chip.classList.add("focusable");
				chip.tabIndex = 0;
				chip.setAttribute("role", "button");
				chip.title = `${chip.title}. ${ref.name === focus ? "Click to focus the branch checked out again" : "Click to focus this branch"}`;
				chip.addEventListener("click", (e) => {
					e.stopPropagation();
					focusBranch(ref.name);
				});
				chip.addEventListener("keydown", (e) => {
					if (e.key !== "Enter" && e.key !== " ") return;
					e.preventDefault();
					e.stopPropagation();
					focusBranch(ref.name);
				});
			}
			title.append(chip);
		}
		// The pull request of the branch this commit is on, which focuses that
		// branch as its line does; the right-click menu opens the pull request
		if (c.branchPull) {
			const chip = el("a", "ref pull", `#${c.branchPull}`);
			const lane = c.graph && c.graph.branch;
			chip.href = "#";
			chip.title = `On the branch of pull request #${c.branchPull}. ${lane && lane === focus ? "Click to focus the branch checked out again" : "Click to focus this branch"}`;
			chip.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (lane) focusBranch(lane);
				else post({ type: "focusPull", number: c.branchPull });
			});
			title.append(chip);
		}
		// A branch whose pull request is merged or closed: what became of it,
		// with its pull request a link
		if (c.ended) {
			const squashed = c.ended.state === "MERGED";
			const note = el("span", "ended", squashed ? "squashed into " : "closed ");
			note.title = squashed ? `This branch's pull request was merged as one commit on the default branch` : `This branch's pull request was closed without merging`;
			const link = el("a", "pr", `#${c.ended.number}`);
			link.href = "#";
			link.title = `Open pull request #${c.ended.number}`;
			link.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				post({ type: "pullRequest", number: c.ended.number });
			});
			note.append(link);
			title.append(note);
		}
		// The commit this branch left the default branch at, unless that
		// branch's own label on it already says so
		const labelled = (c.refs || []).some((r) => r.name === c.branchedFrom || (r.kind === "remote" && r.name.replace(/^[^/]+\//, "") === c.branchedFrom));
		if (c.branchedFrom && !labelled) {
			const fork = el("span", "fork", `branched from ${c.branchedFrom}`);
			fork.title = `This branch left ${c.branchedFrom} at this commit`;
			title.append(fork);
		}
		title.append(el("span", "subject", c.subject));
		if (c.pr) {
			title.append(" (");
			const link = el("a", "pr", `#${c.pr}`);
			link.href = "#";
			link.title = `Open pull request #${c.pr}`;
			link.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				post({ type: "pullRequest", number: c.pr });
			});
			title.append(link, ")");
		}
		const meta = el("div", "meta");
		const faces = el("span", "avatars");
		for (const a of c.avatars) {
			if (!a.src) continue;
			const img = el("img", "avatar");
			img.src = a.src;
			img.alt = a.name;
			img.title = a.title || a.name;
			faces.append(img);
		}
		const byline = el("span", "byline", c.byline);
		if (c.when) byline.title = c.when;
		if (c.written) {
			const written = el("span", "written", ` · written ${c.written}`);
			written.title = `Written on ${c.written}, before the commits around it, so it sits under their day`;
			byline.append(written);
		}
		byline.append(checks(c.sha));
		// The branch a pull request merged this commit from, as its squash
		// leaves no line in the graph back to it
		if (c.mergedFrom) {
			const from = el("span", "merged-from", `merged from ${c.mergedFrom} ·`);
			from.title = `Pull request #${c.pr} merged this from ${c.mergedFrom}`;
			meta.append(faces, from, byline);
		} else meta.append(faces, byline);
		main.append(title, meta);
		const side = el("div", "side");
		side.append(
			badge(c),
			el("code", "sha", c.short),
			button("copy", "Copy full SHA", icons.copy, () => post({ type: "copy", sha: c.sha })),
			...(github && c.pushed ? [button("browse", "Browse the repository at this point", icons.code, () => post({ type: "browse", sha: c.sha }))] : []),
		);
		const card = el("div", "card");
		card.append(main, side);
		if (opened === c.sha) {
			card.append(changesList(c));
			item.classList.add("opened");
		}
		// Only the card is the commit: the graph beside it takes no click,
		// right-click or drag
		card.dataset.vscodeContext = contextOf(c.sha);
		card.draggable = !!c.own;
		item.append(graphCell(c.graph, undefined, c.dim), card);
		if (c.faded) item.classList.add("faded");
		if (c.dim) item.classList.add("dim");
		if (selected.has(c.sha)) item.classList.add("selected");
		item.setAttribute("aria-selected", String(selected.has(c.sha)));
		// Only the card picks and opens the commit: a click in the graph beside
		// it does nothing. A double-click's two clicks only pick it, and its
		// dblclick opens it once; one on a button, link or branch label in the
		// card is that control's two clicks alone, and one on the subject
		// selects a word of it, as text does
		card.addEventListener("click", (e) => clicked(c.sha, e));
		card.addEventListener("dblclick", (e) => {
			if (e.shiftKey || e.metaKey || e.ctrlKey) return;
			// The first click can redraw the row, so the event's target may be an
			// element no longer there: what's under the pointer decides
			const under = typeof e.clientX === "number" && document.elementFromPoint ? document.elementFromPoint(e.clientX, e.clientY) : null;
			const keep = (n) => !!(n && n.closest && n.closest("button, a, .focusable, .subject, .changes"));
			if (keep(e.target) || keep(under)) return;
			post({ type: "open", sha: c.sha });
		});
		hoverable(card, c);
		const branch = c.graph && c.graph.branch;
		if (branch) {
			item.addEventListener("mouseenter", () => light(branch, true, "hovered"));
			item.addEventListener("mouseleave", () => light(branch, false, "hovered"));
			item.addEventListener("focus", () => light(branch, true, "focused"));
			item.addEventListener("blur", () => light(branch, false, "focused"));
		}
		card.addEventListener("contextmenu", () => {
			if (!selected.has(c.sha)) select(new Set([c.sha]), c.sha);
		});
		item.addEventListener("dragstart", (e) => {
			dragging = selected.has(c.sha) ? [...selected] : [c.sha];
			e.dataTransfer.effectAllowed = "move";
			e.dataTransfer.setData("text/plain", dragging.join("\n"));
			document.body.classList.add("dragging");
		});
		item.addEventListener("dragend", endDrag);
		// Commits drop just above one of the branch's own; on any other row the
		// drop is refused, the cursor showing it can't go there
		item.addEventListener("dragover", (e) => {
			if (!dragging) return;
			e.stopPropagation();
			clearDrop();
			if (!c.own) return void (e.dataTransfer.dropEffect = "none");
			e.preventDefault();
			item.classList.add("drop");
		});
		item.addEventListener("drop", (e) => {
			if (!dragging) return;
			e.preventDefault();
			e.stopPropagation();
			if (c.own) post({ type: "move", moved: dragging, target: c.sha });
			endDrag();
		});
		return item;
	}
	// The commits a filter leaves out between two it shows, as one row that
	// shows them in its place, or, once shown, one that hides them again
	function hiddenRow(h) {
		const item = el("div", `hidden-commits${h.revealed ? " revealed" : ""}`);
		const count = `${h.count}${h.more ? "+" : ""} commit${h.count === 1 && !h.more ? "" : "s"}`;
		const line = h.on ? ` on ${h.on}` : h.from ? ` below ${h.from}` : "";
		const toggle = el("button", "link", h.revealed ? `Hide ${count}` : `${count} hidden${line}`);
		toggle.title = h.revealed ? "Hide the commits the search and filters leave out" : "Show the commits the search and filters leave out here";
		toggle.addEventListener("click", () => post({ type: h.revealed ? "conceal" : "reveal", key: h.key }));
		item.append(graphCell(undefined, h.through || []), toggle);
		return item;
	}
	const clearDrop = () => list.querySelectorAll(".drop").forEach((n) => n.classList.remove("drop"));
	const endDrag = () => {
		dragging = undefined;
		document.body.classList.remove("dragging");
		clearDrop();
	};
	// Below the branch's oldest own commit, the place that makes a commit the
	// oldest of them, shown while one is dragged
	function oldestZone(sha) {
		const zone = el("div", "dropzone", "Drop here to make it the oldest");
		zone.addEventListener("dragover", (e) => {
			if (!dragging) return;
			e.preventDefault();
			e.stopPropagation();
			clearDrop();
			zone.classList.add("drop");
		});
		zone.addEventListener("drop", (e) => {
			if (!dragging) return;
			e.preventDefault();
			e.stopPropagation();
			post({ type: "move", moved: dragging, target: sha, below: true });
			endDrag();
		});
		return zone;
	}

	function draw() {
		drawFilters();
		start = Math.min(lastStart(), Math.max(0, start));
		drawMore();
		drawNewer();
		document.body.classList.toggle("flat", !width);
		const keep = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.sha;
		const own = rows.flatMap((g) => g.commits).filter((c) => c.own);
		const oldestOwn = own.length > 1 ? own.at(-1).sha : undefined;
		// The first commit on screen stays where it is as rows come and go above it
		const seen = [...list.querySelectorAll(".commit")].find((n) => n.getBoundingClientRect().bottom > 0);
		const seenTop = seen && seen.getBoundingClientRect().top;
		list.replaceChildren(
			...windowed().map((g) => {
				const group = el("section", "group");
				const heading = el("div", "heading");
				const dot = el("span", "dot");
				dot.innerHTML = icons.commit;
				const label = el("div", "label");
				label.append(dot, el("span", "", g.heading));
				heading.append(graphCell(undefined, g.through || []), label);
				const box = el("div", "box");
				const hidden = g.hidden || [];
				for (const c of g.commits) {
					for (const h of hidden) if (h.before === c.sha) box.append(hiddenRow(h));
					box.append(row(c));
					if (c.own && c.sha === oldestOwn) box.append(oldestZone(c.sha));
				}
				for (const h of hidden) if (!h.before) box.append(hiddenRow(h));
				group.append(heading, box);
				return group;
			}),
		);
		const again = seen && list.querySelector(`.commit[data-sha="${seen.dataset.sha}"]`);
		if (again) window.scrollBy(0, again.getBoundingClientRect().top - seenTop);
		if (keep) {
			const again = list.querySelector(`.commit[data-sha="${keep}"]`);
			if (again) again.focus();
		} else if (overlay && !placed && (!document.activeElement || document.activeElement === document.body)) {
			// The overlay starts with the keys on its selected row, else HEAD's,
			// which it opens scrolled to, else its first, picking none of them
			const head = headSha();
			const first = list.querySelector(".commit.selected") || (head && list.querySelector(`.commit[data-sha="${head}"]`)) || list.querySelector(".commit");
			if (first) {
				placed = true;
				first.focus();
			}
		}
		const onRow = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.sha;
		if (!onRow || !list.querySelector(`.commit[data-sha="${onRow}"]`)) lit.focused = undefined;
		relight();
	}

	// Up and Down move the selection from the row the keys are on, Enter
	// opens that row
	list.addEventListener("keydown", (e) => {
		const all = order();
		if (!all.length) return;
		const focused = e.target && e.target.closest && e.target.closest(".commit");
		const from = focused && all.includes(focused.dataset.sha) ? focused.dataset.sha : anchor;
		const at = all.indexOf(from);
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			const to = Math.min(all.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
			const next = all[to];
			if (to < start) moveWindow(start - STEP);
			else if (to >= start + WINDOW) moveWindow(start + STEP);
			select(e.shiftKey ? new Set([...selected, next]) : new Set([next]), next);
			const node = list.querySelector(`.commit[data-sha="${next}"]`);
			if (node) node.focus();
		} else if (e.key === "Enter" && from && (!focused || e.target === focused)) post({ type: "open", sha: from });
	});
	document.addEventListener("keydown", (e) => {
		if ((e.metaKey || e.ctrlKey) && e.key === "f") {
			e.preventDefault();
			query.focus();
			query.select();
			return;
		}
		if (e.key !== "Escape" || e.defaultPrevented) return;
		// Escape closes a commit's hover card first, then an open filter menu,
		// then the files listed under a commit, then gives the focus back to
		// the branch checked out, then closes the overlay. One it uses is kept from the window's own listener, which
		// hands every key to VS Code, where Escape closes the overlay
		if (!hover.hidden) {
			e.preventDefault();
			e.stopPropagation();
			hideHover();
			return;
		}
		const open = popups.find(([, p]) => !p.hidden);
		if (!open && opened) {
			e.preventDefault();
			e.stopPropagation();
			toggleFiles(opened);
			return;
		}
		if (open) {
			e.preventDefault();
			e.stopPropagation();
			closePopups();
			open[0].focus();
			return;
		}
		if (focus) {
			e.preventDefault();
			e.stopPropagation();
			focus = undefined;
			focusBranch(undefined);
			return;
		}
		if (!overlay) return;
		e.preventDefault();
		post({ type: "close" });
	});

	window.addEventListener("message", ({ data }) => {
		if (data.type === "rows") {
			if (JSON.stringify(data.filter || {}) !== JSON.stringify(filter)) start = 0;
			rows = data.groups;
			github = data.github;
			width = data.width === undefined ? 1 : data.width;
			filter = data.filter || {};
			pull = data.pull;
			authors = data.authors || [];
			more = !!data.more;
			newer = Number(data.newer) || 0;
			older = data.older === undefined ? undefined : Number(data.older);
			loadingNewer = false;
			loading = !!data.loading;
			base = data.base;
			message.hidden = !data.message;
			message.textContent = data.message || "";
			const all = new Set(order());
			selected = new Set([...selected].filter((s) => all.has(s)));
			if (data.statuses) statuses = data.statuses;
			if (loadingOlder && !loading) {
				start = lastStart();
				loadingOlder = false;
			}
			focus = data.focus;
			// A focused branch's newest commit, loaded for it, is scrolled to in
			// place of HEAD's, which then stays where it is
			const revealing = data.reveal && order().includes(data.reveal) ? data.reveal : undefined;
			const head = revealing || (centred === (data.centre || 0) ? undefined : headSha());
			if (head) {
				const at = order().indexOf(head);
				if (at < start || at >= start + WINDOW) start = Math.max(0, at - WINDOW / 2);
			}
			draw();
			if (head) {
				centred = data.centre || 0;
				const node = list.querySelector(`.commit[data-sha="${head}"]`);
				if (node && node.scrollIntoView) node.scrollIntoView({ block: "center" });
			}
			// A tag's commit, gone to from the Tags menu, is picked as a click
			// picks it
			if (data.pick && order().includes(data.pick)) {
				select(new Set([data.pick]), data.pick);
				const node = list.querySelector(`.commit[data-sha="${data.pick}"]`);
				if (node && node.focus) node.focus();
			}
			save();
		} else if (data.type === "details") {
			details.set(data.sha, data);
			if (hovered && hovered.sha === data.sha && !hover.hidden) {
				drawHover(hovered);
				placeHover(hoveredCard);
			}
		} else if (data.type === "tags") {
			tags = data.tags || [];
			if (!tagList.hidden) {
				drawTags();
				const first = tagFilter.hidden ? tagMatches.querySelector("button") : tagFilter;
				if (first) first.focus();
			}
		} else if (data.type === "files") {
			files = data.files || [];
			currentFile = data.current;
			if (!paths.hidden) drawMatches();
		} else if (data.type === "changes") {
			changed.set(data.sha, data.problem ? { problem: data.problem } : { files: data.files || [] });
			if (opened === data.sha) redrawRow(data.sha);
		} else if (data.type === "focusSearch") {
			query.focus();
			query.select();
		} else if (data.type === "statuses") {
			statuses = { ...statuses, ...data.statuses };
			draw();
			save();
		}
		// A redraw replaces the card the hover card was shown over
		if (data.type === "rows" || data.type === "statuses") hideHover();
	});
	draw();
	post({ type: "ready" });
})();
