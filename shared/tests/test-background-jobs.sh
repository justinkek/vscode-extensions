#!/usr/bin/env bash
# Test: background jobs answer their window, run once at a time, outlive a
# killed window, say a failure once in the next one, and clean up when killed.
exec node "$(dirname "$0")/background-jobs.test.js"
