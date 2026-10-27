#!/usr/bin/env bash
# ui.sh '<json command>'  — send one command to the running harness.
PORT=$(cat "$(dirname "$0")/out/harness-port.txt")
curl -s --max-time 120 "http://127.0.0.1:$PORT/" -d "$1"
echo
