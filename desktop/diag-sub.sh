#!/bin/bash
# Tìm lỗi khi app con không mở được (chỉ chạy lúc build thất bại). $1 = app chính, $2 = app con
APP="$1"; SUB="$2"; EXE="$SUB/Contents/MacOS/$(basename "$APP" .app)"
echo "== lldb"
PT_SELFTEST=1 lldb --batch -o "settings set target.env-vars PT_SELFTEST=1" -o run -o "bt 30" -- "$EXE" 2>&1 | grep -v "^\s*$" | tail -60
echo "== Frameworks thật (không symlink)"
T=$(mktemp -d)/X.app; cp -R "$SUB" "$T"; rm "$T/Contents/Frameworks"; cp -R "$APP/Contents/Frameworks" "$T/Contents/Frameworks"
PT_SELFTEST=1 "$T/Contents/MacOS/$(basename "$APP" .app)" 2>&1 | tail -5; echo "exit=$?"
echo "== app chính chạy 8 giây"
"$APP/Contents/MacOS/$(basename "$APP" .app)" > /tmp/main.log 2>&1 & P=$!; sleep 8; if kill -0 $P 2>/dev/null; then echo "app chính vẫn chạy"; kill $P; else echo "app chính đã thoát"; tail -5 /tmp/main.log; fi
true
