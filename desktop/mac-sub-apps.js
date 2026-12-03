// Lúc đóng gói (chỉ Mac): tạo các app con có icon Dock riêng bên trong app chính — xem sub-roles.js.
//   ClickOn.app/Contents/Helpers/AI ClickOn.app
//     Contents/MacOS/ClickOn      bản chép file chạy nhỏ của app chính
//     Contents/Frameworks         liên kết cứng (hard link) tới Frameworks của app chính: dùng chung bộ chạy Electron,
//                                 không tốn thêm ~250MB. (Symlink không được: Electron báo lỗi và tắt ngay.)
//     Contents/Resources/app.asar code giống app chính, chỉ khác tên app + variant.json có { role }
//     Contents/Resources/sub.icns icon riêng
// Giữ CFBundleName / tên file chạy như app chính (Electron tìm "ClickOn Helper.app" theo tên này);
// tên hiện dưới Dock lấy theo tên thư mục .app + CFBundleDisplayName.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { ROLES } = require("./sub-roles");

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ["ignore", "pipe", "inherit"], ...opts }).toString().trim();

function makeIcns(png, out) {
  const set = fs.mkdtempSync(path.join(os.tmpdir(), "icon-")) + "/sub.iconset";
  fs.mkdirSync(set);
  for (const s of [16, 32, 128, 256, 512]) {
    sh("sips", ["-z", String(s), String(s), png, "--out", `${set}/icon_${s}x${s}.png`]);
    sh("sips", ["-z", String(s * 2), String(s * 2), png, "--out", `${set}/icon_${s}x${s}@2x.png`]);
  }
  sh("iconutil", ["-c", "icns", set, "-o", out]);
}

/** tạo app con cho bản này; trả về danh sách đường dẫn app con đã tạo */
async function makeSubApps(appPath, variant, signArgs) {
  const roles = variant.subs || [];
  if (!roles.length) return [];
  const asar = require("@electron/asar");
  const plist = path.join(appPath, "Contents", "Info.plist");
  const exe = sh("plutil", ["-extract", "CFBundleExecutable", "raw", "-o", "-", plist]);
  const made = [];
  for (const role of roles) {
    const R = ROLES[role];
    if (!R) throw new Error(`Không biết app con ${role}`);
    const inner = path.join(appPath, "Contents", "Helpers", `${R.name}.app`);
    fs.rmSync(inner, { recursive: true, force: true });
    fs.mkdirSync(path.join(inner, "Contents", "MacOS"), { recursive: true });
    fs.mkdirSync(path.join(inner, "Contents", "Resources"), { recursive: true });
    fs.copyFileSync(path.join(appPath, "Contents", "MacOS", exe), path.join(inner, "Contents", "MacOS", exe));
    fs.chmodSync(path.join(inner, "Contents", "MacOS", exe), 0o755);
    sh("pax", ["-rwl", "Frameworks", path.join(inner, "Contents")], { cwd: path.join(appPath, "Contents") });

    // Info.plist: chép của app chính rồi đổi mã app, tên hiện, icon; bỏ link đăng nhập (chỉ app chính nhận)
    const ip = path.join(inner, "Contents", "Info.plist");
    fs.copyFileSync(plist, ip);
    sh("plutil", ["-replace", "CFBundleIdentifier", "-string", `com.pettaito.${variant.slug}.${R.bundleId}`, ip]);
    sh("plutil", ["-replace", "CFBundleDisplayName", "-string", R.name, ip]);
    sh("plutil", ["-replace", "CFBundleIconFile", "-string", "sub.icns", ip]);
    for (const k of ["CFBundleIconName", "CFBundleURLTypes", "ElectronAsarIntegrity"]) {
      try {
        execFileSync("plutil", ["-remove", k, ip], { stdio: "ignore" });
      } catch {}
    }
    makeIcns(path.join(__dirname, "assets", `${R.icon}-mac.png`), path.join(inner, "Contents", "Resources", "sub.icns"));

    // code: giống app chính, đổi tên app (thư mục dữ liệu riêng: ~/Library/Application Support/<tên app con>) + vai trò
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sub-asar-"));
    asar.extractAll(path.join(appPath, "Contents", "Resources", "app.asar"), tmp);
    const pkgFile = path.join(tmp, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
    pkg.productName = R.name;
    pkg.name = `pettaito-${variant.slug}-${R.bundleId}`;
    fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2));
    const v = { ...variant, name: R.name, role, hubName: variant.name, hubSlug: variant.slug };
    delete v.subs;
    fs.writeFileSync(path.join(tmp, "variant.json"), JSON.stringify(v, null, 2));
    await asar.createPackage(tmp, path.join(inner, "Contents", "Resources", "app.asar"));
    fs.rmSync(tmp, { recursive: true, force: true });

    sh("codesign", ["--force", "--timestamp=none", ...signArgs, inner]);
    console.log(`✓ Tạo app con ${R.name}`);
    made.push(inner);
  }
  return made;
}

module.exports = { makeSubApps };
