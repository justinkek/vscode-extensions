#!/usr/bin/env bash
# Test: an export takes its name in Downloads only once it's whole, tested in
# Node with a stand-in for VS Code and a throwaway home folder.
exec node "$(dirname "$0")/save-export.test.js"
