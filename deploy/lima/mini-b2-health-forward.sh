#!/bin/sh
set -eu

INSTANCE=${H_B2_LIMA_INSTANCE:-h-b2}
LIMA_DIR=${LIMA_DIR:-"$HOME/.lima/$INSTANCE"}
SSH_BIN=${SSH_BIN:-/usr/bin/ssh}
LOCAL_PORT=${H_B2_HEALTH_PORT:-18775}

exec "$SSH_BIN" -F "$LIMA_DIR/ssh.config" \
  -o ControlMaster=no \
  -o ControlPath=none \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=15 \
  -o ServerAliveCountMax=3 \
  -N -L "127.0.0.1:$LOCAL_PORT:127.0.0.1:$LOCAL_PORT" "lima-$INSTANCE"
