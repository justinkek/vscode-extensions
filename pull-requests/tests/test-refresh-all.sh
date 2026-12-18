#!/usr/bin/env bash
# Test: every Refresh button asks for every view at once, and clicks during a round join it.
exec node "$(dirname "$0")/refresh-all.test.js"
