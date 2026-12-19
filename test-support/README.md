# Test support for the VS Code extensions

| File                                    | Use it for                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------------- |
| `fake-vscode.js`                        | Unit tests: a stand-in for the `vscode` module, run with plain `node`.             |
| `hidden-vscode.js`                      | Checking an extension in real VS Code, hidden: screenshots, clicks, hovers, menus. |
| `user-config.js`                        | Checks against your own `keybindings.json` and `settings.json`.                    |
| `../markdown-diff/tests/page-window.js` | The markdown page tests' hidden window, which loads a page with no extension.      |

## Running an extension in hidden VS Code

Start every real VS Code run through `hidden-vscode.js`. Never start the app or its "Code Tests" clone yourself.

```js
const { start } = require("<repo>/test-support/hidden-vscode.js");

const hidden = await start({
  extension: "<repo>/pull-requests", // --extensionDevelopmentPath; an array loads several
  tests: "/path/to/run.js", // exports run(); VS Code quits when it resolves
  folder: "/path/to/a/repo", // the folder the window opens, optional
  dir: "/tmp/my-run", // the run's own folder, emptied first
  settings: { "workbench.colorTheme": "Default Light Modern" },
  env: { PATH: `/path/to/stand-in/bin:${process.env.PATH}` },
  port: 9440, // the inspector's port, optional: left out, a free one is picked
});
await hidden.window("Input.dispatchMouseEvent", { type: "mouseMoved", x: 160, y: 190 });
await hidden.capture("/path/to/shot.png");
hidden.opened(); // [{ kind: "openExternal", target: "https://github.com/...", at: "..." }]
hidden.refused(); // ["gh api graphql -f query=..."]: each gh or git call the guard refused
await hidden.stop();
```

What it does:

1. Runs the "Code Tests" clone that `page-window.js` makes, so opening VS Code doesn't bring the test window forward.
2. Keeps the windows see-through, off the screen, out of reach of the mouse and keyboard, and still drawn, so `capture` works. The app you were in is brought back to the front.
3. Replaces Electron's `shell.openExternal`, `shell.openPath` and `shell.showItemInFolder` before VS Code's first window exists. A link, a Reveal in Finder or a file opened in another app is written to `opened.jsonl` in `dir` instead, and `opened()` returns it. Nothing reaches your browser or Finder, so clicking Open on GitHub in a run is safe.
4. Quits by itself after 3 minutes, or `quitAfterMs`.
5. Keeps VS Code's profile in a short folder under `/tmp`, returned as `userData`, whatever `dir` is. `stop` ends VS Code and every process it started, calls `stopBackground(userData)` of each loaded extension that has a `stop-background.js`, for what it keeps running after VS Code quits, waits for them to exit, then removes that folder, trying again while anything still writes there; it never throws. VS Code puts a socket in that folder, and macOS refuses a socket path of 104 characters or more. `dir` holds only `opened.jsonl`, `stderr.log` and the extensions folder, so it can be as long as you like.
6. Keeps a profile between runs when given one: `profile: userDataFolder()`, which `stop` leaves for you to remove. Leaving out `tests` starts a plain Extension Development Host, which reads that profile's saved state as a window reloading into another folder does; a test run's own saved state doesn't outlast it.

## Checking your own keys and settings

A few tests also check that a person's own VS Code files fit the extensions. They run when `VSCODE_USER_CONFIG_FOLDER` names a folder holding `keybindings.json`, `settings.json` and `tests/bindings.js`, and are left out otherwise.

## No run reaches GitHub

Every `gh` and `git` the run's extensions call goes through `guard-bin/`, which `start` puts first on PATH:

| Call                                                                                                          | What happens                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `gh ...`                                                                                                      | Runs the `gh` in a folder your `env.PATH` adds. With none, it exits 1 and prints `gh call not stubbed: gh ...` to `stderr.log`. |
| `git push`, `fetch`, `pull`, `ls-remote`, `clone` to an `https://`, `ssh://`, `git://` or `user@host:` remote | Exits 1 and prints `git push to a real remote refused: <address>`.                                                              |
| Any other `git`, or one to a remote on this machine                                                           | Runs your `git`, unless your `env.PATH` adds a folder with a `git` of its own.                                                  |

Each refusal is also written to `refused.log` in `dir`, and `refused()` returns them, so a test can check that nothing was refused.

To stub `gh`, put an executable `gh` in a folder and add that folder to the front of `env.PATH`:

```js
await start({ ..., env: { PATH: `/path/to/stand-in/bin:${process.env.PATH}` } });
```

VS Code started from its binary normally takes PATH from your login shell, which put your own `gh` back ahead of the stand-in. `start` passes `--force-disable-user-env`, so the window keeps the PATH the run gives it.

VS Code asks before opening a link to a domain it doesn't trust, and refuses that question in a test run, so test with `github.com` addresses.
