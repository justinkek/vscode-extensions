#!/usr/bin/env bash
# Test: an hour of one window through the extensions that ask GitHub stays
# far inside its hourly limits.
exec node "$(dirname "$0")/hour-of-use.test.js"
