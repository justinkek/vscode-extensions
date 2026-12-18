#!/usr/bin/env bash
# Test: the tests' shared wait returns as soon as what it waits for holds and
# gives a machine running the whole suite half a minute before it gives up.
exec node "$(dirname "$0")/until.test.js"
