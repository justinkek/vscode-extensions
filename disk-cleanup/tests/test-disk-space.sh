#!/usr/bin/env bash
# Test: Disk Space and Cleanup's Prune VS Code Storage says what it freed,
# the disk space item shows the space free and what VS Code storage and
# Claude worktrees take, Clear Caches clears what is picked, the scripts it
# comes with run when nothing else is set, and the settings Open Project
# used to read still count, with df, du and the scripts answered by the test.
exec node "$(dirname "$0")/disk-space.test.js"
