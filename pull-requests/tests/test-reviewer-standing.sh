#!/usr/bin/env bash
# Test: the Reviewers column shows each review as GitHub counts it, a comment
# never replacing a request for changes, in Node with a stand-in for VS Code.
exec node "$(dirname "$0")/reviewer-standing.test.js"
