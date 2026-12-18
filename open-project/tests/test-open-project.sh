#!/usr/bin/env bash
# Test: Open Project lists, searches for and opens projects, picks worktrees,
# asks about files from another worktree, and opens pull request links,
# tested in Node with a stand-in for VS Code on real git repositories.
exec node "$(dirname "$0")/open-project.test.js"
