#!/usr/bin/env bash
# Test: every question an action asks first goes through shared/confirm.js
# and reads the one way.
exec node "$(dirname "$0")/confirm-wording.test.js"
