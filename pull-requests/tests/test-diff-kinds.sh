#!/usr/bin/env bash
# Test: how each kind of file change shows in the Files view, tested in Node
# with a stand-in for VS Code and throwaway repositories.
exec node "$(dirname "$0")/diff-kinds.test.js"
