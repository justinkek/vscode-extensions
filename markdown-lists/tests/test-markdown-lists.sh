#!/usr/bin/env bash
here="$(dirname "$0")"
status=0
node "$here/list.test.js" || status=1
node "$here/lettered-lists.test.js" || status=1
node "$here/editor.test.js" || status=1
exit $status
