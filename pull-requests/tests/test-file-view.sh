#!/usr/bin/env bash
# Test: a pull request's file shown as the worktree's own in place of its diff.
exec node "$(dirname "$0")/file-view.test.js"
