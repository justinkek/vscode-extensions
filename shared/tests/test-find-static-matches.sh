#!/usr/bin/env bash
#
# Test: a page's find box keeps thousands of matches without slowing the page's changes.
node "$(dirname "$0")/find-static-matches.test.js"
