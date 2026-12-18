#!/usr/bin/env bash
# Test: finishing a review the same way everywhere, in Node with a stand-in
# for VS Code.
exec node "$(dirname "$0")/finish-review.test.js"
