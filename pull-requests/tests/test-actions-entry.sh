#!/usr/bin/env bash
# Test: the ways to the Actions page from a pull request, in Node with a
# stand-in for VS Code.
exec node "$(dirname "$0")/actions-entry.test.js"
