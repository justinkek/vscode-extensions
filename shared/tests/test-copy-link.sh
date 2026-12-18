#!/usr/bin/env bash
# Test: a link is copied under one name, "Copy Link" in menus and "Copy
# link" on pages.
exec node "$(dirname "$0")/copy-link.test.js"
