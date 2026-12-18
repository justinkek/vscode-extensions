#!/usr/bin/env bash
# Test: one set of check marks, words and colours on every page, in Node
# with a stand-in for VS Code.
exec node "$(dirname "$0")/check-states.test.js"
