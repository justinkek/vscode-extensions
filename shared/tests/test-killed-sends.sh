#!/usr/bin/env bash
# Test: a window killed midway through a change on GitHub (merge, reply,
# reviewers, viewed marks, review, upload) leaves it whole and made once.
exec node "$(dirname "$0")/killed-sends.test.js"
