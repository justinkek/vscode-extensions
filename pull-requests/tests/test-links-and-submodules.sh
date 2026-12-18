#!/usr/bin/env bash
# Test: a symlink or submodule in the Files view opens as it is kept, tested in
# Node with a stand-in for VS Code and a throwaway repository.
exec node "$(dirname "$0")/links-and-submodules.test.js"
