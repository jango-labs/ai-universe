#!/bin/bash
# Double-click this file. It starts the Hub in the background (after a Mac dialog asks you)
# and opens the dashboard in your browser. You can close this window afterwards.
cd "$(dirname "$0")" || exit 1
NODE="$(command -v node || echo /usr/local/bin/node)"
"$NODE" src/cli/index.ts launch
