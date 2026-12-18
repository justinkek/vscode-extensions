#!/usr/bin/env bash
# Test: the This Pull Request view's new-comment badge and its notices of new
# reviews, and the overview's checks, Re-run failed jobs, and reviewer and
# label pickers, in Node with a stand-in for VS Code, git and gh.
exec node "$(dirname "$0")/activity-and-actions.test.js"
