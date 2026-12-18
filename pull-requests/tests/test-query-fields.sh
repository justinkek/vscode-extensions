#!/usr/bin/env bash
# Test: no GitHub query asks for one field twice in the same block without
# an alias, in Node.
exec node "$(dirname "$0")/query-fields.test.js"
