#!/usr/bin/env bash
# Test: the comments kept for each PDF; a PDF from a side the pull request
# views give only as text read through their reader; the PDF page in a hidden
# window draws each page with its text, which can be selected, zooms, takes
# comments in its column, and draws a PDF anew when it is sent again after a
# change; the PDF change page draws two versions side by side; then, in real
# VS Code, hidden, a PDF opens in the viewer instead of as a binary file, and a
# comment on it comes back when it's opened again.
set -e
node "$(dirname "$0")/comments.test.js"
node "$(dirname "$0")/read-sides.test.js"
node "$(dirname "$0")/page.test.js"
node "$(dirname "$0")/diff-page.test.js"
node "$(dirname "$0")/vscode.test.js"
