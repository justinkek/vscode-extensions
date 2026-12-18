#!/usr/bin/env bash
# Test: Since You Viewed Each File leaves out what merging main brought into a
# file, also where both changed one line, tested in Node with a stand-in for
# VS Code and a throwaway repository.
exec node "$(dirname "$0")/viewed-with-main.test.js"
