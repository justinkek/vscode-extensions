#!/usr/bin/env bash
# Test: an .mdx file is Markdown wherever the extensions draw Markdown
# rendered, its component tags shown as the text they are.
exec node "$(dirname "$0")/markdown-file.test.js"
