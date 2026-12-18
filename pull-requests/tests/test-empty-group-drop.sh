#!/usr/bin/env bash
# Test: each open empty Ready or Draft group shows a drop row that lights up
# while a pull request is dragged and takes the drop, moving nothing in the
# list, in a hidden window of VS Code's own Electron.
exec node "$(dirname "$0")/empty-group-drop.test.js"
