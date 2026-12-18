#!/usr/bin/env bash
# Test: a file pasted into the overview's comment box gets its link even when
# the page is drawn again while it uploads, in a hidden window of VS Code's
# own Electron.
exec node "$(dirname "$0")/upload-redraw.test.js"
