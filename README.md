# VS Code extensions

Extensions for reviewing pull requests, browsing git history and working in VS Code. Each one is published on its own to the VS Code Marketplace under the `justinkek` publisher, with `(Kek)` after its name, and the extension pack installs them all.

| Extension | What it does |
| --- | --- |
| [Better Git](better-git) | A Commits view of its own in the activity bar, grouped by day with each commit's avatars, checks and pull request, with a lane graph, search and author and date filters: click one to see its changes, drag to reorder them, and right-click to squash, edit a message, reset, revert, cherry-pick or branch from them, with Undo. Right-click a line number to annotate the file with each line's date and author, or a file to show its history, whose diffs open at the line you were on. |
| [Better Search](better-search) | Find All References and Find in Files with the results listed above a preview of the file. |
| [Disk Space and Cleanup](disk-cleanup) | The space free on the disk in the status bar, what fills it, and commands that clear caches and prune VS Code's storage of folders that are gone. |
| [Fold Levels](fold-levels) | Fold everything, then unfold one level at a time. |
| [HTML Preview](html-preview) | An HTML file opens as Microsoft's Live Preview instead of its code, and the preview's Show source button opens the code. |
| [Layout Modes](layout-modes) | Editor, source control and side bar view modes, kept the same in every folder and worktree. |
| [Markdown Diff](markdown-diff) | Markdown diffs open as one rendered page, with removed text in red and added text in green, and changed words marked inside a paragraph. |
| [Markdown Lists](markdown-lists) | Enter continues a Markdown list and renumbers it, Tab nests an item in a comment box, and lettered lists are coloured as numbered ones are. |
| [Open Project](open-project) | Open a project, a worktree of the current project, or a GitHub pull request from the browser in this window. |
| [PDF Viewer](pdf-viewer) | A PDF file opens as its pages, drawn by Mozilla's PDF.js, with text you can select, copy and find, instead of VS Code's binary file message. |
| [Pull Requests](pull-requests) | The repository's open pull requests in the side bar, and this branch's pull request with its files and commits, shown at once from the last answer and asked of GitHub again in the background. |
| [Review Comments](review-comments) | A pull request's review threads in VS Code's comment boxes on text files and diffs, and in a list in the bottom panel. |
| [Terminal Image Paste](terminal-image-paste) | Cmd+V in the terminal types the paths of copies of files copied in Finder, kept in a folder a sandboxed agent may read (terminalImagePaste.pasteFolder), and sends Ctrl+V when the clipboard holds an image and no text, so terminal tools that read an image on Ctrl+V get it. |

## Working on them

Each extension is a folder of plain JavaScript that VS Code loads as it is, with no build step. Code that several of them use is in `shared/`. Markdown Diff, PDF Viewer and the release build need their npm packages: run `npm ci --ignore-scripts` in `markdown-diff/`, `pdf-viewer/` and `release/`, or `./package-all`, which does it for all three.

- `./scripts/run-tests` runs every test. A path after it keeps only the tests under that folder, and `--changed` keeps only the ones for the files changed since `origin/main`.
- `./scripts/check-github-queries` sends each query the extensions ask GitHub to a real pull request of this repository, through your `gh` sign-in. It only reads. Run it after adding or changing a query.
- `test-support/README.md` says how to check an extension in a VS Code window that stays hidden.

## Releasing

Build every extension into a `.vsix` with `./package-all`.

Pushing a tag that starts with `v` runs `.github/workflows/release.yml`, which builds every extension, checks that no other publisher has any of their names, and publishes each one to the Marketplace through trusted publishing, with no access token. A version already on the Marketplace is skipped, so bump an extension's `version` to release it. A new extension goes in `RELEASED` in `release/build.js`, in `release/pack/package.json` and in `release/publish-order.txt`, the last two by the `name` in its `package.json`. That name ends in `-kek` where another publisher already has the plain one, so it can differ from the folder's. `node release/check-marketplace-names.js` runs the name check on its own, and names after it are checked instead of the publish order. It reads the Marketplace's search, so it can miss a name the search does not list, such as one held by a hidden extension.

MIT licensed.
