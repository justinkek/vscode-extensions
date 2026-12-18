#!/usr/bin/env bash
# Test: the title bar shows the branch's pull request number, and nothing when
# it has none.
exec node "$(dirname "$0")/title-number.test.js"
