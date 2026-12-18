#!/usr/bin/env bash
# Test: pull requests picked together in the list, as in Finder, and a drag
# of any picked one carrying them all, run in Node against a stand-in page.
exec node "$(dirname "$0")/list-multi-select.test.js"
