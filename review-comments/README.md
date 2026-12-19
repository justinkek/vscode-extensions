# Review Comments

A pull request's review threads in VS Code's comment boxes on text files and diffs, and in a list in the bottom panel.

## Requirements

- Git on your PATH.
- The GitHub CLI (`gh`), signed in.

## Keys

The keys as macOS has them. On Windows and Linux, Ctrl takes the place of Cmd.

| Key          | Command                      |
| ------------ | ---------------------------- |
| Alt+F9       | Next Unresolved Comment      |
| Shift+Alt+F9 | Previous Unresolved Comment  |
| E            | Edit Focused Comment         |
| D            | Delete Focused Comment       |
| C            | Copy Link to Focused Comment |

## Settings

| Setting                       | Default  | What it does                                                                                                                   |
| ----------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `reviewComments.textComments` | `"auto"` | Show the pull request's review threads in VS Code's comment boxes on text files and diffs. Takes effect after a window reload. |

## License

MIT. See the LICENSE file.
