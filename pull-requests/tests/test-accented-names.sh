#!/usr/bin/env bash
# Test: files whose names git lists in quotes, as ones with an accent, are found
# by their names, tested in Node with throwaway repositories.
exec node "$(dirname "$0")/accented-names.test.js"
