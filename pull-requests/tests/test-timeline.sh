#!/usr/bin/env bash
# Test: the overview's timeline, as GitHub's page shows it, with where you
# last looked and its View changes, and long comments folded, in Node with a
# stand-in for VS Code and gh.
exec node "$(dirname "$0")/timeline.test.js"
