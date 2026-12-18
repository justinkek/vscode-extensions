#!/usr/bin/env bash
#
# Test: a rendered page loaded again takes the answers to what the page before
# it sent.
node "$(dirname "$0")/page-comes-back.test.js"
