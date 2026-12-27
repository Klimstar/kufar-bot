#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")/.."
exec ./app/node ./app/main.js browse
