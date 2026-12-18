#!/usr/bin/env bash
# Test: Refresh in the overview's and the Actions page's title, in Node with a
# stand-in for VS Code.
exec node "$(dirname "$0")/refresh-in-tabs.test.js"
