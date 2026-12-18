#!/usr/bin/env bash
# Where a branch left its pull request's base, on real git repositories.
set -euo pipefail
node "$(dirname "${BASH_SOURCE[0]}")/fork.test.js"
