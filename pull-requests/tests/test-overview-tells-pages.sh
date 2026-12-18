#!/usr/bin/env bash
#
# Test: a review comment changed in the overview is loaded again by Markdown
# Diff, for its pages, list and text diffs.
node "$(dirname "$0")/overview-tells-pages.test.js"
