#!/bin/sh
# Crewdeck: starts the server on this Mac (or Linux PC) and opens its window. Cmd+Q in that window (Linux: closing it), or Ctrl+C here, stops it.
cd "$(dirname "$0")" || exit 1
# A release bundle brings its own Node.js (runtime/); a clone uses the one installed.
NODE=node
[ -x runtime/bin/node ] && NODE="$PWD/runtime/bin/node"
# An update cut short between its two renames: the old Node.js is still there, and the launcher puts it back.
[ ! -x runtime/bin/node ] && [ -x runtime/bin/node.old ] && NODE="$PWD/runtime/bin/node.old"
# An update cut short while it swapped scripts/ (release bundle): the old folder goes back first, or nothing could run
# the launcher that undoes the rest of it.
[ ! -f scripts/desk.mjs ] && [ -f .update-old/scripts/desk.mjs ] && mv .update-old/scripts scripts
"$NODE" scripts/desk.mjs "$@"
