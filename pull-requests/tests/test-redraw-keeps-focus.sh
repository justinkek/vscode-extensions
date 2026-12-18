#!/usr/bin/env bash
# Test: the overview drawn again leaves the focus as it
# was, in a hidden window of VS Code's own Electron.
exec node "$(dirname "$0")/redraw-keeps-focus.test.js"
