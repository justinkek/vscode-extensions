#!/usr/bin/env bash
#
# Test: a send an earlier window left loads the comments again once it ends.
node "$(dirname "$0")/jobs-redraw.test.js"
