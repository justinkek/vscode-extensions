#!/usr/bin/env bash
# Test: Down from the list's last pull request opens the collapsed group below
# it and selects its first, run in Node against a stand-in page.
exec node "$(dirname "$0")/list-expand.test.js"
