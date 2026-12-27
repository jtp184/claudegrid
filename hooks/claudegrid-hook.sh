#!/bin/sh
# Compatibility for existing Claude Code settings. Reinstall hooks to use Node directly.
exec node "$(dirname "$0")/claudegrid-hook.cjs" claude 2>/dev/null
