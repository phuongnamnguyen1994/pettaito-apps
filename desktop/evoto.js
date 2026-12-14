// Evoto chạy ẨN (anh Nam 14/12): bạn Photoshoper trong Văn Phòng ClickOn sửa ảnh bằng Evoto trên Mac của anh
// mà KHÔNG đụng chuột / bàn phím / màn hình. Evoto không có API, nên dùng tính năng chính thức "Auto Import & Export"
// (thư mục tự xử lý) của Evoto:
//   - anh cài 1 lần trong Evoto: 1 dự án, theo dõi thư mục ~/ClickOn Evoto/Vao, áp 1 preset, tự xuất ra ~/ClickOn Evoto/Ra
//   - app này nhận việc từ pettaito.com (chung hàng chờ với Topaz Web / Canva), thả ảnh vào Vao,
//     chờ Evoto xuất ra Ra (tên file bắt đầu bằng mã việc), rồi gửi ảnh lên -> node mới trên canvas AI ClickOn.
// Evoto phải đang mở (ẩn bằng Cmd+H được) và đứng ở đúng dự án đó; app chỉ mở Evoto chạy nền khi nó đang tắt.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const ROOT = path.join(os.homedir(), "ClickOn Evoto");
const IN = path.join(ROOT, "Vao");
const OUT = path.join(ROOT, "Ra");
const APP_PATHS = ["/Applications/Evoto.app", path.join(os.homedir(), "Applications/Evoto.app")];
const MAX_WAIT_MS = 12 * 60_000;
const KEEP_DAYS = 7;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** máy này chạy được Evoto: Mac có cài Evoto. Có thì tạo sẵn 2 thư mục để anh chọn trong Evoto. */
function available() {
  if (process.platform !== "darwin") return false;
  if (!APP_PATHS.some((p) => fs.existsSync(p))) return false;
  try {
    fs.mkdirSync(IN, { recursive: true });
    fs.mkdirSync(OUT, { recursive: true });
    const readme = path.join(ROOT, "DOC-TRUOC.txt");
    if (!fs.existsSync(readme))
      fs.writeFileSync(
        readme,
        "Thư mục cho Evoto chạy ẩn (bạn Photoshoper - Văn Phòng ClickOn).\n" +
          "Trong Evoto: tạo 1 dự án, Auto Import theo dõi thư mục Vao (chọn preset), Auto Export ra thư mục Ra, giữ tên file gốc, xuất JPG, chu kỳ 10 giây.\n" +
          "Bấm Start Auto Import + Start Auto Export, rồi Cmd+H để ẩn Evoto. Đừng thoát ra màn hình dự án.\n",
      );
  } catch {
    return false;
  }
  return true;
}

const running = () =>
  new Promise((resolve) => execFile("pgrep", ["-if", "Evoto.app/Contents/MacOS"], (err, out) => resolve(!err && String(out).trim().length > 0)));

/** mở Evoto chạy nền, không chiếm màn hình (-g: không đưa lên trước, -j: ẩn) */
const openHidden = () => new Promise((resolve) => execFile("open", ["-g", "-j", "-a", "Evoto"], () => resolve()));

/** tìm file Evoto xuất cho việc này (Evoto có thể giữ cây thư mục con) */
function findOut(id, dir = OUT, depth = 0) {
  let ents = [];
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of ents) {
    const fp = path.join(dir, e.name);
    if (e.isFile() && e.name.startsWith(`${id}-`) && /\.(jpe?g|png|tiff?)$/i.test(e.name)) return fp;
    if (e.isDirectory() && depth < 2) {
      const f = findOut(id, fp, depth + 1);
      if (f) return f;
    }
  }
  return null;
}

/** dọn ảnh cũ hơn 7 ngày trong Vao / Ra (không đụng file anh tự để) */
function clean() {
  const lim = Date.now() - KEEP_DAYS * 86_400_000;
  const walk = (dir, depth) => {
    let ents = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory() && depth < 2) walk(fp, depth + 1);
      else if (e.isFile() && /^[a-z0-9]{8,40}-/.test(e.name)) {
        try {
          if (fs.statSync(fp).mtimeMs < lim) fs.unlinkSync(fp);
        } catch {}
      }
    }
  };
  walk(IN, 0);
  walk(OUT, 0);
}

const TYPE = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", tif: "image/tiff", tiff: "image/tiff" };

async function run(job, api, report) {
  const t0 = Date.now();
  if (!available()) return report(job.id, { error: "Máy này chưa cài Evoto (cần Evoto trên Mac)." });
  await report(job.id, { step: "đang tải ảnh gốc" });
  const sr = await api(`?src=${encodeURIComponent(job.id)}`);
  if (!sr.ok) return report(job.id, { error: "App không tải được ảnh gốc từ pettaito.com" });
  const type = (sr.headers.get("content-type") || "image/png").split(";")[0];
  const bytes = Buffer.from(await sr.arrayBuffer());
  // Evoto chỉ đọc JPEG / PNG / TIFF / RAW (web đã chặn ảnh webp trước khi xếp việc)
  if (type === "image/webp") return report(job.id, { error: "Evoto không đọc ảnh WEBP" });
  const ext = type === "image/jpeg" ? "jpg" : type === "image/tiff" ? "tif" : "png";
  const base = `${job.id}-${String(job.name || "anh").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 60)}`;

  if (!(await running())) {
    await report(job.id, { step: "Evoto đang tắt, app mở Evoto chạy nền" });
    await openHidden();
    await sleep(15_000);
  }
  clean();
  // ghi ra tên tạm rồi đổi tên: Evoto chỉ thấy file khi đã ghi xong
  const tmp = path.join(IN, `.${base}.part`);
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, path.join(IN, `${base}.${ext}`));
  await report(job.id, { step: "đã thả ảnh vào thư mục Evoto, chờ Evoto sửa + xuất" });

  let fp = null;
  let lastStep = Date.now();
  while (Date.now() - t0 < MAX_WAIT_MS) {
    await sleep(3000);
    const f = findOut(job.id);
    if (f) {
      // chờ Evoto ghi xong (cỡ file đứng yên 2 lần đo)
      const a = fs.statSync(f).size;
      await sleep(2000);
      const b = fs.existsSync(f) ? fs.statSync(f).size : 0;
      if (a > 0 && a === b) {
        fp = f;
        break;
      }
    }
    if (Date.now() - lastStep > 30_000) {
      lastStep = Date.now();
      const on = await running();
      await report(job.id, { step: on ? `Evoto đang xử lý (${Math.round((Date.now() - t0) / 60_000)} phút)` : "Evoto đã tắt giữa chừng" });
    }
  }
  if (!fp)
    return report(job.id, {
      error:
        (await running())
          ? "Evoto chưa xuất ảnh sau 12 phút: anh kiểm tra Evoto đang đứng ở dự án ClickOn Evoto, đã bấm Start Auto Import + Start Auto Export (thư mục Vao / Ra trong ~/ClickOn Evoto), và còn credit."
          : "Evoto đang tắt: anh mở Evoto, vào dự án ClickOn Evoto, bấm Start Auto Import + Start Auto Export rồi Cmd+H để ẩn.",
    });
  const out = fs.readFileSync(fp);
  const oext = path.extname(fp).slice(1).toLowerCase();
  await report(job.id, { step: "đang đưa ảnh lên canvas" });
  const ok = await report(job.id, {}, { bytes: out, type: TYPE[oext] || "image/jpeg", name: path.basename(fp) });
  if (!ok) await report(job.id, { error: "Gửi ảnh Evoto lên pettaito.com thất bại" });
}

module.exports = { available, run };
