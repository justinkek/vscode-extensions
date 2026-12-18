#!/usr/bin/env bash
# Test: Review Comments and Markdown Diff side by side, and what was saved
# before they were two.
exec node "$(dirname "$0")/two-extensions.test.js"
