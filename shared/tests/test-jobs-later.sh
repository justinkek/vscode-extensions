#!/usr/bin/env bash
#
# Test: a window already open hears of a job a window closed since had started.
node "$(dirname "$0")/jobs-later.test.js"
