#!/usr/bin/env bash
#
# Test: Review Comments' comment boxes and the marks on a file opened at an
# outdated comment's commit.
here="$(dirname "$0")"
status=0
node "$here/text-comments.test.js" || status=1
node "$here/outdated-code.test.js" || status=1
exit $status
