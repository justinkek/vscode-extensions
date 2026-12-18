# VS Code extensions

Extensions for reviewing pull requests, browsing git history and working in VS Code. Each one is published on its own to the VS Code Marketplace under the `justinkek` publisher, and the extension pack installs them all.

| Extension | What it does |
| --- | --- |
| [Better Git](better-git) | A Commits view of its own in the activity bar, drawn as GitHub draws commits, with a lane graph, search and author and date filters: click one to see its changes, drag to reorder them, and right-click to squash, edit a message, reset, revert, cherry-pick or branch from them, with Undo. Right-click a line number to annotate the file with each line's date and author, as IntelliJ does, or a file to show its history, whose diffs open at the line you were on. |
| [Better Search](better-search) | Find All References and Find in Files with the results listed above a preview, like IntelliJ. |
| [Fold Levels](fold-levels) | Fold everything, then unfold one level at a time. |
| [HTML Preview](html-preview) | An HTML file opens as Microsoft's Live Preview instead of its code, and the preview's Show source button opens the code. |
| [Layout Modes](layout-modes) | Editor, source control and side bar view modes, kept the same in every folder and worktree. |
| [Markdown Diff](markdown-diff) | Markdown diffs open as one rendered page, with removed text in red and added text in green, as GitHub's rich diff shows them. |
| [Open Project](open-project) | Open a project, a worktree of the current project, or a GitHub pull request from the browser in this window. |
| [PDF Viewer](pdf-viewer) | A PDF file opens as its pages, drawn by Mozilla's PDF.js, with text you can select, copy and find, instead of VS Code's binary file message. |
| [Pull Requests](pull-requests) | The repository's open pull requests in the side bar, and this branch's pull request with its files and commits, shown at once from the last answer and asked of GitHub again in the background. |
| [Review Comments](review-comments) | A pull request's review threads in VS Code's comment boxes on text files and diffs, and in a list in the bottom panel. |
| [Terminal Image Paste](terminal-image-paste) | Cmd+V in the terminal types the paths of copies of files copied in Finder, kept in a folder a sandboxed agent may read (terminalImagePaste.pasteFolder), and sends Ctrl+V when the clipboard holds an image and no text, so tools that read images on Ctrl+V (pi, Claude Code) get it. |

Build every extension into a `.vsix` with `./package-all` (it needs `npm ci` in `release/` first).

Pushing a tag that starts with `v` runs `.github/workflows/release.yml`, which builds every extension and publishes each one to the Marketplace through trusted publishing, with no access token. A version already on the Marketplace is skipped, so bump an extension's `version` to release it.

MIT licensed.
