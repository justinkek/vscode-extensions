#!/usr/bin/env bash
#
# Test: on a rendered Markdown page, threads drawn again while something is
# still being sent keep its text and its buttons off.
node "$(dirname "$0")/redraw-keeps-sent-text.test.js"
