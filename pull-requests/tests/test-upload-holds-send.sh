#!/usr/bin/env bash
# Test: a comment box's send buttons are off while a file uploads into it, in
# a hidden window of VS Code's own Electron.
exec node "$(dirname "$0")/upload-holds-send.test.js"
