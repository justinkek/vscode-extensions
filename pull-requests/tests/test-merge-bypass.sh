#!/usr/bin/env bash
# Test: the overview's merge box offers GitHub's bypass rules box to who may
# merge past the branch's rules, in a hidden window of VS Code's own Electron.
exec node "$(dirname "$0")/merge-bypass.test.js"
