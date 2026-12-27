#!/bin/sh
# Crewdeck: starts the server on this Mac and opens its window. Cmd+Q in that window (or Ctrl+C here) stops it.
cd "$(dirname "$0")" || exit 1
# A release bundle brings its own Node.js (runtime/); a clone uses the one installed.
NODE=node
[ -x runtime/bin/node ] && NODE="$PWD/runtime/bin/node"
# An update cut short between its two renames: the old Node.js is still there, and the launcher puts it back.
[ ! -x runtime/bin/node ] && [ -x runtime/bin/node.old ] && NODE="$PWD/runtime/bin/node.old"
"$NODE" scripts/desk.mjs "$@"
