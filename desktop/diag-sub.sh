#!/bin/bash
# Tìm lỗi khi app con không mở được (chỉ chạy lúc build thất bại). $1 = app chính, $2 = app con
APP="$1"; SUB="$2"; N=$(basename "$APP" .app); FW="$APP/Contents/Frameworks"
try() { # $1 tên thử, app ở $T
  local out; out=$(PT_SELFTEST=1 "$T/Contents/MacOS/$N" 2>&1 | grep PT_SELFTEST); echo "== $1: ${out:-HỎNG}"
}
mk() { T=$(mktemp -d)/X.app; cp -R "$SUB" "$T"; rm "$T/Contents/Frameworks"; mkdir "$T/Contents/Frameworks"; }
mk; for f in "$FW"/*; do ln -s "$f" "$T/Contents/Frameworks/"; done; try "từng mục symlink (tuyệt đối)"
mk; for f in "$FW"/*; do b=$(basename "$f"); if [[ "$b" == *Helper* ]]; then cp -R "$f" "$T/Contents/Frameworks/"; else ln -s "$f" "$T/Contents/Frameworks/"; fi; done; try "chép Helper, symlink phần còn lại"
mk; for f in "$FW"/*; do b=$(basename "$f"); if [[ "$b" == "Electron Framework.framework" ]]; then cp -R "$f" "$T/Contents/Frameworks/"; else ln -s "$f" "$T/Contents/Frameworks/"; fi; done; try "chép Electron Framework, symlink phần còn lại"
mk; mkdir -p "$T/Contents/Frameworks/Electron Framework.framework"; for f in "$FW/Electron Framework.framework"/*; do ln -s "$f" "$T/Contents/Frameworks/Electron Framework.framework/"; done; for f in "$FW"/*; do b=$(basename "$f"); [[ "$b" == "Electron Framework.framework" ]] || ln -s "$f" "$T/Contents/Frameworks/"; done; try "framework là thư mục thật chứa symlink"
mk; rmdir "$T/Contents/Frameworks"; ln -s "$FW" "$T/Contents/Frameworks"; try "symlink tuyệt đối cả thư mục"
ls -la "$FW" "$FW/Electron Framework.framework" "$FW/Electron Framework.framework/Versions/A" 2>&1 | head -40
du -sh "$FW"/* 2>&1
true
