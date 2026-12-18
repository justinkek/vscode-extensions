#!/usr/bin/env bash
# Test: Prune VS Code Storage says what it freed, and the disk space item
# shows the space free and what VS Code storage and Claude worktrees take,
# with df, du and the scripts answered by the test.
exec node "$(dirname "$0")/disk-space.test.js"
