#!/usr/bin/env bash
#
# Test: text typed under a comment on the whole file, on a rendered Markdown
# page, is kept as any other box's is.
node "$(dirname "$0")/file-comment-drafts.test.js"
