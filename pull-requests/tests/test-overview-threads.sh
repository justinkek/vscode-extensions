#!/usr/bin/env bash
# Test: the overview draws review comments as conversations with a reply box,
# puts each comment's actions in a ... menu in GitHub's order, and gives every
# box Write and Preview and Attach File…, in Node with a stand-in for VS Code.
exec node "$(dirname "$0")/overview-threads.test.js"
