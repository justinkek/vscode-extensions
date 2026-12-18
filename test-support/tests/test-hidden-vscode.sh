#!/usr/bin/env bash
# Test: hidden VS Code keeps its profile in a folder short enough for macOS's
# socket path limit, whatever folder the run itself is given, and stopping it
# leaves no Better Terminal background process behind.
exec node "$(dirname "$0")/hidden-vscode.test.js"
