#!/usr/bin/env bash
#
# Test: a comment deleted on GitHub goes from the text diff, and one already
# gone from GitHub counts as deleted.
node "$(dirname "$0")/deleted-comment.test.js"
