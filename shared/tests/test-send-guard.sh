#!/usr/bin/env bash
# Test: every page message that changes something goes through the shared
# guardedSend, whose buttons stay off until that send's own answer.
exec node "$(dirname "$0")/send-guard.test.js"
