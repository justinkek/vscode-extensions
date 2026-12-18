#!/usr/bin/env bash
#
# Test: Markdown Diff splits, compares and marks Markdown, and its command
# renders the diff in front as one page. The page tests reuse one hidden
# VS Code that quits after 30 minutes unused, so only the run that starts it
# takes the front of the screen for a moment.
here="$(dirname "$0")"
status=0
node "$here/diff.test.js" || status=1
node "$here/find.test.js" || status=1
node "$here/list.test.js" || status=1
node "$here/lettered-lists.test.js" || status=1
node "$here/theme.test.js" || status=1
node "$here/upload.test.js" || status=1
node "$here/page.test.js" || status=1
node "$here/comments.test.js" || status=1
node "$here/review.test.js" || status=1
node "$here/timeline-pin.test.js" || status=1
node "$here/extension.test.js" || status=1
node "$here/once.test.js" || status=1
node "$here/hide.test.js" || status=1
node "$here/html-page.test.js" || status=1
node "$here/html-page-layout.test.js" || status=1
node "$here/html-add.test.js" || status=1
node "$here/html-add-scroll.test.js" || status=1
node "$here/html-offpage.test.js" || status=1
node "$here/html-shared-marker.test.js" || status=1
node "$here/html-overlapping-markers.test.js" || status=1
node "$here/html-line-up.test.js" || status=1
node "$here/collapse-all-resolved.test.js" || status=1
node "$here/html-line-up-opens.test.js" || status=1
node "$here/html-frame-shortcuts.test.js" || status=1
node "$here/go-to-source-line.test.js" || status=1
node "$here/html-pick-out.test.js" || status=1
node "$here/html-column-resize.test.js" || status=1
node "$here/html-hidden-thread.test.js" || status=1
node "$here/html-column-scroll.test.js" || status=1
node "$here/html-column-follows.test.js" || status=1
node "$here/html-column-reach.test.js" || status=1
node "$here/gutter-bars.test.js" || status=1
node "$here/code-line-comments.test.js" || status=1
node "$here/mermaid.test.js" || status=1
node "$here/details-and-tasks.test.js" || status=1
node "$here/upload-holds-send.test.js" || status=1
node "$here/export.test.js" || status=1
node "$here/html-export-tabs.test.js" || status=1
exit $status
