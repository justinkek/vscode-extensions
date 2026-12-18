#!/usr/bin/env bash
# Test: the overview folds resolved and outdated review conversations to one
# line, as GitHub does, in Node with a stand-in for VS Code.
exec node "$(dirname "$0")/folded-threads.test.js"
