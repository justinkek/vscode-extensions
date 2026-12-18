#!/usr/bin/env bash
# Test: package-all bundles each released extension into one file with the
# jobs, runners and assets it starts by path, packs each as a .vsix with vsce
# and an extension pack, leaves the source the linked extensions run untouched, and
# extensions bundled apart still share what they keep under Symbol.for.
exec node "$(dirname "$0")/release.test.js"
