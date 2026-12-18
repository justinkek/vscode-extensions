#!/usr/bin/env bash
#
# Test: a job whose process cannot start is done in the window instead.
node "$(dirname "$0")/jobs-unstarted.test.js"
