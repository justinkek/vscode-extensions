#!/usr/bin/env bash
# Test: the overview's comment boxes list, nest, undo and colour as the
# rendered Markdown page's do, in a hidden window of VS Code's Electron.
exec node "$(dirname "$0")/comment-boxes.test.js"
