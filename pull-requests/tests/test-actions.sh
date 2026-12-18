#!/usr/bin/env bash
# Test: the Actions page - its gh calls, asking only when opened, logs, Re-run
# and Cancel - in Node with a stand-in for VS Code.
exec node "$(dirname "$0")/actions.test.js"
