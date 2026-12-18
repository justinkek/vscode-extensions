#!/usr/bin/env bash
# Test: Resolve in VS Code merges the base branch into the pull request's
# branch here and opens its conflicts, against real git repositories in a
# temporary folder and a stand-in for VS Code.
exec node "$(dirname "$0")/resolve-conflicts.test.js"
