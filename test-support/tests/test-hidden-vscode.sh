#!/usr/bin/env bash
# Test: hidden VS Code keeps its profile in a folder short enough for macOS's
# socket path limit, whatever folder the run itself is given, and stopping it
# has each extension end what it keeps running after VS Code quits.
exec node "$(dirname "$0")/hidden-vscode.test.js"
