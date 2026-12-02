#!/bin/bash
# Builds the Apple Calendar/Reminders helper. No Xcode needed, only the Command Line Tools.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
# On this Mac the default SDK can be a pre-release that does not match the compiler,
# so try the default first and then the installed numbered SDKs, newest first.
try_build() {
  swiftc -O "$@" main.swift -o build/hubcal \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker Info.plist 2>/tmp/hubcal-build.err
}
if try_build; then echo "Built with the default SDK."
else
  built=0
  for sdk in $(ls -d /Library/Developer/CommandLineTools/SDKs/MacOSX2[0-9].[0-9].sdk /Library/Developer/CommandLineTools/SDKs/MacOSX2[0-9].sdk 2>/dev/null | sort -r); do
    if try_build -sdk "$sdk"; then echo "Built with $sdk"; built=1; break; fi
  done
  [ "$built" = 1 ] || { echo "Build failed:"; cat /tmp/hubcal-build.err; exit 1; }
fi
codesign --force --sign - --identifier com.personalaihub.hubcal build/hubcal
echo "OK: $(pwd)/build/hubcal"

# Wrap it in a small app: macOS only shows the Calendar/Reminders permission pop-up (and lists the permission
# in Privacy & Security) for a real app, not for a bare command-line tool.
APP=build/HubCalendarHelper.app
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS"
cp build/hubcal "$APP/Contents/MacOS/hubcal"
python3 - <<'PY'
s = open('Info.plist').read()
s = s.replace("<key>CFBundleIdentifier</key>", "<key>CFBundleExecutable</key><string>hubcal</string>\n  <key>CFBundlePackageType</key><string>APPL</string>\n  <key>LSUIElement</key><true/>\n  <key>CFBundleIdentifier</key>")
open('build/HubCalendarHelper.app/Contents/Info.plist', 'w').write(s)
PY
codesign --force --sign - --identifier com.personalaihub.hubcal "$APP"
echo "OK app: $(pwd)/$APP"
