#!/usr/bin/env bash
#
# Test: A reference in a file that can't be read doesn't leave the view loading.
node "$(dirname "$0")/unreadable-file.test.js"
