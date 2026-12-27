#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")/.."
mode=launch
if [[ "${1:-}" == diagnose ]]; then mode=diagnose; fi
exec ./app/node ./app/main.js "$mode"
