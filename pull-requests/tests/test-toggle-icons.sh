#!/usr/bin/env bash
# Test: the Files view's on and off buttons keep one shape, grey while off
# and blue while on, and say in their tooltips which they are, run in Node.
exec node "$(dirname "$0")/toggle-icons.test.js"
