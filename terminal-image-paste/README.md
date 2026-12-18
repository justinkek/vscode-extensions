# Terminal Image Paste

Cmd+V in the terminal types the paths of copies of files copied in Finder, kept in a folder a sandboxed agent may read (terminalImagePaste.pasteFolder), and sends Ctrl+V when the clipboard holds an image and no text, so tools that read images on Ctrl+V (pi, Claude Code) get it.

## Requirements

- macOS. On other platforms the extension does nothing and the terminal's own paste runs.

## Keys

The keys as macOS has them. On Windows and Linux, Ctrl takes the place of Cmd.

| Key   | Command |
| ----- | ------- |
| Cmd+V | Paste   |

## Settings

| Setting                          | Default                           | What it does                                                                                                                                             |
| -------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `terminalImagePaste.pasteFolder` | `"~/.local/state/terminal-paste"` | Where copies of files copied in Finder are kept for a week, so a sandboxed agent in the terminal may read them. Point it at a folder the agent may read. |

## License

MIT. See the LICENSE file.
