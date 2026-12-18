#!/usr/bin/env bash
# Test: a Checks job log larger than 16 MB loads through gh's own runner, and
# one past the job log limit says it's too large, in Node with a stand-in for VS Code.
exec node "$(dirname "$0")/job-log-size.test.js"
