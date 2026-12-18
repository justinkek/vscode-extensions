#!/usr/bin/env bash
# Test: the port of GitHub Linguist's generated-file rules counts the files
# Linguist does as generated, by path and by text, and leaves others alone.
exec node "$(dirname "$0")/generated-rules.test.js"
