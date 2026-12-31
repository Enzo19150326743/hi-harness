#!/bin/sh
# Select USB activation in hi harness, then run this script with optional adb -s SERIAL.
set -eu
adb "$@" shell -T sh <<'DEVICE'
set -eu
pkg=com.hiharness.mobile
user=$(am get-current-user)
apk=$(pm path --user "$user" "$pkg" | sed -n '1s/^package://p')
app_uid=$(pm list packages -U --user "$user" "$pkg" | sed -n 's/^package:com\.hiharness\.mobile uid://p')
if [ ! -r "$apk" ] || [ -z "$app_uid" ]; then
  echo "Install hi harness on the current Android user first." >&2
  exit 1
fi
CLASSPATH="$apk" nohup setsid app_process /system/bin --nice-name=hi-cua-display \
  com.hiharness.computeruse.DisplayProcess "$pkg" "$app_uid" usb </dev/null >/dev/null 2>&1 &
echo "Check Background control in hi harness on your phone."
DEVICE
