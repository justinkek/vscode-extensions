#!/usr/bin/env bash
# Test: a folder's right-click menu in the Files view, and its zip, tested in
# Node with a stand-in for VS Code and a throwaway repository.
exec node "$(dirname "$0")/folder-menu.test.js"
