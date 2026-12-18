#!/usr/bin/env bash
# Test: closing the overview or Actions tab while GitHub is answering throws
# nothing, and the list is still asked again after a merge.
exec node "$(dirname "$0")/closed-tab.test.js"
