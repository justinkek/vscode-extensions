#!/usr/bin/env bash
# Test: the copy and reveal commands on a file or folder row of the Files
# list, run in Node with a stand-in for VS Code on throwaway repositories.
exec node "$(dirname "$0")/file-commands.test.js"
