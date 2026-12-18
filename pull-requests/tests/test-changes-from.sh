#!/usr/bin/env bash
# Test: the Show Changes From view's rows, every commit with a box, and how
# ticking and unticking them moves the range, run in Node.
exec node "$(dirname "$0")/changes-from.test.js"
