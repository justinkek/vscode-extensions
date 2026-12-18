#!/usr/bin/env bash
# Test: Better Git's Commits view shows the branch's commits, searches and
# filters them, and reorders, squashes, rewords and undoes them, tested in
# Node with a stand-in
# for VS Code on real git repositories, and its page's own script against a
# stand-in for its document.
set -e
node "$(dirname "$0")/better-git.test.js"
# The file of finished commit checks: its cap, age limit and cleanup
node "$(dirname "$0")/check-store.test.js"
node "$(dirname "$0")/page.test.js"
# The page laid out for real in a hidden window: Go to HEAD keeps HEAD on screen
node "$(dirname "$0")/scroll.test.js"
# The page laid out for real: the overlay's toolbar on one line, a filter
# that's on standing out, eight branches in eight columns, a commit's files
node "$(dirname "$0")/layout.test.js"
# The graph's text snapshots; UPDATE_SNAPSHOTS=1 writes them again
node "$(dirname "$0")/graph-snapshots.test.js"
# The graph's tooltips: each line and dot names its branch
node "$(dirname "$0")/graph-tips.test.js"
