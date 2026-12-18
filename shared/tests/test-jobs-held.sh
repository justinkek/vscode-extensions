#!/usr/bin/env bash
#
# Test: a send left by a closed window holds its text back for a minute at most.
node "$(dirname "$0")/jobs-held.test.js"
