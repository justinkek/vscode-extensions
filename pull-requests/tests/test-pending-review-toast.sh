#!/usr/bin/env bash
# Test: the warning a pending review gives, in Node with a stand-in for VS
# Code.
exec node "$(dirname "$0")/pending-review-toast.test.js"
