#!/usr/bin/env bash
# Test: the overview's title and description editing, auto-merge, Update
# branch, re-requesting a review and a failed check's log, in Node with a
# stand-in for VS Code and gh.
exec node "$(dirname "$0")/parity.test.js"
