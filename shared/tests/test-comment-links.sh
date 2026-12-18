#!/usr/bin/env bash
# Test: Reference in new issue opens GitHub's new issue page quoting the
# comment and where it was posted.
exec node "$(dirname "$0")/comment-links.test.js"
