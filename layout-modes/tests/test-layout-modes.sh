#!/usr/bin/env bash
# Test: Layout Modes' editor, source control and view modes run the
# right workbench commands, are remembered and replayed, and follow what you
# open or click, tested in Node with a stand-in for VS Code.
exec node "$(dirname "$0")/layout-modes.test.js"
