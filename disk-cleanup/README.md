# Disk Space and Cleanup

The space free on the disk in the status bar, what fills it, and commands that clear caches and prune VS Code's storage of folders that are gone.

## What it does

- **Disk Space** in the status bar: the space free on the disk, and how much VS Code's workspace storage and the agent worktree folders of your repositories take. It turns yellow when space runs low and red when it's nearly gone. It is worked out a while after the window opens, then every 30 minutes and on each click.
- A click lists what fills the disk, from the disk usage script, and offers Prune VS Code Storage.
- **Prune VS Code Storage** deletes VS Code's workspace storage entries for folders that no longer exist, and says how much it freed. It also runs once a day, a minute after a window opens.
- **Clear Caches** lists the caches of package managers and tools that are there with their sizes, and clears the ones you pick, each with its own tool's command where it has one, after asking. A cache whose tool is still running is left out.

Each command is in the command palette under Storage Cleanup. A window under development or test looks at the disk and deletes nothing.

## Requirements

- macOS or Linux, with `bash`, `df` and `du`.
- `jq`, for the disk usage summary.

## Settings

| Setting                            | Default                    | What it does                                                                                                                                                                                      |
| ---------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `diskCleanup.repositoriesFolder`   | `"~/Desktop/Repositories"` | The folder holding your repositories. The disk space item sizes the agent worktree folder of each repository in it. Leave it empty to size none.                                                  |
| `diskCleanup.agentWorktreesFolder` | `".claude/worktrees"`      | Where an agent keeps its worktrees inside each repository, relative to the repository's folder.                                                                                                   |
| `diskCleanup.clearableCachesFile`  | unset                      | A JSON list of the caches Clear Caches offers. Unset, the list that comes with the extension is used, and so it is when the file is missing.                                                      |
| `diskCleanup.diskUsageScript`      | unset                      | A script whose output the Disk Space picker lists: a title line, then headings and indented size and folder rows. Unset, the one that comes with the extension runs. Leave it empty to list none. |
| `diskCleanup.storagePruneScript`   | unset                      | A script that deletes VS Code's workspaceStorage entries for folders that are gone, run with --apply. Unset, the one that comes with the extension runs. Leave it empty to turn the prune off.    |

A setting of the same name under `openProject.`, from before these commands moved here from Open Project, is still read while the `diskCleanup.` one is unset.

## License

MIT. See the LICENSE file.
