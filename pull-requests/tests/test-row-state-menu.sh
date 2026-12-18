#!/usr/bin/env bash
# Test: the pull request rows' right-click menu groups, and Mark as Ready for
# Review, Convert to Draft, Merge, Close and Reopen from it, in Node with a
# stand-in for VS Code and GitHub.
exec node "$(dirname "$0")/row-state-menu.test.js"
