#!/usr/bin/env bash
# Test: Refresh in This Pull Request fast-forwards a branch behind its remote,
# keeping uncommitted changes to files the pull doesn't change, and leaves one
# with uncommitted changes to files the pull changes, or commits of its own,
# alone, tested against real git repositories in a temporary folder.
exec node "$(dirname "$0")/catch-up.test.js"
