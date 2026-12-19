#!/usr/bin/env bash
# Test: the release stops before it publishes anything when another publisher
# has one of the names, or when the Marketplace cannot say. fetch is stubbed.
exec node "$(dirname "$0")/marketplace-names.test.js"
