# Markdown Diff

Markdown diffs open as one rendered page, with removed text in red and added text in green, as GitHub's rich diff shows them.

## Requirements

- Git on your PATH.
- The Review Comments extension, which VS Code installs with this one.
- The GitHub CLI (`gh`), signed in, for a pull request's review comments.

## Keys

The keys as macOS has them. On Windows and Linux, Ctrl takes the place of Cmd.

| Key          | Command                      |
| ------------ | ---------------------------- |
| Alt+Down     | Next Change                  |
| Alt+Up       | Previous Change              |
| Enter        | markdownDiff.onEnter         |
| Tab          | markdownDiff.onTab           |
| Shift+Tab    | markdownDiff.onShiftTab      |
| Alt+F5       | Next Change                  |
| Shift+Alt+F5 | Previous Change              |
| Cmd+F        | Find                         |
| Cmd+G        | Find Next                    |
| Shift+Cmd+G  | Find Previous                |
| Alt+Cmd+C    | Toggle Match Case            |
| Alt+Cmd+W    | Toggle Match Whole Word      |
| Alt+Cmd+R    | Toggle Regular Expression    |
| Cmd+[        | Go Back to the Rendered Page |
| Cmd+]        | Go Forward to the Text       |
| Ctrl+-       | Go Back to the Rendered Page |
| Ctrl+Shift+- | Go Forward to the Text       |

## Settings

| Setting                     | Default | What it does                                                                                                                            |
| --------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `markdownDiff.openRendered` | `true`  | Open a Markdown diff as its rendered page instead of a text diff.                                                                       |
| `markdownDiff.renderHtml`   | `true`  | Draw an HTML file's diff, and a pull request's HTML file, whole, as a browser draws it, with its review comments in a column beside it. |

## License

MIT. See the LICENSE file.
