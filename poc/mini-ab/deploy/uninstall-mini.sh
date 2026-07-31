#!/bin/sh
set -eu

LABEL=com.hplatform.mini-ab
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
rm -f "$PLIST"
echo "Mini AB LaunchAgent removed; runtime evidence retained"
