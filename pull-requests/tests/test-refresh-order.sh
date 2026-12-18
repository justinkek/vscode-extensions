#!/usr/bin/env bash
# Test: an overview's older answer from GitHub isn't drawn over a newer one.
exec node "$(dirname "$0")/refresh-order.test.js"
