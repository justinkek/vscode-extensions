#!/usr/bin/env bash
# Test: a hidden comment or the environments you opened on the overview stay
# open as it's drawn again, in a hidden window of VS Code's own Electron.
exec node "$(dirname "$0")/redraw-keeps-open.test.js"
