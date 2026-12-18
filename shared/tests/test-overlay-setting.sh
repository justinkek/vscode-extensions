#!/usr/bin/env bash
# Test: two windows opening the floating overlay at once, or one crashing
# while it opens, put workbench.editor.useModal back to your own value.
exec node "$(dirname "$0")/overlay-setting.test.js"
