#!/usr/bin/env bash
# Test: Escape puts away a comment's menu and the reaction picker, whose
# buttons say whether they're open, in a page window.
exec node "$(dirname "$0")/menu-escape.test.js"
