#!/bin/sh
set -eu
if [ "$(id -u)" -eq 0 ]; then set -- --system "$@"; fi
exec node "$(dirname "$0")/../bin/claudegrid.js" daemon uninstall "$@"
