// Đóng gói 1 bản: node build.js pettaito|clickon  (chạy trên GitHub Actions: macOS ra .dmg, Windows ra .exe)
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const VARIANTS = {
  pettaito: { name: "PetTaiTo", slug: "hub", url: "https://pettaito.com/team/chat?ws=pettaito", color: "#facc15", subs: ["aiclickon", "topaz", "artifact", "tasks", "tiendo", "gallery", "calendar", "duan"] },
  // subs: app con có icon Dock riêng trên Mac (xem sub-roles.js)
  clickon: { name: "ClickOn", slug: "clickon", url: "https://pettaito.com/team/chat?ws=clickon", color: "#ff5300", subs: ["aiclickon", "topaz", "artifact", "kho", "tasks", "tiendo", "gallery", "calendar", "duan"] },
};
const key = process.argv[2];
const v = VARIANTS[key];
if (!v) throw new Error("Dùng: node build.js pettaito|clickon");

// tài nguyên của bản này
const dst = path.join(__dirname, "assets");
fs.rmSync(dst, { recursive: true, force: true });
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(path.join(__dirname, "..", "assets", key))) fs.copyFileSync(path.join(__dirname, "..", "assets", key, f), path.join(dst, f));
fs.copyFileSync(path.join(__dirname, "..", "assets", "badge.png"), path.join(dst, "badge.png"));
fs.writeFileSync(path.join(__dirname, "variant.json"), JSON.stringify(v, null, 2));

// file .js đóng vào app: mọi file .js cạnh main.js trừ file dùng lúc build (thêm file mới là tự có, không quên được nữa)
const CODE = fs.readdirSync(__dirname).filter((f) => f.endsWith(".js") && !["build.js", "sign-mac.js", "mac-sub-apps.js"].includes(f));
// file nào require("./x") thì x phải nằm trong danh sách trên
for (const f of CODE) {
  for (const m of fs.readFileSync(path.join(__dirname, f), "utf8").matchAll(/require\(["']\.\/([^"']+)["']\)/g)) {
    const dep = m[1].endsWith(".js") || m[1].endsWith(".json") ? m[1] : m[1] + ".js";
    if (!CODE.includes(dep) && !["package.json", "variant.json"].includes(dep)) throw new Error(`${f} cần ./${dep} nhưng file đó không có`);
  }
}
const MUST = [...CODE, "variant.json"].map((f) => "/" + f);

const version = process.env.APP_VERSION || require("./package.json").version;
const config = {
  appId: `com.pettaito.${v.slug}`,
  productName: v.name,
  copyright: "PetTaiTo",
  artifactName: `${v.name}-\${os}-\${arch}.\${ext}`,
  directories: { output: path.join("dist", key) },
  files: [...CODE, "variant.json", "assets/**"],
  afterSign: "./sign-mac.js", // chữ ký cố định -> giữ quyền macOS qua các lần cập nhật
  extraMetadata: { version, productName: v.name },
  // link "pettaito-hub://" / "pettaito-clickon://" -> đưa vé đăng nhập Google từ Chrome về app
  protocols: [{ name: `${v.name} login`, schemes: [`pettaito-${v.slug}`] }],
  mac: {
    icon: "assets/icon-mac.png", // khuôn icon chuẩn Apple: bo góc + chừa lề + bóng đổ (giống Viber)
    category: "public.app-category.productivity",
    target: [{ target: "dmg", arch: ["arm64"] }], // chỉ Mac chip M (Apple) — chạy thẳng trên chip, không qua Rosetta
    identity: "-", // ký ad-hoc (chưa có chứng chỉ Apple): cài bằng file "Cai dat" để không bị Gatekeeper hỏi
    hardenedRuntime: false,
    extendInfo: {
      NSMicrophoneUsageDescription: "Dùng micro cho cuộc gọi và ghi chép cuộc họp",
      NSAppleEventsUsageDescription: "Xếp cửa sổ Viber / Zalo dính cạnh Pettaito (chỉ dời vị trí cửa sổ, không đọc tin nhắn)",
      NSCameraUsageDescription: "Dùng camera cho cuộc gọi video",
    },
  },
  dmg: { title: `${v.name}` },
  win: { icon: "assets/icon.png", target: [{ target: "nsis", arch: ["x64"] }] },
  nsis: {
    oneClick: true, // bấm là cài xong, tự tạo icon Desktop + Start Menu
    perMachine: false,
    createDesktopShortcut: "always",
    createStartMenuShortcut: true,
    shortcutName: v.name,
    runAfterFinish: true,
  },
};
fs.writeFileSync(path.join(__dirname, "builder.json"), JSON.stringify(config, null, 2));
const target = process.platform === "darwin" ? "--mac" : process.platform === "win32" ? "--win" : "--linux";
execSync(`npx electron-builder ${target} --config builder.json --publish never`, { stdio: "inherit", cwd: __dirname });

// ---- Tự kiểm tra trước khi đăng: sai là dừng, không phát hành bản lỗi ----
const out = path.join(__dirname, "dist", key);
const must = (ok, msg) => {
  if (!ok) throw new Error(`KIỂM TRA THẤT BẠI: ${msg}`);
  console.log(`✓ ${msg}`);
};
const asarOf = (appDir) => {
  const { listPackage } = require("@electron/asar");
  return listPackage(appDir, {}).map((f) => f.replace(/\\/g, "/"));
};
if (process.platform === "darwin") {
  for (const [dir, arch] of [["mac-arm64", "arm64"]]) {
    const app = path.join(out, dir, `${v.name}.app`);
    must(fs.existsSync(app), `có ${dir}/${v.name}.app`);
    const archs = execSync(`lipo -archs "${app}/Contents/MacOS/${v.name}"`).toString().trim().split(/\s+/).sort().join(" ");
    must(archs === arch.split(" ").sort().join(" "), `${dir}: chip ${archs}`);
    const files = asarOf(path.join(app, "Contents/Resources/app.asar"));
    for (const f of MUST) must(files.includes(f), `${dir}: có ${f}`);
    const plist = fs.readFileSync(path.join(app, "Contents/Info.plist"), "utf8");
    must(plist.includes(`pettaito-${v.slug}`), `${dir}: đăng ký link đăng nhập pettaito-${v.slug}://`);
    // app con có icon Dock riêng: có đủ file, đúng vai trò, và mở chạy thật được
    const { ROLES } = require("./sub-roles");
    for (const role of v.subs || []) {
      const R = ROLES[role];
      const sub = path.join(app, "Contents/Helpers", `${R.name}.app`);
      must(fs.existsSync(sub), `${dir}: có app con ${R.name}.app`);
      const fwBin = "Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework";
      must(fs.statSync(path.join(sub, fwBin)).ino === fs.statSync(path.join(app, fwBin)).ino, `${R.name}: dùng chung bộ chạy của app chính (hard link)`);
      const subPlist = fs.readFileSync(path.join(sub, "Contents/Info.plist"), "utf8");
      must(subPlist.includes(`com.pettaito.${v.slug}.${R.bundleId}`) && !subPlist.includes(`pettaito-${v.slug}</string>`), `${R.name}: mã app riêng, không giành link đăng nhập`);
      must(fs.existsSync(path.join(sub, "Contents/Resources/sub.icns")), `${R.name}: có icon riêng`);
      const subFiles = asarOf(path.join(sub, "Contents/Resources/app.asar"));
      for (const f of MUST) must(subFiles.includes(f), `${R.name}: có ${f}`);
      const exe = path.join(sub, "Contents/MacOS", v.name);
      execSync(`codesign --verify --strict "${sub}"`, { stdio: "inherit" });
      let out = "";
      try {
        out = execSync(`"${exe}"`, { env: { ...process.env, PT_SELFTEST: "1", ELECTRON_ENABLE_LOGGING: "1", ELECTRON_ENABLE_STACK_DUMPING: "1" }, timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] }).toString();
      } catch (e) {
        out = `status=${e.status} signal=${e.signal}\n` + String(e.stdout || "") + String(e.stderr || "") + String(e.message || "");
      }
      console.log(out.split("\n").filter((l) => !/dbus|Fontconfig/i.test(l)).slice(-40).join("\n"));
      if (!out.includes("PT_SELFTEST")) {
        // chạy thử thất bại: in thêm thông tin để tìm lỗi
        try {
          console.log(execSync(`bash "${path.join(__dirname, "diag-sub.sh")}" "${app}" "${sub}"`, { timeout: 180_000 }).toString());
        } catch {}
      }
      must(out.includes(`PT_SELFTEST ${role} OK ${R.name}`), `${R.name}: mở thử chạy được`);
    }
    if (v.subs && v.subs.length) execSync(`codesign --verify --deep --strict "${app}"`, { stdio: "inherit" });
  }
  for (const a of ["arm64"]) must(fs.existsSync(path.join(out, `${v.name}-mac-${a}.dmg`)), `có file ${v.name}-mac-${a}.dmg`);
  // app con chạy được từ file cài .dmg (giống máy người dùng)
  if (v.subs && v.subs.length) {
    const dmg = path.join(out, `${v.name}-mac-arm64.dmg`);
    console.log(`• Dung lượng ${path.basename(dmg)}: ${(fs.statSync(dmg).size / 1048576).toFixed(0)} MB`);
    const mnt = execSync(`hdiutil attach -nobrowse -readonly "${dmg}" | awk -F'\\t' '/\\/Volumes\\//{print $NF; exit}'`).toString().trim();
    try {
      const inst = path.join(require("os").tmpdir(), "pt-install-test");
      fs.rmSync(inst, { recursive: true, force: true });
      fs.mkdirSync(inst);
      // cài như updater.js (ditto giữ hard link)
      execSync(`ditto "${mnt}/${v.name}.app" "${inst}/${v.name}.app"`);
      execSync(`du -sh "${mnt}/${v.name}.app" "${inst}/${v.name}.app"`, { stdio: "inherit" });
      const { ROLES } = require("./sub-roles");
      for (const role of v.subs) {
        const R = ROLES[role];
        const exe = path.join(inst, `${v.name}.app/Contents/Helpers/${R.name}.app/Contents/MacOS`, v.name);
        let o = "";
        try {
          o = execSync(`"${exe}"`, { env: { ...process.env, PT_SELFTEST: "1" }, timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] }).toString();
        } catch (e) {
          o = String(e.stdout || "") + String(e.stderr || "");
        }
        must(o.includes(`PT_SELFTEST ${role} OK`), `${R.name}: chạy được sau khi cài từ .dmg`);
      }
      // chạy app chính đã cài, rồi app con nối vào app chính nhận đăng nhập
      const hubExe = path.join(inst, `${v.name}.app/Contents/MacOS`, v.name);
      const hub = require("child_process").spawn(hubExe, [], { stdio: "ignore" });
      try {
        const sock = path.join(require("os").homedir(), "Library/Application Support", v.name, "sub.sock");
        for (let i = 0; i < 60 && !fs.existsSync(sock); i++) execSync("sleep 0.5");
        must(fs.existsSync(sock), "app chính mở ổ cắm nội bộ cho app con");
        for (const role of v.subs) {
          const R = ROLES[role];
          const exe = path.join(inst, `${v.name}.app/Contents/Helpers/${R.name}.app/Contents/MacOS`, v.name);
          let o = "";
          try {
            o = execSync(`"${exe}"`, { env: { ...process.env, PT_HUBTEST: "1" }, timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] }).toString();
          } catch (e) {
            o = String(e.stdout || "") + String(e.stderr || "");
          }
          if (!o.includes(`PT_HUBTEST ${role} OK`)) console.log(o.split("\n").slice(-20).join("\n"));
          must(o.includes(`PT_HUBTEST ${role} OK`), `${R.name}: nối được app chính, nhận đăng nhập`);
        }
      } finally {
        hub.kill();
      }
    } finally {
      execSync(`hdiutil detach "${mnt}" -quiet || true`);
    }
  }
} else if (process.platform === "win32") {
  const files = asarOf(path.join(out, "win-unpacked", "resources", "app.asar"));
  for (const f of MUST) must(files.includes(f), `win: có ${f}`);
  must(fs.existsSync(path.join(out, `${v.name}-win-x64.exe`)), `có file ${v.name}-win-x64.exe`);
}
// chạy thử phần tự cập nhật bằng Node (cú pháp + nạp được)
for (const f of CODE) execSync(`node --check "${path.join(__dirname, f)}"`, { stdio: "inherit" });
console.log("✓ Tự kiểm tra xong");
