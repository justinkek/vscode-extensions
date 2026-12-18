#!/usr/bin/env bash
# Test: a comment of your pending review is edited, deleted and replied to
# from the overview as a submitted one is, in Node with a stand-in for VS Code
# and gh.
exec node "$(dirname "$0")/pending-comment-edit.test.js"
