#!/usr/bin/env bash
# Test: Fold Levels folds everything, then each unfold opens one more level,
# counted per file, tested in Node with a stand-in for VS Code.
exec node "$(dirname "$0")/fold-levels.test.js"
