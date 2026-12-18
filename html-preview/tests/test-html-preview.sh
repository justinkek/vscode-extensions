#!/usr/bin/env bash
# Test: an HTML file opened as text turns into Live Preview's preview, except
# when asked for as source, unsaved, in a diff, not a file, turned off or with
# Live Preview missing; the Show source button opens the code, tested in Node
# with a stand-in for VS Code.
exec node "$(dirname "$0")/html-preview.test.js"
