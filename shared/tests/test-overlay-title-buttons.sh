#!/usr/bin/env bash
# Test: a page opened in the floating overlay lists its title-bar buttons
# under modalEditor/editorTitle as well as editor/title.
exec node "$(dirname "$0")/overlay-title-buttons.test.js"
