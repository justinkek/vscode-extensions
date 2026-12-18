#!/usr/bin/env bash
# Test: the shared last-seen file is read once and written in the
# background, and what is kept per pull request is dropped once it is merged
# or unused for 30 days, tested in Node.
exec node "$(dirname "$0")/saved-state.test.js"
