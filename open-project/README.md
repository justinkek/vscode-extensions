# Open Project

Open a project, a worktree of the current project, or a GitHub pull request from the browser in this window.

## Requirements

- Git on your PATH.
- The GitHub CLI (`gh`), signed in, to open a pull request in its own worktree.
- `git-worktrees-clean` for Clean Up Merged Worktrees.

## Keys

The keys as macOS has them. On Windows and Linux, Ctrl takes the place of Cmd.

| Key         | Command       |
| ----------- | ------------- |
| Cmd+Shift+O | Open Worktree |

With Disk Space and Cleanup installed too, removing a worktree prunes VS Code's storage of folders that are gone.

## Settings

| Setting                                 | Default                                            | What it does                                                                                       |
| --------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `openProject.searchFolders`             | `["~"]`                                            | Folders searched for repositories when the typed text matches no listed project.                   |
| `openProject.worktreeWorkspacesFolder`  | `"~/.local/share/vscode-worktrees"`                | Where the workspace files that open a linked worktree under its project's name are written.        |
| `openProject.worktreesCleanInstallHint` | `"brew install justinkek/tap/git-worktrees-clean"` | The command shown when git-worktrees-clean, which Clean Up Merged Worktrees runs, isn't installed. |

## License

MIT. See the LICENSE file.
