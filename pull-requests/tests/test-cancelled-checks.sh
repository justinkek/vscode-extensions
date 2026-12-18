#!/usr/bin/env bash
# Test: a cancelled, timed out or unstarted check counts as failed on every
# page, as GitHub counts it, in Node with a stand-in for VS Code.
exec node "$(dirname "$0")/cancelled-checks.test.js"
