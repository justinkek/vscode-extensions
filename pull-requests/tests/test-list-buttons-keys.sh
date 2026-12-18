#!/usr/bin/env bash
# Test: Enter and Space on a pull request row's own button press it, in a
# hidden window of VS Code's own Electron.
exec node "$(dirname "$0")/list-buttons-keys.test.js"
