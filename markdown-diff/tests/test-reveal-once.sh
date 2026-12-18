#!/usr/bin/env bash
#
# Test: a rendered page opened at a comment's line scrolls to it the first
# time, and keeps its place when it comes back into view.
node "$(dirname "$0")/reveal-once.test.js"
