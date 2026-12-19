#!/usr/bin/env bash
# Test: a commit's Open Pull Request in Worktree entries show only when Open
# Project is installed to open the pull request.
exec node "$(dirname "$0")/open-project-gate.test.js"
