#!/usr/bin/env bash
# Test: a window killed midway through a change of a repository (revert,
# reword, reorder, cherry-pick, opening a pull request, Pull, Resolve in VS
# Code) leaves it whole, on throwaway repositories.
exec node "$(dirname "$0")/killed-window.test.js"
