#!/usr/bin/env bash
# Test: the overview's deployments, above the merge box and in the
# timeline, in Node with a stand-in for VS Code.
exec node "$(dirname "$0")/deployments.test.js"
