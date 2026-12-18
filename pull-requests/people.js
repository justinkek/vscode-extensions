// A person on the overview page, drawn as GitHub draws them: their avatar, or
// GitHub's grey default when there's none or it doesn't load, and a card
// shown on resting the pointer on their avatar or name. The card shows the
// larger avatar, the login, and the name, bio, company and place GitHub has
// for them, asked of the extension once per login. A commit author with no
// GitHub account shows the name and email of the commit instead.
const { escapeHtml } = require("../shared/suggestion");

const DEFAULT_AVATAR_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#d0d7de"/><circle cx="16" cy="12.5" r="5.5" fill="#f6f8fa"/><path d="M5.5 29c1.4-6 5.4-9.2 10.5-9.2S25.1 23 26.5 29z" fill="#f6f8fa"/></svg>';
const DEFAULT_AVATAR = `data:image/svg+xml,${encodeURIComponent(DEFAULT_AVATAR_SVG)}`;

// A person is { login, avatar }, and for a commit author with no GitHub
// account also { git: true, name, email }
function whoAttrs(p) {
	if (!p || !p.login) return "";
	const git = p.git ? ` data-who-git="${escapeHtml(p.name || p.login)}"${p.email ? ` data-who-email="${escapeHtml(p.email)}"` : ""}` : "";
	return ` data-who="${escapeHtml(p.login)}" data-who-avatar="${escapeHtml(p.avatar || "")}"${git}`;
}
const avatarHtml = (p = {}) => `<img class="avatar" src="${escapeHtml(p.avatar || DEFAULT_AVATAR)}" alt=""${whoAttrs(p)}>`;
const nameHtml = (p = {}, tag = "b") => `<${tag}${tag === "b" ? "" : ` class="who"`}${whoAttrs(p)}>${escapeHtml(p.login || "")}</${tag}>`;

const PEOPLE_CSS = `.who-card { position: fixed; z-index: 60; width: 280px; padding: 12px; border: 1px solid var(--vscode-editorHoverWidget-border, var(--vscode-widget-border, rgba(128, 128, 128, 0.4))); border-radius: 6px; background: var(--vscode-editorHoverWidget-background, var(--vscode-editorWidget-background)); color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground)); box-shadow: 0 4px 12px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.3)); font-size: 12px; line-height: 1.5; }
.who-card[hidden] { display: none; }
.who-card .who-card-avatar { width: 48px; height: 48px; border-radius: 50%; display: block; margin-bottom: 8px; }
.who-card .who-card-name { font-size: 14px; font-weight: 600; }
.who-card .who-card-login, .who-card .who-card-muted { color: var(--vscode-descriptionForeground); }
.who-card .who-card-bio { margin-top: 6px; white-space: pre-line; }
.who-card .who-card-line { margin-top: 4px; }`;

// The page's half: the default avatar for an image that fails to load, and
// the card. It sends { type: "profile", login } through the page's post() and
// takes back { type: "profile", login, profile }
const PEOPLE_SCRIPT = String.raw`(() => {
	const DEFAULT_AVATAR = ${JSON.stringify(DEFAULT_AVATAR)};
	const fallBack = (img) => {
		if (img instanceof HTMLImageElement && img.classList.contains("avatar") && img.getAttribute("src") !== DEFAULT_AVATAR) img.src = DEFAULT_AVATAR;
	};
	document.addEventListener("error", (e) => fallBack(e.target), true);
	// An image that failed before this script ran
	for (const img of document.querySelectorAll("img.avatar")) if (img.complete && !img.naturalWidth) fallBack(img);
	const card = document.createElement("div");
	card.className = "who-card";
	card.setAttribute("role", "tooltip");
	card.hidden = true;
	document.body.append(card);
	const profiles = new Map();
	let showing;
	let showTimer;
	let hideTimer;
	const keyOf = (el) => el.dataset.who.toLowerCase();
	const line = (cls, text) => {
		const div = document.createElement("div");
		div.className = cls;
		div.textContent = text;
		return div;
	};
	function draw(el) {
		const d = el.dataset;
		const profile = d.whoGit ? undefined : profiles.get(keyOf(el));
		const img = document.createElement("img");
		img.className = "who-card-avatar";
		img.alt = "";
		img.src = (profile && profile.avatar) || d.whoAvatar || DEFAULT_AVATAR;
		const parts = [img];
		if (d.whoGit) {
			parts.push(line("who-card-name", d.whoGit));
			if (d.whoEmail) parts.push(line("who-card-login", d.whoEmail));
			parts.push(line("who-card-muted who-card-line", "No GitHub account linked to this commit's email"));
		} else {
			if (profile && profile.name) parts.push(line("who-card-name", profile.name));
			parts.push(line(profile && profile.name ? "who-card-login" : "who-card-name", d.who));
			if (profile && profile.bio) parts.push(line("who-card-bio", profile.bio));
			if (profile && profile.company) parts.push(line("who-card-line", profile.company));
			if (profile && profile.location) parts.push(line("who-card-line who-card-muted", profile.location));
		}
		card.replaceChildren(...parts);
	}
	function place(el) {
		const box = el.getBoundingClientRect();
		const left = Math.max(4, Math.min(box.left, window.innerWidth - card.offsetWidth - 4));
		const below = box.bottom + 6 + card.offsetHeight <= window.innerHeight;
		card.style.left = left + "px";
		card.style.top = (below ? box.bottom + 6 : Math.max(4, box.top - 6 - card.offsetHeight)) + "px";
	}
	function show(el) {
		if (!el.isConnected) return;
		showing = el;
		if (!el.dataset.whoGit && !profiles.has(keyOf(el))) {
			profiles.set(keyOf(el), undefined);
			if (typeof post === "function") post({ type: "profile", login: el.dataset.who });
		}
		draw(el);
		card.hidden = false;
		place(el);
	}
	function hide() {
		clearTimeout(showTimer);
		clearTimeout(hideTimer);
		showing = undefined;
		card.hidden = true;
	}
	document.addEventListener("mouseover", (e) => {
		if (card.contains(e.target)) return clearTimeout(hideTimer);
		const el = e.target.closest && e.target.closest("[data-who]");
		if (el && el === showing) return clearTimeout(hideTimer);
		clearTimeout(showTimer);
		if (!card.hidden) {
			clearTimeout(hideTimer);
			hideTimer = setTimeout(hide, 250);
		}
		if (el) showTimer = setTimeout(() => (hide(), show(el)), 400);
	});
	document.documentElement.addEventListener("mouseleave", hide);
	document.addEventListener("mousedown", (e) => card.contains(e.target) || hide(), true);
	document.addEventListener("keydown", hide, true);
	document.addEventListener("scroll", (e) => card.contains(e.target) || hide(), true);
	window.addEventListener("message", (e) => {
		const msg = e.data || {};
		if (msg.type === "render" && showing && !showing.isConnected) hide();
		if (msg.type !== "profile" || typeof msg.login !== "string") return;
		profiles.set(msg.login.toLowerCase(), msg.profile || {});
		if (showing && !card.hidden && keyOf(showing) === msg.login.toLowerCase()) {
			draw(showing);
			place(showing);
		}
	});
})();`;

module.exports = { DEFAULT_AVATAR, avatarHtml, nameHtml, whoAttrs, PEOPLE_CSS, PEOPLE_SCRIPT };
