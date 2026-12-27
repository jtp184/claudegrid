#!/bin/sh
# Compatibility entry point. Use the Node CLI for new installs.
set -eu
if [ "$(id -u)" -eq 0 ]; then set -- --system "$@"; fi
exec node "$(dirname "$0")/../bin/claudegrid.js" daemon install "$@"
