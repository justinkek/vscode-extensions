#!/usr/bin/env bash
# Test: the find box on the overview and the Actions page, in a hidden window
# of VS Code's own Electron.
exec node "$(dirname "$0")/find-in-pages.test.js"
