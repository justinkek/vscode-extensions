#!/usr/bin/env bash
# Test: a file whose permissions change says so in the Files view, tested in
# Node with a stand-in for VS Code and a throwaway repository.
exec node "$(dirname "$0")/file-modes.test.js"
