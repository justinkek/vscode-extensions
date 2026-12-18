#!/usr/bin/env bash
# Test: the window knows the pending review its background sends start.
exec node "$(dirname "$0")/sends-review.test.js"
