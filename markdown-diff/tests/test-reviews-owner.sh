#!/usr/bin/env bash
# Test: one owner of the reviews asks GitHub once for everything showing them.
exec node "$(dirname "$0")/reviews-owner.test.js"
