// Kho Data: đồng bộ thư mục trên máy (anh Nam 13/12).
// Trong Kho Data (pettaito.com/team/kho) bấm "Sync folder" → "Chọn folder trên máy này" → app mở hộp chọn thư mục.
// Cứ mỗi phút app hỏi web các thư mục của máy này; tới lượt (5 phút / bấm "Đồng bộ ngay" / vừa mở app) thì quét:
// file mới hoặc đổi dung lượng → gửi THẲNG vào kho R2 (chia đoạn, như web) → web làm ảnh xem trước + AI xếp kệ,
// trùng thì chép đè bản cũ. Xoá file trên máy thì Kho vẫn giữ. Chỉ chạy khi app đang mở.
// Nhanh hơn (anh Nam 14/12): theo dõi thư mục (fs.watch) → có file mới là quét sau ~20 giây, không chờ lượt 5 phút;
// gửi 2 file cùng lúc, mỗi file 4 đoạn song song; từng file lên xong là đưa vào Kho ngay.
// An toàn: chỉ quét thư mục người dùng tự chọn qua hộp thoại của app trên chính máy này (lưu ở userData).
// "Về máy" (anh Nam 15/12): kho_sync.chieu = 've' → tải file của 1 kệ (các ngăn đã chọn) về folder <Ngăn>/<tên gốc>,
// 5 phút / bấm "Đồng bộ ngay". Kho đổi file thì chép đè, file trên máy người dùng đã sửa thì để yên, xoá trong Kho thì máy vẫn giữ.
// Dùng chung giới hạn tốc độ với chiều lên. Folder "Về máy" không bao giờ bị quét để up lên (tránh vòng lặp).
const { app, dialog, ipcMain, BrowserWindow, session, net } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const SITE = "https://pettaito.com";
const TICK_MS = 60_000;
const EVERY_MS = 5 * 60_000;
const QUIET_MS = 20_000; // file vừa sửa < 20 giây: có thể đang lưu dở (PSD nặng, Google Drive đang tải về) → để lượt sau
const MAX_SIZE = 20 * 1024 ** 3;
const MAX_FILES = 50_000;
const BATCH = 1; // anh Nam 14/12: đồng bộ từng file, lên xong là vào Kho ngay
const BATCH_WAIT = 8_000; // file đã lên chờ tối đa 8 giây rồi đưa vào Kho luôn
const PAR = 4; // số đoạn gửi cùng lúc cho 1 file
const FILES_PAR = 2; // số file gửi cùng lúc
/**
 * Anh Nam 14/12: sync lên chiếm hết băng thông, máy làm việc khác không được → giới hạn tốc độ tải lên (MB/giây)
 * cho mọi file của Kho cộng lại. Chọn trong Sync folder; mặc định "vua". "max" = không giới hạn.
 */
const TOC_DO = { nhe: 1, vua: 3, nhanh: 8, max: 0 };

let timer = null;
let busy = false;
let started = false;
const lastScan = new Map(); // sync id -> lúc quét xong trên máy này
const dirty = new Set(); // thư mục vừa có thay đổi (fs.watch) → quét ở lượt gần nhất
const watchers = new Map(); // thư mục -> fs.FSWatcher
let soon = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ses = () => session.fromPartition("persist:pettaito");
const api = (p, opt) => ses().fetch(SITE + p, { cache: "no-store", credentials: "include", ...(opt || {}) });
const post = (p, body) => api(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// ---------- máy này + thư mục đã chọn ----------
function store() {
  return path.join(app.getPath("userData"), "kho-sync.json");
}
function cfg() {
  try {
    const c = JSON.parse(fs.readFileSync(store(), "utf8"));
    if (c && c.device && Array.isArray(c.dirs)) return c;
  } catch (e) {}
  const c = { device: crypto.randomUUID(), dirs: [] };
  save(c);
  return c;
}
function save(c) {
  try {
    fs.writeFileSync(store(), JSON.stringify(c));
  } catch (e) {}
}
function deviceName() {
  try {
    if (process.platform === "darwin") return require("child_process").execSync("scutil --get ComputerName", { timeout: 2000 }).toString().trim() || os.hostname();
  } catch (e) {}
  return os.hostname();
}
function fromSite(e) {
  try {
    return (e.senderFrame ? e.senderFrame.url : e.sender.getURL()).startsWith(SITE);
  } catch (err) {
    return false;
  }
}

// ---------- quét thư mục ----------
/** file rác / file tạm: không đưa lên Kho */
function junk(name) {
  return (
    name.startsWith(".") || // .DS_Store, ._ảnh.jpg, .tmp.drivedownload…
    name.startsWith("~$") ||
    name === "Icon\r" ||
    /\.(tmp|temp|part|crdownload|download|lock|lnk)$/i.test(name) ||
    /^(desktop\.ini|thumbs\.db)$/i.test(name)
  );
}

async function walk(root) {
  const out = [];
  const stack = [""];
  while (stack.length && out.length < MAX_FILES) {
    const rel = stack.pop();
    let ents;
    try {
      ents = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true });
    } catch (e) {
      continue;
    }
    for (const d of ents) {
      if (junk(d.name)) continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (!/\.(app|photoslibrary|lrdata|cocatalog|cosessiondb)$/i.test(d.name)) stack.push(r);
      } else if (d.isFile()) {
        try {
          const st = await fs.promises.stat(path.join(root, r));
          // ctime: file chép bằng Finder giữ mtime cũ nhưng ctime đổi khi đang ghi → không gửi file chép dở
          out.push({ rel: r, size: st.size, mtime: Math.max(st.mtimeMs, st.ctimeMs || 0) });
        } catch (e) {}
      }
    }
  }
  return out;
}

// ---------- giới hạn tốc độ tải lên + tạm dừng ----------
const https = require("https");
let xo = 0; // số byte được phép gửi ngay (thùng token)
let xoLuc = Date.now();
let tocNho = null; // nhớ trong bộ nhớ, khỏi đọc file mỗi miếng 64KB
function tocHienTai() {
  if (!tocNho) {
    const c = cfg();
    tocNho = { toc: TOC_DO[c.toc] !== undefined ? c.toc : "vua", dung: !!c.dung };
  }
  return tocNho;
}
/** chờ tới lượt được gửi n byte (đang tạm dừng thì chờ tới khi tiếp tục) */
async function xin(n) {
  for (;;) {
    const t = tocHienTai();
    if (t.dung) {
      await sleep(1000);
      continue;
    }
    const mb = TOC_DO[t.toc];
    if (!mb) return;
    const rate = mb * 1024 * 1024;
    const now = Date.now();
    xo = Math.min(rate / 2, xo + ((now - xoLuc) / 1000) * rate);
    xoLuc = now;
    if (xo >= n) {
      xo -= n;
      return;
    }
    await sleep(Math.max(20, Math.ceil(((n - xo) / rate) * 1000)));
  }
}
/** gửi 1 đoạn lên link ký sẵn, từng miếng 64KB theo tốc độ cho phép */
function putCham(url, buf) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      { method: "PUT", hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, headers: { "content-length": buf.length } },
      (res) => {
        res.resume();
        res.on("end", () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, etag: String(res.headers.etag || "") }));
      },
    );
    req.on("error", reject);
    req.setTimeout(180_000, () => req.destroy(new Error("Quá thời gian")));
    (async () => {
      const MIENG = 64 * 1024;
      for (let o = 0; o < buf.length; o += MIENG) {
        const c = buf.subarray(o, o + MIENG);
        await xin(c.length);
        if (!req.write(c)) await new Promise((r) => req.once("drain", r));
      }
      req.end();
    })().catch((e) => req.destroy(e));
  });
}
/** gửi 1 đoạn: có giới hạn tốc độ thì đi đường chậm, không thì như cũ */
async function guiDoan(url, buf) {
  if (TOC_DO[tocHienTai().toc]) return putCham(url, buf);
  await xin(0); // đang tạm dừng thì chờ
  const res = await net.fetch(url, { method: "PUT", body: buf });
  return { ok: res.ok, etag: res.headers.get("etag") || "" };
}
function tocOp(set) {
  if (set && typeof set === "object") {
    const c = cfg();
    if (typeof set.toc === "string" && TOC_DO[set.toc] !== undefined) c.toc = set.toc;
    if (typeof set.dung === "boolean") c.dung = set.dung;
    save(c);
    tocNho = null;
  }
  return tocHienTai();
}

// ---------- gửi 1 file thẳng vào kho R2 ----------
async function upload(abs, rel, size) {
  const name = path.basename(rel);
  const r = await post("/api/upload", { action: "start", name, type: "", size, folder: "kho", big: true });
  if (!r.ok) throw new Error((await r.text().catch(() => "")) || `Lỗi ${r.status}`);
  const s = await r.json();
  if (s.mode !== "direct") throw new Error("Kho chưa bật gửi thẳng");
  const n = s.urls.length;
  const parts = new Array(n);
  const fh = await fs.promises.open(abs, "r");
  try {
    let next = 0;
    const worker = async () => {
      while (next < n) {
        const i = next++;
        const off = i * s.partSize;
        const len = Math.min(s.partSize, size - off);
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, off);
        let ok = false;
        for (let t = 0; t < 4 && !ok; t++) {
          try {
            const res = await guiDoan(s.urls[i], buf);
            if (res.ok) {
              parts[i] = { partNumber: i + 1, etag: res.etag };
              ok = true;
            } else if (t < 3) await sleep(2000 * (t + 1));
          } catch (e) {
            if (t < 3) await sleep(2000 * (t + 1));
          }
        }
        if (!ok) throw new Error(`Gửi đoạn ${i + 1}/${n} lỗi`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PAR, n) }, worker));
  } catch (e) {
    void post("/api/upload", { action: "abort", key: s.key, uploadId: s.uploadId }).catch(() => {});
    throw e;
  } finally {
    await fh.close().catch(() => {});
  }
  const c = await post("/api/upload", { action: "complete", key: s.key, uploadId: s.uploadId, parts, name });
  if (!c.ok) throw new Error(`Hoàn tất lỗi ${c.status}`);
  const done = await c.json();
  return { key: done.key, size: done.size, type: done.type || "" };
}

async function setState(id, patch) {
  await post("/api/kho", { action: "sync-set", sync_id: id, patch }).catch(() => {});
}

async function scan(s, root) {
  const t0 = Date.now();
  if (!fs.existsSync(root)) {
    await setState(s.id, { loi: "Không thấy thư mục này trên máy", trang_thai: null, can_quet: false, quet_luc: new Date().toISOString() });
    return;
  }
  await setState(s.id, { trang_thai: "Đang quét…", loi: null });
  const mr = await api(`/api/kho?map=${encodeURIComponent(s.id)}`);
  if (!mr.ok) throw new Error(`Không đọc được Kho (${mr.status})`);
  const map = (await mr.json()).map || {};
  const files = await walk(root);
  const now = Date.now();
  let waiting = 0;
  const todo = files.filter((f) => {
    if (!(f.size > 0) || f.size > MAX_SIZE) return false;
    if (Number(map[f.rel]) === f.size) return false;
    if (now - f.mtime < QUIET_MS) {
      waiting++;
      return false;
    }
    return true;
  });
  let done = 0;
  let fail = 0;
  let lastErr = null;
  let batch = [];
  let batchAt = 0;
  const naps = [];
  const flush = () => {
    if (!batch.length) return;
    const items = batch;
    batch = [];
    naps.push(
      post("/api/kho", { action: "sync-nap", sync_id: s.id, items })
        .catch(() => null)
        .then((r) => {
          if (!r || !r.ok) {
            fail += items.length;
            done -= items.length;
            lastErr = `Xếp kệ lỗi ${r ? r.status : "mạng"}`;
          }
        }),
    );
  };
  // file đã lên xong mà chưa đủ lô: chờ tối đa BATCH_WAIT rồi đưa vào Kho
  const tm = setInterval(() => {
    if (batch.length && Date.now() - batchAt >= BATCH_WAIT) flush();
  }, 1000);
  let next = 0;
  let begun = 0;
  const worker = async () => {
    while (next < todo.length) {
      const f = todo[next++];
      begun++;
      void setState(s.id, { trang_thai: `Đang tải lên ${Math.min(begun, todo.length)}/${todo.length}: ${path.basename(f.rel)}` });
      try {
        const u = await upload(path.join(root, f.rel), f.rel, f.size);
        if (!batch.length) batchAt = Date.now();
        batch.push({ nguon_id: f.rel, nguon_path: path.dirname(f.rel) === "." ? "" : path.dirname(f.rel), name: path.basename(f.rel), nguon_size: f.size, ...u });
        done++;
        if (batch.length >= BATCH || next >= todo.length) flush();
      } catch (e) {
        fail++;
        lastErr = `${path.basename(f.rel)}: ${e && e.message ? e.message : e}`;
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(FILES_PAR, todo.length) }, worker));
  } finally {
    clearInterval(tm);
  }
  flush();
  await Promise.all(naps);
  // còn file đang lưu dở: quét lại khi nó lưu xong
  if (waiting) {
    dirty.add(root);
    later(QUIET_MS + 2000);
  }
  const at = new Date();
  const hh = at.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  const line = todo.length ? `${hh}: lên ${done} file${fail ? `, ${fail} lỗi` : ""}` : `${hh}: không có gì mới`;
  await setState(s.id, {
    quet_luc: at.toISOString(),
    can_quet: false,
    trang_thai: waiting ? `${line} (${waiting} file đang lưu, lượt sau)` : line,
    loi: lastErr,
  });
  lastScan.set(s.id, Date.now());
  console.log("kho-sync", s.id, line, `${Math.round((Date.now() - t0) / 1000)}s`);
}

/** 2 thư mục trùng hoặc lồng nhau */
function longNhau(a, b) {
  const x = path.resolve(a) + path.sep;
  const y = path.resolve(b) + path.sep;
  return x.startsWith(y) || y.startsWith(x);
}

// ---------- "Về máy": Kho → folder trên máy ----------
function soVe(id) {
  return path.join(app.getPath("userData"), "kho-ve", `${String(id).replace(/[^\w-]/g, "")}.json`);
}
/** tải 1 file của Kho về đường dẫn dest (ghi ra file tạm rồi đổi tên), theo giới hạn tốc độ */
async function taiVe(key, dest) {
  const url = `/api/files/${String(key).split("/").map(encodeURIComponent).join("/")}?download=1`;
  const res = await api(url);
  if (!res.ok || !res.body) throw new Error(`Tải lỗi ${res.status}`);
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.kho-tai`;
  const fh = await fs.promises.open(tmp, "w");
  try {
    const rd = res.body.getReader();
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      await xin(value.length);
      await fh.write(value);
    }
  } catch (e) {
    await fh.close().catch(() => {});
    await fs.promises.unlink(tmp).catch(() => {});
    throw e;
  }
  await fh.close();
  await fs.promises.rename(tmp, dest);
  return fs.statSync(dest);
}
async function veMay(s, root) {
  if (!fs.existsSync(root)) {
    await setState(s.id, { loi: "Không thấy thư mục này trên máy", trang_thai: null, can_quet: false, quet_luc: new Date().toISOString() });
    return;
  }
  await setState(s.id, { trang_thai: "Đang xem file mới trong Kho…", loi: null });
  const r = await api(`/api/kho?ve=${encodeURIComponent(s.id)}`);
  if (!r.ok) throw new Error(`Không đọc được Kho (${r.status})`);
  const files = (await r.json()).files || [];
  let so = {};
  try {
    so = JSON.parse(fs.readFileSync(soVe(s.id), "utf8")) || {};
  } catch (e) {}
  const luu = () => {
    try {
      fs.mkdirSync(path.dirname(soVe(s.id)), { recursive: true });
      fs.writeFileSync(soVe(s.id), JSON.stringify(so));
    } catch (e) {}
  };
  const goc = path.resolve(root) + path.sep;
  let moi = 0;
  let de = 0;
  let giu = 0;
  let loi = null;
  let i = 0;
  for (const f of files) {
    i++;
    const dest = path.resolve(root, String(f.path || ""));
    if (!dest.startsWith(goc)) continue; // không ghi ra ngoài folder đã chọn
    const cu = so[f.id];
    let st = null;
    try {
      st = fs.statSync(dest);
    } catch (e) {}
    // Kho đổi chỗ file (gắn KV / Round / Master, anh Nam 15/12): dời file cũ trên máy sang chỗ mới, khỏi tải lại
    if (cu && cu.path && cu.path !== f.path && !st) {
      const cuAbs = path.resolve(root, String(cu.path));
      try {
        const c = cuAbs.startsWith(goc) ? fs.statSync(cuAbs) : null;
        if (c && c.isFile() && c.size === cu.size && Math.abs(c.mtimeMs - cu.mtime) <= 2000) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.renameSync(cuAbs, dest);
          st = fs.statSync(dest);
          so[f.id] = { ...cu, path: f.path, mtime: st.mtimeMs };
          luu();
          continue;
        }
      } catch (e) {}
    }
    if (cu && cu.key === f.key && st && st.size === cu.size) continue; // đã có, không đổi
    if (st && !cu) {
      // file có sẵn trên máy (không phải app tải về): trùng dung lượng thì nhận luôn, khác thì để yên
      if (st.size === f.size) so[f.id] = { key: f.key, size: st.size, mtime: st.mtimeMs, path: f.path };
      else giu++;
      continue;
    }
    if (st && cu && Math.abs(st.mtimeMs - cu.mtime) > 2000) {
      giu++; // người dùng đã sửa file trên máy: để yên
      continue;
    }
    try {
      void setState(s.id, { trang_thai: `Đang tải về ${i}/${files.length}: ${path.basename(dest)}` });
      const t = await taiVe(f.key, dest);
      so[f.id] = { key: f.key, size: t.size, mtime: t.mtimeMs, path: f.path };
      if (cu) de++;
      else moi++;
      luu();
    } catch (e) {
      loi = `${path.basename(dest)}: ${e && e.message ? e.message : e}`;
    }
  }
  luu();
  const at = new Date();
  const hh = at.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  const viec = [moi ? `về ${moi} file mới` : "", de ? `cập nhật ${de} file` : ""].filter(Boolean).join(", ");
  const line = `${hh}: ${viec || "không có gì mới"}`;
  await setState(s.id, { quet_luc: at.toISOString(), can_quet: false, trang_thai: giu ? `${line} · ${giu} file trên máy đã sửa nên để yên` : line, loi });
  lastScan.set(s.id, Date.now());
}

/** quét sớm hơn lượt thường (sau khi thư mục có thay đổi) */
function later(ms) {
  clearTimeout(soon);
  soon = setTimeout(() => {
    if (busy) return later(5000);
    clearTimeout(timer);
    tick(false);
  }, ms);
}

/** theo dõi thư mục: có file mới / đổi → đánh dấu, quét sau khi file yên ~20 giây */
function watch(root) {
  if (watchers.has(root)) return;
  try {
    const w = fs.watch(root, { recursive: true }, (_ev, name) => {
      const base = name ? path.basename(String(name)) : "";
      if (base && junk(base)) return;
      dirty.add(root);
      later(QUIET_MS + 2000);
    });
    w.on("error", () => {
      try {
        w.close();
      } catch (e) {}
      watchers.delete(root);
    });
    watchers.set(root, w);
  } catch (e) {
    watchers.set(root, null); // máy không hỗ trợ: vẫn quét 5 phút một lần
  }
}

/**
 * Anh Nam 14/12: chỉ tự đồng bộ khi máy dùng Wi-Fi (hoặc mạng dây), không tự chạy khi phát từ điện thoại / mạng di động.
 * Mac: xem cổng mạng đang ra Internet (route mặc định). Điểm phát iPhone (cổng 172.20.10.1), iPhone USB, Bluetooth → không.
 * Bấm "Đồng bộ ngay" thì vẫn chạy (người dùng tự chọn). Máy khác Mac: luôn cho chạy.
 */
const tamDung = new Set(); // thư mục đang tạm dừng vì không có Wi-Fi (báo 1 lần)
let mangLuc = 0;
let mangOk = true;
async function mangDuocPhep() {
  if (process.platform !== "darwin") return true;
  if (Date.now() - mangLuc < 30_000) return mangOk;
  const { execFile } = require("child_process");
  const run = (cmd, args) =>
    new Promise((res) => execFile(cmd, args, { timeout: 4000 }, (err, out) => res(err ? "" : String(out))));
  let ok = false;
  try {
    const r = await run("/sbin/route", ["-n", "get", "default"]);
    const dev = (r.match(/interface:\s*(\S+)/) || [])[1];
    const gw = (r.match(/gateway:\s*(\S+)/) || [])[1] || "";
    if (dev && !gw.startsWith("172.20.10.")) {
      const ports = await run("/usr/sbin/networksetup", ["-listallhardwareports"]);
      const m = ports.split(/\n\s*\n/).find((b) => new RegExp(`Device:\\s*${dev}\\b`).test(b));
      const ten = m ? (m.match(/Hardware Port:\s*(.+)/) || [])[1] || "" : "";
      // utun / VPN không có trong danh sách cổng: coi như được (máy đang có mạng thật phía sau)
      ok = !/iphone|bluetooth|modem|wwan|cellular/i.test(ten);
    }
  } catch (e) {
    ok = true;
  }
  mangOk = ok;
  mangLuc = Date.now();
  return ok;
}

async function tick(force) {
  if (busy) return;
  busy = true;
  let next = TICK_MS;
  try {
    const c = cfg();
    const r = await api(`/api/kho?may=${encodeURIComponent(c.device)}&v=2`);
    if (r.status === 401) next = 3 * TICK_MS;
    else if (r.ok) {
      const { syncs } = await r.json();
      const veRoots = (syncs || []).filter((x) => x.chieu === "ve").map((x) => x.nguon);
      for (const s of syncs || []) {
        const root = c.dirs.find((d) => d === s.nguon); // chỉ thư mục tự chọn trên máy này
        if (!root) continue;
        if (s.chieu === "ve") {
          const lastV = lastScan.get(s.id) || 0;
          if (!(force || s.can_quet || !lastV || (s.tu_dong && Date.now() - lastV >= EVERY_MS))) continue;
          if (!force && !s.can_quet && !(await mangDuocPhep())) continue;
          try {
            await veMay(s, root);
          } catch (e) {
            lastScan.set(s.id, Date.now());
            await setState(s.id, { loi: String(e && e.message ? e.message : e).slice(0, 200), trang_thai: null, can_quet: false });
          }
          continue;
        }
        // folder lên Kho mà chứa / nằm trong folder "Về máy": không quét (file vừa tải về sẽ bị up lại)
        if (veRoots.some((v) => longNhau(v, root))) {
          void setState(s.id, { loi: "Folder này chứa / nằm trong folder Về máy, không quét để tránh up lại", trang_thai: null, can_quet: false });
          continue;
        }
        watch(root);
        const last = lastScan.get(s.id) || 0;
        const changed = s.tu_dong && dirty.has(root);
        if (!(force || s.can_quet || !last || changed || (s.tu_dong && Date.now() - last >= EVERY_MS))) continue;
        // tự chạy (không phải bấm "Đồng bộ ngay"): chỉ khi đang dùng Wi-Fi / mạng dây
        if (!force && !s.can_quet && !(await mangDuocPhep())) {
          if (!tamDung.has(s.id)) void setState(s.id, { trang_thai: "Tạm dừng: máy không dùng Wi-Fi (bấm Đồng bộ ngay để chạy)" });
          tamDung.add(s.id);
          continue;
        }
        dirty.delete(root);
        tamDung.delete(s.id);
        try {
          await scan(s, root);
        } catch (e) {
          lastScan.set(s.id, Date.now());
          await setState(s.id, { loi: String(e && e.message ? e.message : e).slice(0, 200), trang_thai: null, can_quet: false });
        }
      }
    }
  } catch (e) {}
  busy = false;
  clearTimeout(timer);
  timer = setTimeout(() => tick(false), next);
}

// ---------- xếp lại folder trên máy theo kệ của Kho (anh Nam 14/12) ----------
// Dời file vào <folder>/<Khách>/<Kệ>/<Ngăn>/tên file. Chỉ dời, không xoá, không đổi tên (trùng tên thì thêm " (2)").
// Mỗi lần xếp ghi sổ để Hoàn tác (userData/kho-xep/<sync id>.json, giữ 5 lần gần nhất).
// Báo Kho đường dẫn mới (sync-doi) để lượt quét sau không up lại.
function soXep(id) {
  return path.join(app.getPath("userData"), "kho-xep", `${String(id).replace(/[^\w-]/g, "")}.json`);
}
function docSo(id) {
  try {
    const a = JSON.parse(fs.readFileSync(soXep(id), "utf8"));
    return Array.isArray(a) ? a : [];
  } catch (e) {
    return [];
  }
}
function ghiSo(id, a) {
  fs.mkdirSync(path.dirname(soXep(id)), { recursive: true });
  fs.writeFileSync(soXep(id), JSON.stringify(a.slice(-5)));
}
async function choRanh() {
  for (let i = 0; busy && i < 240; i++) await sleep(500);
  if (busy) throw new Error("Đang đồng bộ, thử lại sau ít phút");
  busy = true;
}
async function gocCua(id) {
  const c = cfg();
  const r = await api(`/api/kho?may=${encodeURIComponent(c.device)}`);
  if (!r.ok) throw new Error(`Không đọc được Kho (${r.status})`);
  const s = ((await r.json()).syncs || []).find((x) => x.id === id);
  const root = s && c.dirs.find((d) => d === s.nguon);
  if (!root || !fs.existsSync(root)) throw new Error("Folder này không nằm trên máy này");
  return root;
}
/** báo Kho đường dẫn mới, từng lô 300 */
async function baoDoi(id, doi) {
  let so = 0;
  for (let i = 0; i < doi.length; i += 300) {
    const r = await post("/api/kho", { action: "sync-doi", sync_id: id, doi: doi.slice(i, i + 300) });
    const j = r.ok ? await r.json().catch(() => null) : null;
    if (!j || !j.ok) throw new Error((j && j.text) || `Lỗi ${r.status}`);
    so += j.so || 0;
  }
  return so;
}
/** xoá thư mục rỗng còn lại (chỉ có .DS_Store thì cũng coi là rỗng), không đụng tới chính folder gốc */
async function donRong(root, dirs) {
  const list = [...new Set(dirs)].sort((a, b) => b.length - a.length);
  for (let d of list) {
    while (d && d !== "." && d !== "") {
      const abs = path.join(root, d);
      try {
        const ents = await fs.promises.readdir(abs);
        if (ents.some((n) => n !== ".DS_Store")) break;
        if (ents.length) await fs.promises.unlink(path.join(abs, ".DS_Store")).catch(() => {});
        await fs.promises.rmdir(abs);
      } catch (e) {
        break;
      }
      d = path.dirname(d);
    }
  }
}
async function cho(abs) {
  try {
    await fs.promises.access(abs);
    return true;
  } catch (e) {
    return false;
  }
}
/** thu: true = chỉ đếm (để hỏi người dùng trước) → { so, bo } */
async function xepMay(id, thu) {
  const root = await gocCua(id);
  const r = await api(`/api/kho?xep_may=${encodeURIComponent(id)}`);
  if (!r.ok) throw new Error(`Không đọc được Kho (${r.status})`);
  const items = ((await r.json()).items || []).filter((x) => x.cu && x.moi && x.cu !== x.moi && !x.cu.split("/").includes(".."));
  const viec = [];
  let bo = 0;
  for (const x of items) {
    const abs = path.join(root, x.cu);
    try {
      const st = await fs.promises.stat(abs);
      if (!st.isFile() || (x.size && st.size !== x.size)) {
        bo++; // file đã đổi / đang sửa: để yên, lượt sau
        continue;
      }
    } catch (e) {
      bo++; // không còn trên máy
      continue;
    }
    viec.push(x);
  }
  if (thu) return { so: viec.length, bo };
  await choRanh();
  const doi = [];
  try {
    const dung = new Set();
    for (const x of viec) {
      let moi = x.moi;
      const ext = path.extname(moi);
      for (let k = 2; dung.has(moi.toLowerCase()) || (await cho(path.join(root, moi))); k++) moi = `${x.moi.slice(0, x.moi.length - ext.length)} (${k})${ext}`;
      dung.add(moi.toLowerCase());
      try {
        await fs.promises.mkdir(path.dirname(path.join(root, moi)), { recursive: true });
        await fs.promises.rename(path.join(root, x.cu), path.join(root, moi));
        doi.push({ cu: x.cu, moi });
      } catch (e) {
        bo++;
      }
    }
    if (doi.length) {
      ghiSo(id, [...docSo(id), { at: new Date().toISOString(), goc: root, doi }]);
      try {
        await baoDoi(id, doi);
      } catch (e) {
        // Kho không nhận: trả file về chỗ cũ cho khỏi up lại
        for (const d of doi.slice().reverse()) await fs.promises.rename(path.join(root, d.moi), path.join(root, d.cu)).catch(() => {});
        ghiSo(id, docSo(id).slice(0, -1));
        throw e;
      }
      await donRong(root, doi.map((d) => path.dirname(d.cu)));
    }
  } finally {
    busy = false;
  }
  return { so: doi.length, bo, coHoanTac: true };
}
/** trả lần xếp gần nhất về chỗ cũ */
async function hoanTac(id) {
  const root = await gocCua(id);
  const so = docSo(id);
  const lan = so[so.length - 1];
  if (!lan) return { so: 0, het: true };
  await choRanh();
  const lai = [];
  try {
    for (const d of lan.doi.slice().reverse()) {
      const tu = path.join(root, d.moi);
      const ve = path.join(root, d.cu);
      if (!(await cho(tu)) || (await cho(ve))) continue;
      try {
        await fs.promises.mkdir(path.dirname(ve), { recursive: true });
        await fs.promises.rename(tu, ve);
        lai.push({ cu: d.moi, moi: d.cu });
      } catch (e) {}
    }
    if (lai.length) await baoDoi(id, lai);
    ghiSo(id, so.slice(0, -1));
    await donRong(root, lai.map((d) => path.dirname(d.cu)));
  } finally {
    busy = false;
  }
  return { so: lai.length, con: so.length - 1 };
}
/**
 * Trả folder về như cũ kể cả khi đã gỡ sync (anh Nam 15/12): người dùng chọn lại folder,
 * app tìm sổ xếp khớp folder đó (theo goc, hoặc sổ cũ chưa có goc thì theo file đang nằm ở chỗ mới),
 * dời ngược mọi lần xếp, mới nhất trước. Sync còn thì báo Kho đường dẫn cũ, gỡ rồi thì thôi.
 */
async function traCu(chon, win) {
  const o = { title: "Chọn folder đã xếp theo kệ để trả về như cũ", buttonLabel: "Trả folder này về như cũ", properties: ["openDirectory"] };
  const r = chon ? { filePaths: [chon] } : await (win ? dialog.showOpenDialog(win, o) : dialog.showOpenDialog(o));
  if (r.canceled || !r.filePaths[0]) return { huy: true };
  const root = path.resolve(r.filePaths[0]);
  const dir = path.join(app.getPath("userData"), "kho-xep");
  let ten = [];
  try {
    ten = (await fs.promises.readdir(dir)).filter((f) => f.endsWith(".json"));
  } catch (e) {}
  let so = 0;
  let sot = 0;
  let khop = 0;
  await choRanh();
  try {
    for (const f of ten) {
      const id = f.slice(0, -5);
      const lan = docSo(id);
      if (!lan.length) continue;
      // sổ khớp folder: có goc trùng, hoặc (sổ cũ) phần lớn file đang nằm ở chỗ mới trong folder này
      let hop = lan.some((x) => x.goc && path.resolve(x.goc) === root);
      if (!hop && !lan.some((x) => x.goc)) {
        const thu = lan.flatMap((x) => x.doi || []).slice(-30);
        let co = 0;
        for (const d of thu) if (await cho(path.join(root, d.moi))) co++;
        hop = thu.length > 0 && co * 2 >= thu.length;
      }
      if (!hop) continue;
      khop++;
      const lai = [];
      for (const x of lan.slice().reverse()) {
        for (const d of (x.doi || []).slice().reverse()) {
          if (String(d.cu).split("/").includes("..") || String(d.moi).split("/").includes("..")) continue;
          const tu = path.join(root, d.moi);
          const ve = path.join(root, d.cu);
          if (!(await cho(tu)) || (await cho(ve))) {
            sot++;
            continue;
          }
          try {
            await fs.promises.mkdir(path.dirname(ve), { recursive: true });
            await fs.promises.rename(tu, ve);
            lai.push({ cu: d.moi, moi: d.cu });
          } catch (e) {
            sot++;
          }
        }
      }
      so += lai.length;
      if (lai.length) await baoDoi(id, lai).catch(() => {}); // sync đã gỡ: Kho không cần biết
      try {
        await fs.promises.unlink(soXep(id));
      } catch (e) {}
      await donRong(root, lai.map((d) => path.dirname(d.cu)));
    }
  } finally {
    busy = false;
  }
  return { so, sot, khop, folder: path.basename(root) };
}

async function xepOp(op, id, thu, chon, win) {
  try {
    // chon: folder đã chọn sẵn trong hộp thoại của app con Kho (sub-hub); trang web không tự đưa đường dẫn được
    if (op === "tra-cu") return { ok: true, ...(await traCu(chon, win)) };
    if (op === "xep") return { ok: true, ...(await xepMay(String(id), !!thu)) };
    if (op === "hoan-tac") return { ok: true, ...(await hoanTac(String(id))) };
    if (op === "so") return { ok: true, lan: docSo(String(id)).length };
  } catch (e) {
    return { ok: false, text: String(e && e.message ? e.message : e).slice(0, 200) };
  }
  return { ok: false, text: "Không rõ việc" };
}

/** thêm thư mục đồng bộ (đã được người dùng chọn qua hộp thoại của app) */
function addDir(dir) {
  const d = path.resolve(String(dir));
  if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) return null;
  const c = cfg();
  if (!c.dirs.includes(d)) c.dirs.push(d);
  save(c);
  return { path: d, name: path.basename(d), device: c.device, deviceName: deviceName() };
}
const device = () => ({ device: cfg().device, deviceName: deviceName() });
function now() {
  setTimeout(() => tick(true), 300);
  return true;
}

function start() {
  if (started) return;
  started = true;
  // trang Kho: chọn thư mục trên máy này → { path, name, device, deviceName }
  ipcMain.handle("pt:kho-pick", async (e) => {
    if (!fromSite(e)) return null;
    const w = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(w, {
      title: "Chọn thư mục đồng bộ với Kho Data",
      buttonLabel: "Đồng bộ thư mục này",
      properties: ["openDirectory"],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return addDir(r.filePaths[0]);
  });
  ipcMain.handle("pt:kho-device", (e) => (fromSite(e) ? device() : null));
  // "Đồng bộ ngay" bấm trên chính máy này: quét luôn, không chờ lượt hỏi
  ipcMain.handle("pt:kho-now", (e) => (fromSite(e) ? now() : false));
  // xếp folder trên máy theo kệ / hoàn tác / số lần đã xếp
  ipcMain.handle("pt:kho-xep", (e, op, id, thu) => (fromSite(e) ? xepOp(op, id, thu, null, BrowserWindow.fromWebContents(e.sender)) : null));
  // tốc độ tải lên (nhe / vua / nhanh / max) + tạm dừng: đọc khi set rỗng
  ipcMain.handle("pt:kho-toc", (e, set) => (fromSite(e) ? tocOp(set) : null));
  // vừa mở app: quét 1 lượt (bắt thay đổi lúc app tắt)
  timer = setTimeout(() => tick(false), 20_000);
}

// app con Kho Data (Mac) chọn thư mục trong cửa sổ của nó, rồi nhờ app chính (nơi chạy đồng bộ) ghi lại qua sub-hub.js
module.exports = { start, addDir, device, now, xepOp, tocOp };
