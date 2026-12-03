// Ký app Mac bằng CHỮ KÝ CỐ ĐỊNH "PetTaiTo Code Signing" (tự tạo, lưu trong GitHub Secrets).
// Vì chữ ký giữ nguyên qua các bản, macOS nhớ quyền đã cấp (Trợ năng, micro, camera…) — cập nhật app không phải cấp lại.
// Chưa có chữ ký (MAC_SIGN_ID trống) -> giữ cách ký ad-hoc như cũ.
// Sau khi ký: tạo các app con có icon Dock riêng (mac-sub-apps.js), ký app con rồi ký lại vỏ app chính.
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { makeSubApps } = require("./mac-sub-apps");

exports.default = async function afterSign(ctx) {
  if (ctx.electronPlatformName !== "darwin") return;
  const id = process.env.MAC_SIGN_ID;
  const app = `${ctx.appOutDir}/${ctx.packager.appInfo.productFilename}.app`;
  const kc = process.env.MAC_SIGN_KEYCHAIN ? `--keychain "${process.env.MAC_SIGN_KEYCHAIN}"` : "";
  if (id) execSync(`codesign --force --deep --timestamp=none --sign "${id}" ${kc} "${app}"`, { stdio: "inherit" });
  else console.log("• Chưa có chữ ký cố định -> ký ad-hoc");

  // app con (AI ClickOn, Topaz Web…)
  const variant = JSON.parse(fs.readFileSync(path.join(__dirname, "variant.json"), "utf8"));
  const signArgs = ["--sign", id || "-", ...(process.env.MAC_SIGN_KEYCHAIN ? ["--keychain", process.env.MAC_SIGN_KEYCHAIN] : [])];
  const subs = await makeSubApps(app, variant, signArgs);
  if (subs.length) {
    // ký lại vỏ app chính (không --deep để giữ nguyên chữ ký app con vừa ký)
    execSync(`codesign --force --timestamp=none --sign "${id || "-"}" ${kc} "${app}"`, { stdio: "inherit" });
    // không dùng --strict cho app con: --strict cấm symlink trỏ ra ngoài bundle (Frameworks dùng chung), chạy thật thì không sao
    for (const s of subs) execSync(`codesign --verify "${s}"`, { stdio: "inherit" });
  }

  if (!id) return;
  execSync(`codesign --verify --deep ${subs.length ? "" : "--strict"} "${app}"`, { stdio: "inherit" });
  const info = execSync(`codesign -dvv "${app}" 2>&1`).toString();
  if (!/Authority=PetTaiTo Code Signing/.test(info)) throw new Error("KIỂM TRA THẤT BẠI: app chưa được ký bằng chữ ký cố định");
  console.log("✓ Ký bằng chữ ký cố định PetTaiTo Code Signing");
  console.log(execSync(`codesign -d -r- "${app}" 2>&1`).toString());
};
