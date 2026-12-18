#!/usr/bin/env bash
# Test: files copied in Finder are copied without blocking, with progress and
# a cancel for a long copy, and an unchanged file pasted again reuses its copy.
exec node "$(dirname "$0")/finder-paste.test.js"
