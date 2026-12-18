#!/usr/bin/env bash
# Test: every hover and details view writes a date and time as
# "3 Nov 2026, 14:06".
exec node "$(dirname "$0")/full-date.test.js"
