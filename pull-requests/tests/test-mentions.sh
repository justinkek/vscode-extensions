#!/usr/bin/env bash
# Test: who @ suggests in the overview's comment boxes, and the repository asked
# for the word typed after @.
exec node "$(dirname "$0")/mentions.test.js"
