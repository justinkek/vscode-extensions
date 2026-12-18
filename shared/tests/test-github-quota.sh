#!/usr/bin/env bash
# Test: the extensions' GitHub queries stay cheap of the hourly limit, and the
# limit used up says when it resets and asks GitHub nothing before then.
exec node "$(dirname "$0")/github-quota.test.js"
