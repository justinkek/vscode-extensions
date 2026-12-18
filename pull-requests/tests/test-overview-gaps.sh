#!/usr/bin/env bash
# Test: the overview's comment editing and deleting, reactions, assignees,
# Convert to draft, Reopen and linked issues, in Node with a stand-in for
# VS Code and gh.
exec node "$(dirname "$0")/overview-gaps.test.js"
