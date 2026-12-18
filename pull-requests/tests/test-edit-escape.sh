#!/usr/bin/env bash
# Test: Escape in a changed comment or description edit asks first, and
# editing a hidden comment shows it, against a stand-in and in a page window.
exec node "$(dirname "$0")/edit-escape.test.js"
