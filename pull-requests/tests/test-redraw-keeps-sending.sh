#!/usr/bin/env bash
# Test: the overview drawn again while a send is answered keeps its buttons
# off, in a hidden window of VS Code's own Electron.
exec node "$(dirname "$0")/redraw-keeps-sending.test.js"
