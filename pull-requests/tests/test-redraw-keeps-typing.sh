#!/usr/bin/env bash
# Test: a page drawn again while you type carries on where you were, on the
# overview, in Node with a stand-in page.
exec node "$(dirname "$0")/redraw-keeps-typing.test.js"
