#!/usr/bin/env bash
# Test: text typed in the overview's boxes is kept for the next window until
# GitHub has answered, in a hidden window of VS Code's own Electron.
exec node "$(dirname "$0")/overview-drafts.test.js"
