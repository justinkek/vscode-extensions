#!/usr/bin/env bash
# Test: a log group opened on the Actions page stays open when the page is
# drawn again, in a hidden window of VS Code's Electron.
exec node "$(dirname "$0")/actions-page.test.js"
