#!/usr/bin/env bash
# Test: Cmd+V in the terminal sends Ctrl+V for an image-only clipboard and
# pastes as usual otherwise, tested in Node with a stand-in for VS Code.
exec node "$(dirname "$0")/terminal-image-paste.test.js"
