# Open Project

Open a project, a worktree of the current project, or a GitHub pull request from the browser in this window.

## Requirements

- Git on your PATH.
- The GitHub CLI (`gh`), signed in, to open a pull request in its own worktree.
- `git-worktrees-clean` for Clean Up Merged Worktrees.
- Copy File works on macOS only.

## Keys

The keys as macOS has them. On Windows and Linux, Ctrl takes the place of Cmd.

| Key         | Command       |
| ----------- | ------------- |
| Cmd+Shift+O | Open Worktree |

## Settings

| Setting                                 | Default                                            | What it does                                                                                                                                            |
| --------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openProject.searchFolders`             | `["~"]`                                            | Folders searched for repositories when the typed text matches no listed project.                                                                        |
| `openProject.repositoriesFolder`        | `"~/Desktop/Repositories"`                         | The folder holding your repositories. The disk space item sizes the agent worktree folder of each repository in it. Leave it empty to size none.        |
| `openProject.agentWorktreesFolder`      | `".claude/worktrees"`                              | Where an agent keeps its worktrees inside each repository, relative to the repository's folder.                                                         |
| `openProject.worktreeWorkspacesFolder`  | `"~/.local/share/vscode-worktrees"`                | Where the workspace files that open a linked worktree under its project's name are written.                                                             |
| `openProject.clearableCachesFile`       | `"~/.scripts/clearable-caches.json"`               | A JSON list of the caches Clear Caches offers. When the file is missing, the list that comes with the extension is used.                                |
| `openProject.diskUsageScript`           | `"~/.scripts/disk-usage"`                          | A script whose output the Disk Space picker lists: a title line, then headings and indented size and folder rows. Leave it empty to list none.          |
| `openProject.storagePruneScript`        | `"~/.scripts/vscode-storage-prune"`                | A script that deletes VS Code's workspaceStorage entries for folders that are gone, run with --apply. Leave it empty to turn Prune VS Code Storage off. |
| `openProject.worktreesCleanInstallHint` | `"brew install justinkek/tap/git-worktrees-clean"` | The command shown when git-worktrees-clean, which Clean Up Merged Worktrees runs, isn't installed.                                                      |

## License

MIT. See the LICENSE file.
