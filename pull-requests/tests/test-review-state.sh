#!/usr/bin/env bash
# Test: a list row's approved or changes requested, from the latest reviews
# when GitHub gives no review decision, and coloured, in Node with a
# stand-in for VS Code.
exec node "$(dirname "$0")/review-state.test.js"
