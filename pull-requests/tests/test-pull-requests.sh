#!/usr/bin/env bash
# Test: Pull Requests shows the cached list at once, asks gh again, groups
# and marks the rows, and opens a pull request through Open Project, tested
# in Node with a stand-in for VS Code and for git and gh.
exec node "$(dirname "$0")/pull-requests.test.js"
