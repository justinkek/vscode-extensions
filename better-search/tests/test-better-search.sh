#!/usr/bin/env bash
# Better Search's logic, tested in Node with a stand-in for VS Code: its
# helpers, then its commands, views and Find in Files.
here="$(dirname "$0")"
status=0
node "$here/better-search.test.js" || status=1
node "$here/extension.test.js" || status=1
exit $status
