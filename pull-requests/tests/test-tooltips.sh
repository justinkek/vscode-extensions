#!/usr/bin/env bash
# Test: every button on the overview says what it does on hover, in Node with
# a stand-in for VS Code.
exec node "$(dirname "$0")/tooltips.test.js"
