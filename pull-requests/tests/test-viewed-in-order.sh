#!/usr/bin/env bash
# Test: a file ticked, unticked and ticked again quickly ends up ticked.
exec node "$(dirname "$0")/viewed-in-order.test.js"
