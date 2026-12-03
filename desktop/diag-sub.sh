#!/bin/bash
# Tìm lỗi khi app con không mở được (chỉ chạy lúc build thất bại): in vết lỗi bằng lldb. $1 = app chính, $2 = app con
APP="$1"; SUB="$2"; EXE="$SUB/Contents/MacOS/$(basename "$APP" .app)"
PT_SELFTEST=1 lldb --batch -o "settings set target.env-vars PT_SELFTEST=1" -o run -o "bt 30" -- "$EXE" 2>&1 | grep -v "^\s*$\|linkd\|Connection\]" | tail -40
ls -la "$SUB/Contents" "$SUB/Contents/Frameworks"
true
