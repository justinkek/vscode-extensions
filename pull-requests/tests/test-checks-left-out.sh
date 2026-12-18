#!/usr/bin/env bash
# Test: Checks says what GitHub's lists left out, and its rows and pages read
# well to a screen reader, against a stand-in and in a page window.
exec node "$(dirname "$0")/checks-left-out.test.js"
