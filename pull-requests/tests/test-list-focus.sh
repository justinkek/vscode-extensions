#!/usr/bin/env bash
# Test: the list page puts the keys on its first pull request when the
# overlay opens, not the search box, run in Node against a stand-in page.
exec node "$(dirname "$0")/list-focus.test.js"
