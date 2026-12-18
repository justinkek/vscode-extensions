#!/usr/bin/env bash
# Test: hidden VS Code's gh refuses unless the test stubbed it, its git refuses
# network remotes, and VS Code keeps the run's PATH rather than the login shell's.
exec node "$(dirname "$0")/guard.test.js"
