#!/usr/bin/env bash
# Test: the git and GitHub helpers the extensions share run git, read its
# worktrees and build GitHub addresses, tested in Node on a real repository.
exec node "$(dirname "$0")/shared.test.js"
