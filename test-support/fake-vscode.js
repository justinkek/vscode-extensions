// A stand-in for the vscode module, so the extensions' tests run in plain
// Node. It has only what the extensions use, and it records what they do:
// commands registered and run, settings changed, messages posted to pages,
// messages shown, documents opened. Each test makes a fresh one with
// fakeVscode() and loads the extension with load(), which also hands the
// extension stand-ins for any other module it requires.
const fs = require("fs");
const Module = require("module");
const path = require("path");

// Modules swapped while an extension loads, by the name it requires them by
let stubs = {};
const loader = Module._load;
Module._load = (request, ...rest) => (request in stubs ? stubs[request] : loader(request, ...rest));

// Loads the extension in `dir` afresh, its own files run again so no state is
// left from an earlier test, with `vscode` and any other `modules` swapped.
// One that depends on or works with another has that one activated first, with
// the same context, and its exports there to take, as in VS Code; alone: only
// itself.
function load(dir, vscode, modules = {}, { alone = false } = {}) {
	const loaded = fresh(dir, vscode, modules);
	const needs = alone ? [] : dependenciesOf(dir);
	if (!needs.length) return loaded;
	let first = [];
	const activate = (context) => {
		first = needs.map(([id, folder]) => [id, fresh(folder, vscode, modules)]);
		const exports = new Map(first.map(([id, extension]) => [id, extension.activate({ ...context })]));
		const before = vscode.extensions.getExtension;
		vscode.extensions.getExtension = (id) => (exports.has(id) ? { exports: exports.get(id) } : before(id));
		return loaded.activate(context);
	};
	const deactivate = () => Promise.all([loaded, ...first.map(([, extension]) => extension)].map((extension) => extension.deactivate && extension.deactivate()));
	return { ...loaded, activate, deactivate };
}
function fresh(dir, vscode, modules) {
	for (const file of Object.keys(require.cache)) if (file.startsWith(dir + path.sep)) delete require.cache[file];
	stubs = { vscode, ...modules };
	return require(path.join(dir, "extension.js"));
}
// The extensions of this folder that the one in `dir` depends on, or works
// with when both are installed, as [id, folder]
const WORKS_WITH = { "markdown-diff-kek": ["justinkek.review-comments-kek"] };
function foldersById() {
	const root = path.join(__dirname, "..");
	const found = new Map();
	for (const folder of fs.readdirSync(root)) {
		const file = path.join(root, folder, "package.json");
		if (!fs.existsSync(file)) continue;
		const { publisher, name } = JSON.parse(fs.readFileSync(file, "utf8"));
		if (publisher) found.set(`${publisher}.${name}`, path.join(root, folder));
	}
	return found;
}
function dependenciesOf(dir) {
	if (!fs.existsSync(path.join(dir, "package.json"))) return [];
	const { name, extensionDependencies = [] } = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
	const needed = [...extensionDependencies, ...(WORKS_WITH[name] || [])];
	if (!needed.length) return [];
	const folders = foldersById();
	return needed.filter((id) => folders.has(id)).map((id) => [id, folders.get(id)]);
}
// The package.json of the extension in `dir`, with what the extensions it
// depends on contribute beside its own
function manifest(dir) {
	const read = (folder) => JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
	const own = read(dir);
	for (const [, folder] of dependenciesOf(dir)) {
		const more = read(folder).contributes;
		for (const [key, value] of Object.entries(more)) {
			const had = own.contributes[key];
			if (Array.isArray(value)) own.contributes[key] = [...(had || []), ...value];
			else if (key === "menus") for (const [menu, items] of Object.entries(value)) had[menu] = [...(had[menu] || []), ...items];
			else if (key === "configuration") Object.assign(had.properties, value.properties);
			else own.contributes[key] = { ...had, ...value };
		}
	}
	return own;
}

// Sends to GitHub are made in the test's own process, where its stand-ins
// are, and never by one that has the real gh
globalThis[Symbol.for("dotfiles.shared.jobsInline")] = true;

// An event: on(listener) subscribes, fire(value) calls every listener.
class EventEmitter {
	constructor() {
		this.listeners = [];
		this.event = (listener) => {
			this.listeners.push(listener);
			return { dispose: () => (this.listeners = this.listeners.filter((l) => l !== listener)) };
		};
	}
	fire(value) {
		return Promise.all(this.listeners.map((l) => l(value)));
	}
	dispose() {}
}

class Uri {
	constructor(scheme, p, query = "", authority = "") {
		Object.assign(this, { scheme, authority, path: p, fsPath: p, query });
	}
	static file(p) {
		return new Uri("file", p);
	}
	static parse(s) {
		const m = s.match(/^([\w.+-]+):(?:\/\/([^/]*))?([^?]*)(?:\?(.*))?$/);
		return m ? new Uri(m[1], m[3], m[4] || "", m[2] || "") : new Uri("file", s);
	}
	static from({ scheme, authority, path: p, query }) {
		return new Uri(scheme, p, query, authority);
	}
	static joinPath(base, ...parts) {
		return new Uri(base.scheme, path.join(base.path, ...parts));
	}
	toString() {
		return `${this.scheme}://${this.authority}${this.path}${this.query ? `?${this.query}` : ""}`;
	}
}

class Position {
	constructor(line, character) {
		// As VS Code's does
		if (!(line >= 0)) throw new Error("Illegal argument: line must be non-negative");
		if (!(character >= 0)) throw new Error("Illegal argument: character must be non-negative");
		Object.assign(this, { line, character });
	}
	isBefore(p) {
		return this.line < p.line || (this.line === p.line && this.character < p.character);
	}
}

class Range {
	constructor(a, b, c, d) {
		[this.start, this.end] = a instanceof Position ? [a, b] : [new Position(a, b), new Position(c, d)];
		this.isSingleLine = this.start.line === this.end.line;
		this.isEmpty = this.isSingleLine && this.start.character === this.end.character;
	}
	contains(p) {
		return !p.isBefore(this.start) && !this.end.isBefore(p);
	}
}

class Selection extends Range {
	constructor(anchor, active) {
		super(anchor, active);
		Object.assign(this, { anchor, active });
	}
}

class Location {
	constructor(uri, range) {
		Object.assign(this, { uri, range });
	}
}

// Workspace edits as a list of { uri, range, text }
class WorkspaceEdit {
	constructor() {
		this.edits = [];
	}
	replace(uri, range, text, metadata) {
		this.edits.push({ uri, range, text, metadata });
	}
	get size() {
		return this.edits.length;
	}
}

class ThemeIcon {
	constructor(id, color) {
		this.id = id;
		this.color = color;
	}
}
ThemeIcon.File = new ThemeIcon("file");
ThemeIcon.Folder = new ThemeIcon("folder");
class TreeItem {
	constructor(label, collapsibleState) {
		this.label = label;
		this.collapsibleState = collapsibleState;
	}
}
class MarkdownString {
	constructor(value) {
		this.value = value;
	}
}
class FileDecoration {
	constructor(badge, tooltip, color) {
		Object.assign(this, { badge, tooltip, color });
	}
}
class ThemeColor {
	constructor(id) {
		this.id = id;
	}
}
class DocumentLink {
	constructor(range, target) {
		Object.assign(this, { range, target });
	}
}
class TabInputWebview {
	constructor(viewType) {
		this.viewType = viewType;
	}
}
class TabInputText {
	constructor(uri) {
		this.uri = uri;
	}
}
class TabInputTerminal {}
class TabInputCustom {
	constructor(uri, viewType) {
		Object.assign(this, { uri, viewType });
	}
}
class TabInputTextDiff {
	constructor(original, modified) {
		Object.assign(this, { original, modified });
	}
}

// An open document with this text: its lines, a range's text and the word at
// a position
function textDocument(uri, text, languageId = "plaintext") {
	const lines = text.split(/\r?\n/);
	const offset = (p) => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
	return {
		uri,
		languageId,
		isDirty: false,
		lineCount: lines.length,
		save: async () => true,
		getText: (range) => (range ? text.slice(offset(range.start), offset(range.end)) : text),
		lineAt: (n) => ({ text: lines[n] }),
		getWordRangeAtPosition: (p) => {
			for (const m of (lines[p.line] || "").matchAll(/\w+/g))
				if (m.index <= p.character && p.character <= m.index + m[0].length)
					return new Range(p.line, m.index, p.line, m.index + m[0].length);
		},
	};
}

// globalState and workspaceState
function memento(initial = {}) {
	const values = { ...initial };
	return {
		values,
		get: (key, fallback) => (key in values && values[key] !== undefined ? values[key] : fallback),
		update: async (key, value) => {
			values[key] = value;
		},
	};
}

// A fresh vscode stand-in. What the extension does is recorded on the
// returned object; what VS Code would answer is set on it before the test
// acts:
//   settings        "section.key" -> value, read and written by getConfiguration
//   commandResults  command id -> function answering executeCommand for
//                   commands the extension didn't register
//   answers         queue of replies to show*Message, showQuickPick (a
//                   function of the items for a quick pick), showInputBox,
//                   showOpenDialog and showSaveDialog
//   files           paths that exist, for workspace.fs.stat; documents are
//                   read from disk
const QUICK_PICK_OPTIONS = new Set(["title", "placeHolder", "canPickMany", "matchOnDescription", "matchOnDetail", "ignoreFocusOut", "onDidSelectItem"]);

function fakeVscode({ appRoot = "/app", folders = [], settings = {} } = {}) {
	const commands = new Map();
	const tabs = new EventEmitter();
	const tabGroups = new EventEmitter();
	const saved = new EventEmitter();
	const changed = new EventEmitter();
	const activeEditor = new EventEmitter();
	const selection = new EventEmitter();
	const windowState = new EventEmitter();
	const visibleEditors = new EventEmitter();
	const visibleRanges = new EventEmitter();
	const closed = new EventEmitter();
	const openedDocument = new EventEmitter();

	const fake = {
		settings: { ...settings },
		settingUpdates: [],
		commandResults: {},
		executed: [],
		messages: [],
		answers: [],
		// Status bar messages, as setStatusBarMessage shows them
		status: [],
		quickPicks: [],
		inputBoxes: [],
		panels: [],
		// Progress shown, as withProgress was given it
		progress: [],
		shown: [],
		opened: [],
		statusBarItems: [],
		uriHandlers: [],
		linkProviders: [],
		codeLensProviders: [],
		// { selector, provider, triggers } for each completion provider
		completionProviders: [],
		pasteProviders: [],
		dropProviders: [],
		contentProviders: [],
		appliedEdits: [],
		decorations: [],
		files: new Set(),
		closedTabs: [],
		customEditors: {},
		// Tree views by id: { provider, visible, message, fireVisible(visible) }
		treeViews: {},
		// File decoration providers, as registered
		fileDecorationProviders: [],
		// Opens a file in a custom editor, as VS Code does: a new panel the
		// provider fills in. Resolves with the panel once the provider is done.
		openCustomEditor: async (viewType, uri) => {
			const document = await fake.vscode.workspace.openTextDocument(uri);
			const panel = webviewPanel(viewType, path.basename(uri.path));
			panel.webview.options = {};
			await fake.customEditors[viewType].resolveCustomTextEditor(document, panel);
			return panel;
		},
		clipboardText: "",
		// Comment controllers, as made; installed extensions by id
		commentControllers: [],
		installed: {},
		// The editors in view changed: the test sets window.visibleTextEditors
		fireVisibleEditors: () => visibleEditors.fire(fake.vscode.window.visibleTextEditors),
		// Fires an event as VS Code would
		fireTabsChanged: (e) => tabs.fire({ opened: [], closed: [], changed: [], ...e }),
		// A document saved, or its text changed (dirty when unsaved edits)
		fireSaved: (document) => saved.fire(document),
		fireChanged: (document, isDirty = false) => changed.fire({ document: { ...document, isDirty } }),
		// A document opened or closed, as VS Code reports it
		fireOpened: (document) => openedDocument.fire(document),
		fireClosed: (document) => closed.fire(document),
		fireActiveEditor: (editor) => activeEditor.fire(editor),
		fireSelection: (e) => selection.fire(e),
		fireVisibleRanges: (e) => visibleRanges.fire(e),
		fireWindowState: (e) => (Object.assign(fake.vscode.window.state, e), windowState.fire(e)),
		run: (id, ...args) => {
			if (!commands.has(id)) throw new Error(`No command ${id}`);
			return commands.get(id)(...args);
		},
		registered: () => [...commands.keys()],
	};

	const answer = (items) => {
		const next = fake.answers.shift();
		return typeof next === "function" ? next(items) : next;
	};
	const message =
		(level) =>
		async (text, ...rest) => {
			const options = rest[0] && typeof rest[0] === "object" && !Array.isArray(rest[0]) ? rest.shift() : undefined;
			fake.messages.push({ level, text, options, items: rest });
			return level === "info" && !rest.length ? undefined : answer(rest);
		};

	const configuration = (section) => {
		const full = (key) => (section ? `${section}.${key}` : key);
		return {
			get: (key, fallback) => (full(key) in fake.settings ? fake.settings[full(key)] : fallback),
			inspect: (key) => ({ globalValue: fake.settings[full(key)] }),
			update: async (key, value, target) => {
				fake.settingUpdates.push({ key: full(key), value, target });
				if (value === undefined) delete fake.settings[full(key)];
				else fake.settings[full(key)] = value;
			},
		};
	};

	// A webview page. receive(msg) is the page posting a message; the
	// returned promise settles once the extension's handler has.
	const webviewPanel = (viewType, title, column, options) => {
		const received = new EventEmitter();
		const viewState = new EventEmitter();
		const disposed = new EventEmitter();
		const panel = {
			viewType,
			title,
			column,
			options,
			posted: [],
			disposed: false,
			visible: true,
			webview: {
				html: "",
				// As VS Code does, a closed page refuses messages
				postMessage: async (msg) => {
					if (panel.disposed) throw new Error("Webview is disposed");
					panel.posted.push(msg);
					return true;
				},
				onDidReceiveMessage: received.event,
				asWebviewUri: (uri) => Uri.parse(`webview:${uri.path}`),
			},
			onDidDispose: disposed.event,
			dispose: () => {
				if (panel.disposed) return;
				panel.disposed = true;
				disposed.fire();
			},
			revealed: 0,
			reveal: () => panel.revealed++,
			onDidChangeViewState: viewState.event,
			// The test makes the page active or not with setActive()
			active: true,
			setActive: (on) => {
				panel.active = on;
				viewState.fire({ webviewPanel: panel });
			},
			receive: (msg) => received.fire(msg),
		};
		// As VS Code does, a closed page throws on these, before any message
		// is sent; the test reads what was there through `kept`
		panel.viewColumn = column && typeof column === "object" ? column.viewColumn : column;
		panel.kept = {};
		for (const name of ["webview", "visible", "active", "viewColumn"]) {
			panel.kept[name] = panel[name];
			Object.defineProperty(panel, name, {
				get: () => {
					if (panel.disposed) throw new Error("Webview is disposed");
					return panel.kept[name];
				},
				set: (value) => (panel.kept[name] = value),
				enumerable: true,
			});
		}
		fake.panels.push(panel);
		return panel;
	};

	// A quick pick. The test types with setValue(), presses a row's button
	// with triggerButton() and picks with accept().
	const quickPick = () => {
		const value = new EventEmitter();
		const accept = new EventEmitter();
		const hide = new EventEmitter();
		const button = new EventEmitter();
		const active = new EventEmitter();
		const titleButton = new EventEmitter();
		const qp = {
			items: [],
			selectedItems: [],
			busy: false,
			visible: false,
			disposed: false,
			onDidChangeValue: value.event,
			onDidAccept: accept.event,
			onDidHide: hide.event,
			onDidTriggerItemButton: button.event,
			onDidChangeActive: active.event,
			onDidTriggerButton: titleButton.event,
			show: () => (qp.visible = true),
			hide: () => {
				qp.visible = false;
				hide.fire();
			},
			dispose: () => (qp.disposed = true),
			setValue: (v) => {
				qp.value = v;
				return value.fire(v);
			},
			accept: (item) => {
				qp.selectedItems = [item];
				return accept.fire();
			},
			triggerTitleButton: (b) => titleButton.fire(b || qp.buttons[0]),
			triggerButton: (item, b) => button.fire({ item, button: b || item.buttons[0] }),
		};
		fake.quickPicks.push(qp);
		return qp;
	};

	fake.vscode = {
		Uri,
		Position,
		Range,
		Selection,
		Location,
		WorkspaceEdit,
		ThemeIcon,
		ThemeColor,
		FileDecoration,
		TreeItem,
		MarkdownString,
		TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
		TreeItemCheckboxState: { Unchecked: 0, Checked: 1 },
		DocumentLink,
		EventEmitter,
		TabInputWebview,
		TabInputText,
		TabInputTerminal,
		TabInputCustom,
		TabInputTextDiff,
		ConfigurationTarget: { Global: 1, Workspace: 2 },
		ViewColumn: { Active: -1 },
		QuickPickItemKind: { Separator: -1, Default: 0 },
		StatusBarAlignment: { Left: 1, Right: 2 },
		ProgressLocation: { Window: 10, Notification: 15 },
		TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2, Command: 3 },
		TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
		ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
		env: {
			appRoot,
			clipboard: { readText: async () => fake.clipboardText, writeText: async (text) => void (fake.clipboardText = text) },
			openExternal: async (uri) => {
				fake.opened.push(uri.toString());
				return true;
			},
		},
		commands: {
			registerCommand: (id, fn) => {
				commands.set(id, fn);
				return { dispose: () => commands.delete(id) };
			},
			executeCommand: async (id, ...args) => {
				if (commands.has(id)) return commands.get(id)(...args);
				fake.executed.push(args.length ? [id, ...args] : id);
				const result = fake.commandResults[id];
				return typeof result === "function" ? result(...args) : result;
			},
		},
		workspace: {
			workspaceFolders: folders.map((f, index) => ({ uri: typeof f === "string" ? Uri.file(f) : f, index })),
			// The open folder holding a file, if any
			getWorkspaceFolder(uri) {
				return this.workspaceFolders.find((f) => uri.scheme === "file" && uri.fsPath.startsWith(f.uri.fsPath + "/"));
			},
			getConfiguration: configuration,
			textDocuments: [],
			fs: {
				stat: async (uri) => {
					if (!fake.files.has(uri.fsPath)) throw new Error(`No such file: ${uri.fsPath}`);
					return {};
				},
				readFile: async (uri) => fs.promises.readFile(uri.fsPath),
			},
			// A provider's text for its scheme, else the file on disk
			onDidSaveTextDocument: saved.event,
			onDidOpenTextDocument: openedDocument.event,
			onDidChangeTextDocument: changed.event,
			openTextDocument: async (uri) => {
				const own = fake.contentProviders.find((c) => c.scheme === uri.scheme);
				const text = own ? await own.provider.provideTextDocumentContent(uri) : fs.readFileSync(uri.fsPath, "utf8");
				return textDocument(uri, text);
			},
			asRelativePath: (uri) => {
				const p = typeof uri === "string" ? uri : uri.fsPath;
				const root = folders[0];
				return root && p.startsWith(root + "/") ? p.slice(root.length + 1) : p;
			},
			registerTextDocumentContentProvider: (scheme, provider) => {
				fake.contentProviders.push({ scheme, provider });
				return { dispose() {} };
			},
			applyEdit: async (edit) => {
				fake.appliedEdits.push(edit);
				return true;
			},
		},
		window: {
			activeTerminal: undefined,
			activeTextEditor: undefined,
			activeColorTheme: { kind: 2 },
			// The test sets activeTabGroup.activeTab to the tab in front
			tabGroups: {
				all: [],
				activeTabGroup: { activeTab: undefined },
				onDidChangeTabs: tabs.event,
				onDidChangeTabGroups: tabGroups.event,
				close: async (list) => fake.closedTabs.push(...list),
			},
			onDidChangeActiveTextEditor: activeEditor.event,
			onDidChangeTextEditorSelection: selection.event,
			onDidChangeTextEditorVisibleRanges: visibleRanges.event,
			onDidChangeWindowState: windowState.event,
			// fireWindowState changes it
			state: { focused: true },
			onDidChangeVisibleTextEditors: visibleEditors.event,
			showInformationMessage: message("info"),
			showWarningMessage: message("warning"),
			showErrorMessage: message("error"),
			setStatusBarMessage: (text) => (fake.status.push(text), { dispose() {} }),
			// An option VS Code doesn't know is refused, and a pick without
			// canPickMany answers one item, as VS Code does
			showQuickPick: async (items, options) => {
				const unknown = Object.keys(options || {}).filter((k) => !QUICK_PICK_OPTIONS.has(k));
				if (unknown.length) throw new Error(`showQuickPick has no option ${unknown.join(", ")}`);
				fake.messages.push({ level: "quickPick", items, options });
				const picked = await answer(items);
				return Array.isArray(picked) && !options?.canPickMany ? picked[0] : picked;
			},
			// Answered from answers, as a quick pick is
			showOpenDialog: async (options) => {
				fake.messages.push({ level: "openDialog", options });
				return answer();
			},
			showSaveDialog: async (options) => {
				fake.messages.push({ level: "saveDialog", options });
				return answer();
			},
			showInputBox: async (options) => {
				fake.messages.push({ level: "inputBox", options });
				return answer();
			},
			createQuickPick: quickPick,
			// An input box drives as a quick pick does: setValue, accept, hide
			createInputBox: () => {
				const box = quickPick();
				fake.inputBoxes.push(box);
				return box;
			},
			showTextDocument: async (doc, options) => {
				fake.shown.push({ uri: doc.uri || doc, options });
				const document = doc.uri ? doc : { uri: doc };
				return { document, setDecorations: (type, ranges) => fake.decorations.push({ document, ranges }) };
			},
			// VS Code reports the page's tab opening once the panel is made
			// A custom editor's provider; the test opens a file in it with
			// openCustomEditor()
			registerCustomEditorProvider: (viewType, provider) => {
				fake.customEditors[viewType] = provider;
				return { dispose() {} };
			},
			createWebviewPanel: (viewType, ...rest) => {
				const panel = webviewPanel(viewType, ...rest);
				fake.fireTabsChanged({ opened: [{ input: new TabInputWebview(`mainThreadWebview-${viewType}`) }] });
				return panel;
			},
			registerFileDecorationProvider: (provider) => {
				fake.fileDecorationProviders.push(provider);
				return { dispose() {} };
			},
			createTreeView: (id, { treeDataProvider, ...options }) => {
				const visibility = new EventEmitter();
				const expanded = new EventEmitter();
				const checkboxes = new EventEmitter();
				const view = {
					provider: treeDataProvider,
					options,
					visible: false,
					message: undefined,
					onDidChangeVisibility: visibility.event,
					fireVisible: (visible) => ((view.visible = visible), visibility.fire({ visible })),
					onDidExpandElement: expanded.event,
					// A row expanded, as by clicking its arrow
					fireExpand: (element) => expanded.fire({ element }),
					onDidChangeCheckboxState: checkboxes.event,
					// Rows' boxes ticked or not: [[element, state], ...]
					fireCheckbox: (items) => checkboxes.fire({ items }),
					// Rows revealed, as [element, options], the last selected
					selection: [],
					revealed: [],
					reveal: async (element, revealOptions = {}) => {
						view.revealed.push([element, revealOptions]);
						if (revealOptions.select !== false) view.selection = [element];
					},
					dispose() {},
				};
				fake.treeViews[id] = view;
				return view;
			},
			createStatusBarItem: (id, alignment, priority) => {
				const item = { id, alignment, priority, visible: false, show: () => (item.visible = true), hide: () => (item.visible = false), dispose() {} };
				fake.statusBarItems.push(item);
				return item;
			},
			createTextEditorDecorationType: () => ({ dispose() {} }),
			registerUriHandler: (handler) => {
				fake.uriHandlers.push(handler);
				return { dispose() {} };
			},
			withProgress: (options, task) => (fake.progress.push(options), task({ report() {} })),
		},
		languages: {
			registerCodeLensProvider: (selector, provider) => {
				fake.codeLensProviders.push({ selector, provider });
				return { dispose() {} };
			},
			registerDocumentLinkProvider: (selector, provider) => {
				fake.linkProviders.push(provider);
				return { dispose() {} };
			},
			setTextDocumentLanguage: async (doc, languageId) => Object.assign(doc, { languageId }),
			registerCompletionItemProvider: (selector, provider, ...triggers) => {
				fake.completionProviders.push({ selector, provider, triggers });
				return { dispose() {} };
			},
			registerDocumentPasteEditProvider: (selector, provider, metadata) => {
				fake.pasteProviders.push({ selector, provider, metadata });
				return { dispose() {} };
			},
			registerDocumentDropEditProvider: (selector, provider, metadata) => {
				fake.dropProviders.push({ selector, provider, metadata });
				return { dispose() {} };
			},
		},
		// Edit kinds as their dotted names
		DocumentDropOrPasteEditKind: {
			Empty: {
				value: "",
				append: (...parts) => ({ value: parts.join(".") }),
			},
		},
		DocumentPasteEdit: class {
			constructor(insertText, title, kind) {
				Object.assign(this, { insertText, title, kind });
			}
		},
		DocumentDropEdit: class {
			constructor(insertText, title, kind) {
				Object.assign(this, { insertText, title, kind });
			}
		},
		CodeLens: class {
			constructor(range, command) {
				Object.assign(this, { range, command });
			}
		},
		CompletionItem: class {
			constructor(label, kind) {
				Object.assign(this, { label, kind });
			}
		},
		CompletionItemKind: { User: 18 },
		// Extensions other than the one under test, by id, set by the test
		extensions: { all: [], getExtension: (id) => fake.installed[id] },
		CommentMode: { Editing: 0, Preview: 1 },
		CommentThreadCollapsibleState: { Collapsed: 0, Expanded: 1 },
		CommentThreadState: { Unresolved: 0, Resolved: 1 },
		comments: {
			// A comment controller; its threads are recorded on it as made, and
			// a disposed thread leaves the list
			createCommentController: (id, label) => {
				const controller = {
					id,
					label,
					threads: [],
					createCommentThread: (uri, range, comments) => {
						const thread = { uri, range, comments, disposed: false };
						thread.dispose = () => {
							thread.disposed = true;
							controller.threads = controller.threads.filter((t) => t !== thread);
						};
						controller.threads.push(thread);
						return thread;
					},
					dispose() {},
				};
				fake.commentControllers.push(controller);
				return controller;
			},
		},
	};
	fake.vscode.workspace.onDidCloseTextDocument = closed.event;
	fake.vscode.window.visibleTextEditors = [];
	return fake;
}

// The `context` VS Code passes to activate
function fakeContext({ globalState = {}, workspaceState = {}, globalStorage = "/data/User/globalStorage/ext" } = {}) {
	return {
		subscriptions: [],
		globalState: memento(globalState),
		workspaceState: memento(workspaceState),
		globalStorageUri: { fsPath: globalStorage },
	};
}

// Lets the extension's promises that nobody awaits run to the end
async function settle(rounds = 10) {
	for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve));
}

// Waits until ready() holds, checking every 10ms, and gives up after `ms` so
// that a check that never comes true fails instead of hanging. The limit
// leaves room for a machine running the whole suite at once: a check that
// comes true returns as soon as it does.
const UNTIL_MS = 30000;
async function until(ready, ms = UNTIL_MS) {
	for (const start = Date.now(); !ready() && Date.now() - start < ms; ) await new Promise((resolve) => setTimeout(resolve, 10));
}

// Prints one line per check and counts them; done() prints the total and
// exits with 1 if any failed.
function checker() {
	let pass = 0;
	let fail = 0;
	let done = false;
	// A run that ends before done(), such as one awaiting a promise that never
	// settles, fails instead of exiting 0 with the checks after it never run
	process.on("exit", (code) => {
		if (done || code) return;
		console.log(`\n${pass} passed, ${fail} failed - stopped before the end`);
		process.exitCode = 1;
	});
	const check = (label, actual, expected) => {
		const ok = JSON.stringify(actual) === JSON.stringify(expected);
		ok ? pass++ : fail++;
		console.log(
			ok ? `  OK  ${label}` : `  KO  ${label} - got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
		);
	};
	check.ok = (label, ok, detail = "") => {
		ok ? pass++ : fail++;
		console.log(`  ${ok ? "OK" : "KO"}  ${label}${ok ? "" : ` - ${detail}`}`);
	};
	check.done = (extra = "") => {
		done = true;
		console.log(`\n${pass} passed, ${fail} failed${extra}`);
		process.exit(fail ? 1 : 0);
	};
	return check;
}

module.exports = { fakeVscode, fakeContext, textDocument, load, manifest, settle, until, UNTIL_MS, checker };
