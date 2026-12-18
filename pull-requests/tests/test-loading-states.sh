#!/usr/bin/env bash
# Test: the loading states, in Node with a stand-in for VS Code.
exec node "$(dirname "$0")/loading-states.test.js"
