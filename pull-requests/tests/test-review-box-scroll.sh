#!/usr/bin/env bash
# Test: Finish Your Review opens the overview at its review box, in a hidden
# window of VS Code's own Electron.
exec node "$(dirname "$0")/review-box-scroll.test.js"
