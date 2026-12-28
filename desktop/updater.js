// Tự cập nhật: luôn lấy bản MỚI NHẤT trên GitHub Releases, tải ngầm, cài khi người dùng bấm (hoặc khi thoát app).
// Không dùng electron-updater vì app Mac chưa ký với Apple (Squirrel.Mac bắt buộc ký).
//
// Cách chạy:
// - Nền: kiểm tra mỗi 10 phút (và khi mở cửa sổ, tối đa 1 lần / 3 phút). Có bản mới hơn thì tải ngầm.
//   Đã tải bản cũ hơn mà lại có bản mới hơn nữa -> tải bản mới hơn, bỏ bản cũ (trước đây bị kẹt ở bản tải đầu tiên).
// - Bấm "Cập nhật lên bản mới nhất" trong menu: hỏi GitHub ngay lúc bấm, tải bản mới nhất (nếu chưa có),
//   tải xong tự cài và mở lại app — không phải bấm thêm lần nào.
const { app, net, Notification } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { Readable, Transform } = require("stream");
const { pipeline } = require("stream/promises");

const REPO = "phuongnamnguyen1994/pettaito-apps";
// cho phép thử nghiệm với máy chủ giả (PT_UPDATE_API=http://127.0.0.1:…)
const API = process.env.PT_UPDATE_API || `https://api.github.com/repos/${REPO}`;
const notes = new Set(); // giữ thông báo để bấm vẫn chạy (không bị dọn rác)
function notify(opts, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification(opts);
  notes.add(n);
  n.on("close", () => notes.delete(n));
  if (onClick) n.on("click", () => { notes.delete(n); onClick(); });
  n.show();
}
/** file cài phù hợp máy */
function assetName(name) {
  // chỉ có bản Mac chip M (arm64)
  if (process.platform === "darwin") return `${name}-mac-arm64.dmg`;
  return `${name}-win-x64.exe`;
}
let appName = "PetTaiTo";
let ready = null; // { version, file } — bản đã tải xong, sẵn sàng cài
let downloading = null; // { version, pct } — đang tải
let running = null; // Promise của lần kiểm tra đang chạy
let installWhenReady = false; // người dùng đã bấm cập nhật -> tải xong cài luôn
let retryTimer = null;
let retries = 0; // số lần thử lại liên tiếp (giới hạn để không hỏi GitHub mãi)
let pending = false; // GitHub có bản mới hơn nhưng chưa tải được (đang đăng file / lỗi mạng) -> chờ, không cài bản cũ hơn
let recheck = false; // bấm cập nhật lúc đang kiểm tra ngầm -> xong thì hỏi lại 1 lần cho chắc là bản mới nhất
let lastCheck = 0;
let onChange = () => {};

const newer = (a, b) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
const enabled = () => app.isPackaged || !!process.env.PT_UPDATE_API;

// Mọi lần hỏi / tải đều có hạn (28/12): máy ngủ hoặc đổi mạng giữa chừng thì kết nối treo mãi không báo lỗi, `running` không bao giờ xong
// -> mọi lần kiểm tra sau và cả nút "Cập nhật" đều chỉ chờ lượt treo đó, phải thoát hẳn app mới hết.
const HOI_MS = 30_000;
const IM_MS = 60_000; // đang tải mà 60 giây không nhận thêm gì = đứt, tải lại
/** Bản mới nhất trên GitHub: { version, url, size } (size có thể không biết) */
async function latest() {
  const want = assetName(appName);
  // 1) API GitHub (biết sẵn dung lượng file)
  try {
    const r = await net.fetch(`${API}/releases/latest`, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store", signal: AbortSignal.timeout(HOI_MS) });
    if (r.ok) {
      const rel = await r.json();
      const version = String(rel.tag_name || "").replace(/^v/, "");
      const asset = (rel.assets || []).find((a) => a.name === want);
      return { version, url: asset ? asset.browser_download_url : null, size: asset ? asset.size : 0 };
    }
  } catch {}
  if (process.env.PT_UPDATE_API) return null;
  // 2) API hết lượt (nhiều máy chung 1 mạng văn phòng): đọc trang releases/latest -> chuyển tới /tag/vX.Y.Z
  const r = await net.fetch(`https://github.com/${REPO}/releases/latest`, { cache: "no-store", signal: AbortSignal.timeout(HOI_MS) });
  const m = /\/releases\/tag\/v?([\d.]+)/.exec(r.url || "");
  if (!m) return null;
  return { version: m[1], url: `https://github.com/${REPO}/releases/download/v${m[1]}/${want}`, size: 0 };
}

function clearOld(keep) {
  // xoá các file cài cũ đã tải (giữ file đang dùng)
  try {
    const dir = os.tmpdir();
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith("pt-update-") && path.join(dir, f) !== keep) fs.rm(path.join(dir, f), { force: true }, () => {});
    }
  } catch {}
}

async function download(info) {
  const want = assetName(appName);
  const file = path.join(os.tmpdir(), `pt-update-${info.version}-${want}`);
  if (info.size && fs.existsSync(file) && fs.statSync(file).size === info.size) return file;
  const dung = new AbortController();
  let canh = null;
  const song = () => {
    clearTimeout(canh);
    canh = setTimeout(() => dung.abort(new Error("tải im quá lâu")), IM_MS);
  };
  song();
  try {
    return await tai(info, file, dung.signal, song);
  } finally {
    clearTimeout(canh);
  }
}

async function tai(info, file, signal, song) {
  const res = await net.fetch(info.url, { cache: "no-store", signal });
  if (!res.ok || !res.body) return null; // bản mới chưa đăng xong file
  const total = info.size || Number(res.headers.get("content-length")) || 0;
  downloading = { version: info.version, pct: 0 };
  onChange();
  let got = 0;
  let lastPct = -1;
  const count = new Transform({
    transform(chunk, _enc, cb) {
      song();
      got += chunk.length;
      const pct = total ? Math.floor((got / total) * 100) : 0;
      if (pct - lastPct >= 10 || (pct === 100 && lastPct !== 100)) {
        lastPct = pct;
        downloading = { version: info.version, pct };
        onChange();
      }
      cb(null, chunk);
    },
  });
  const tmp = file + ".part";
  // ghi dần từng phần ra ổ đĩa, không giữ cả file trong bộ nhớ -> app không bị đứng khi tải
  await pipeline(Readable.fromWeb(res.body), count, fs.createWriteStream(tmp), { signal });
  const size = (await fs.promises.stat(tmp)).size;
  if (total && size !== total) return null;
  await fs.promises.rename(tmp, file);
  return file;
}

async function run(manual) {
  lastCheck = Date.now();
  pending = false;
  try {
    const info = await latest();
    if (!info || !info.version) {
      if (manual) notify({ title: appName, body: "Chưa kết nối được máy chủ cập nhật. Thử lại sau ít phút." });
      scheduleRetry();
      return;
    }
    if (!newer(info.version, app.getVersion())) {
      if (manual) notify({ title: appName, body: `Đang dùng bản mới nhất (${app.getVersion()})` });
      installWhenReady = false;
      return;
    }
    if (ready && !newer(info.version, ready.version)) return; // đã tải sẵn đúng bản mới nhất
    if (!info.url) {
      // bản mới vừa ra, file cài còn đang đăng -> thử lại sau 1 phút (người dùng đã bấm thì tải xong cài luôn)
      if (manual) notify({ title: appName, body: `Bản ${info.version} đang được đóng gói, app sẽ tự tải và cài trong vài phút.` });
      scheduleRetry();
      return;
    }
    if (manual) notify({ title: appName, body: `Đang tải bản ${info.version}… Tải xong app tự mở lại.` });
    const file = await download(info);
    if (!file) {
      scheduleRetry();
      return;
    }
    ready = { version: info.version, file };
    retries = 0;
    clearOld(file);
  } catch (e) {
    console.error("update check failed", e);
    if (manual) notify({ title: appName, body: "Tải bản mới bị lỗi mạng, app sẽ thử lại." });
    scheduleRetry();
  } finally {
    downloading = null;
    onChange(ready);
  }
}

function scheduleRetry() {
  pending = true;
  if (retryTimer || retries >= 20) return;
  retries++;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    check(false);
  }, 60_000);
}

/** chạy 1 lần kiểm tra (không chạy chồng). Xong mà người dùng đã bấm cập nhật -> cài luôn */
function check(manual) {
  if (!enabled()) return Promise.resolve();
  if (!running) {
    running = run(manual).finally(() => {
      running = null;
      if (!installWhenReady) return;
      if (recheck) {
        recheck = false;
        check(true); // hỏi lại GitHub: có bản mới hơn bản vừa tải thì tải tiếp, xong mới cài
      } else if (ready && (!pending || retries >= 20)) install(appName);
    });
  }
  return running;
}

/** kiểm tra khi mở cửa sổ (tối đa 1 lần / 3 phút) hoặc khi bấm "Kiểm tra cập nhật" */
function checkNow(name, manual = false) {
  appName = name || appName;
  if (manual || Date.now() - lastCheck > 3 * 60_000) check(manual);
}

/** Bấm "Cập nhật lên bản mới nhất": hỏi GitHub ngay, tải bản mới nhất nếu chưa có, rồi tự cài + mở lại */
function updateNow(name) {
  appName = name || appName;
  if (!enabled()) return;
  installWhenReady = true;
  retries = 0;
  if (running) {
    recheck = true;
    if (downloading) notify({ title: appName, body: `Đang tải bản ${downloading.version} (${downloading.pct}%)… Tải xong app tự mở lại.` });
    else notify({ title: appName, body: "Đang kiểm tra bản mới nhất… Có bản mới app sẽ tự tải, cài và mở lại." });
    return;
  }
  check(true);
}

/** Cài bản đã tải rồi mở lại app */
function install(name) {
  if (!ready) return false;
  const { file } = ready;
  if (process.platform === "darwin") {
    const appPath = path.resolve(app.getPath("exe"), "../../.."); // .../PetTaiTo.app
    const script = `
      while kill -0 ${process.pid} 2>/dev/null; do sleep 0.5; done
      MNT=$(hdiutil attach -nobrowse -readonly "${file}" | awk -F'\\t' '/\\/Volumes\\//{print $NF; exit}')
      SRC=$(ls -d "$MNT"/*.app | head -1)
      if [ -n "$SRC" ]; then rm -rf "${appPath}" && ditto "$SRC" "${appPath}"; xattr -cr "${appPath}" 2>/dev/null; fi
      hdiutil detach "$MNT" -quiet
      open "${appPath}"`;
    spawn("/bin/bash", ["-c", script], { detached: true, stdio: "ignore" }).unref();
  } else {
    const exe = app.getPath("exe");
    spawn("cmd.exe", ["/c", `ping -n 3 127.0.0.1 >nul & start /wait "" "${file}" /S & start "" "${exe}"`], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  }
  ready = null;
  app.exit(0);
  return true;
}

/**
 * Windows: mở app mà bản mới đã tải sẵn từ lần trước thì cài luôn rồi mở lại (28/12).
 * Vì sao: bấm X là app chạy nền, còn tắt máy thì Windows đóng app thẳng (không có "before-quit"),
 * nên "cài khi thoát app" gần như không bao giờ chạy, có máy kẹt ở bản đầu tháng 12.
 * Mỗi bản chỉ tự cài 1 lần: cài hỏng thì app vẫn mở bản cũ như thường, không lặp mãi.
 * Trả về true = đang cài, app sắp đóng.
 */
function installPending(name) {
  if (process.platform !== "win32" || !app.isPackaged) return false;
  try {
    const want = assetName(name);
    const dir = os.tmpdir();
    let best = null;
    for (const f of fs.readdirSync(dir)) {
      // file đang tải dở có đuôi .part nên không lọt vào đây
      const m = /^pt-update-(\d+\.\d+\.\d+)-(.+)$/.exec(f);
      if (m && m[2] === want && newer(m[1], app.getVersion()) && (!best || newer(m[1], best.version))) best = { version: m[1], file: path.join(dir, f) };
    }
    if (!best) return false;
    const mark = path.join(app.getPath("userData"), "da-tu-cai.txt");
    let done = "";
    try {
      done = fs.readFileSync(mark, "utf8").trim();
    } catch {}
    if (done === best.version) return false;
    fs.writeFileSync(mark, best.version); // không ghi được thì vào catch, không cài, để khỏi lặp
    ready = best;
    return install(name);
  } catch (e) {
    console.error("install pending failed", e);
    return false;
  }
}

function start(name, cb) {
  appName = name || appName;
  onChange = cb || onChange;
  setTimeout(() => check(false), 15_000);
  setInterval(() => check(false), 10 * 60_000);
}

module.exports = {
  start,
  install,
  installPending,
  checkNow,
  updateNow,
  hasUpdate: () => ready,
  downloading: () => downloading,
};
