#!/usr/bin/env bash
# Test: a failed refresh says the overview may be out of date, and a redraw
# leaves the keyboard on its button, against a stand-in and in a page window.
exec node "$(dirname "$0")/overview-stale.test.js"
