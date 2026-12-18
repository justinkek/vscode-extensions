#!/usr/bin/env bash
# Test: a comment box colours _ and __ as italic and bold only where GitHub
# would, never for an underscore inside a word such as FOO_BAR.
exec node "$(dirname "$0")/comment-box-italics.test.js"
