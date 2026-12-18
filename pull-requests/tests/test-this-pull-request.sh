#!/usr/bin/env bash
# Test: the This Pull Request side bar's Files and Commits views draw from the
# saved copy at once, mark files viewed and open their changes, tested in
# Node with a stand-in for VS Code and for git and gh.
exec node "$(dirname "$0")/this-pull-request.test.js"
