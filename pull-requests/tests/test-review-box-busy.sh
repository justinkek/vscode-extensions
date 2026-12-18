#!/usr/bin/env bash
# Test: the overview's review and merge buttons say they're working, in a
# hidden window of VS Code's own Electron.
exec node "$(dirname "$0")/review-box-busy.test.js"
