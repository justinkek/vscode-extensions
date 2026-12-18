#!/usr/bin/env bash
# Test: what's typed in an overview box while its send is on its way is kept,
# in a hidden window of VS Code's own Electron.
exec node "$(dirname "$0")/typed-during-send.test.js"
