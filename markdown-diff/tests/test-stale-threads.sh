#!/usr/bin/env bash
#
# Test: a rendered page shows the threads as last loaded: after it goes out of
# view and back, and when drawings and loads overlap.
node "$(dirname "$0")/stale-threads.test.js"
