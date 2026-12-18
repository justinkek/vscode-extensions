# Better Search

Find All References and Find in Files with the results listed above a preview, like IntelliJ.

## Keys

The keys as macOS has them. On Windows and Linux, Ctrl takes the place of Cmd.

| Key         | Command          |
| ----------- | ---------------- |
| Cmd+Shift+F | Find in Files    |
| Cmd+Shift+R | Replace in Files |

## Settings

| Setting                           | Default                                                                                                                                   | What it does                                                                                                                                                                                   |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `betterSearch.testFiles`          | `["**/test/**","**/tests/**","**/__tests__/**","*Test.*","*Tests.*","*Spec.*","*.test.*","*.spec.*","test_*.py","*_test.py","*_test.go"]` | Files whose references are tinted green, like IntelliJ's test files. `**` spans folders, `*` stays within one name; a pattern without `/` matches the file name only.                          |
| `betterSearch.showImports`        | `false`                                                                                                                                   | List references on import lines. Off by default, like IntelliJ with import statements hidden.                                                                                                  |
| `betterSearch.importPattern`      | `"^\\s*(import\\b\|from\\s+\\S+\\s+import\\b\|using\\s\|#\\s*include\\b\|use\\s\|require\\s*\\()"`                                        | Regular expression for an import line, tested against the reference's whole line. The default covers Java, Groovy, Kotlin, Scala, TypeScript, JavaScript, Python, C#, C and C++, Rust and PHP. |
| `betterSearch.parallelReads`      | `0`                                                                                                                                       | How many referenced files are read at once to show their lines. `0` reads them all at once.                                                                                                    |
| `betterSearch.codeColour`         | `"grammar"`                                                                                                                               | How each reference's code is coloured in the list.                                                                                                                                             |
| `betterSearch.includeDeclaration` | `false`                                                                                                                                   | List the reference you started from (usually the declaration) among the references. Off by default, like IntelliJ's usages.                                                                    |

## License

MIT. See the LICENSE file.
