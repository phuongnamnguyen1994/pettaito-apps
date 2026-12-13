// Tải file về máy kiểu Chrome
// - Tự lưu vào thư mục Tải về (trùng tên thì thêm " (1)", " (2)"…), không hỏi chỗ lưu.
// - Báo tiến trình / tải xong cho trang web (ô thông báo góc trên bên phải, trang tự vẽ).
// - Trang chưa có ô thông báo (web cũ) hoặc cửa sổ đang ẩn -> thông báo hệ thống, bấm vào mở thư mục chứa file.
const { app, ipcMain, shell, Notification, BrowserWindow, nativeImage } = require("electron");
const HIDDEN = require("./hidden-wc");
const path = require("path");
const fs = require("fs");

const items = new Map(); // id -> { item, path, name, wc }
// Tải thẳng từ kho R2 (trang xin link ký sẵn rồi nhờ app tải): link R2 -> key file trong chat, để vẫn nhớ "file đã tải về máy"
const pendingKeys = new Map(); // url -> key
const uiReady = new Set(); // webContents id của các trang đã có ô thông báo tải file
let seq = 0;

/** tên file chưa có trong thư mục: "a.pdf" -> "a (1).pdf" -> "a (2).pdf"… */
function uniquePath(dir, name) {
  const safe = String(name || "file").replace(/[\/\\:*?"<>|]/g, "_").slice(0, 180) || "file";
  const ext = path.extname(safe);
  const base = safe.slice(0, safe.length - ext.length);
  const taken = new Set([...items.values()].filter((d) => d.state === "progressing").map((d) => d.path));
  let p = path.join(dir, safe);
  for (let i = 1; fs.existsSync(p) || taken.has(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

function info(id) {
  const d = items.get(id);
  if (!d) return null;
  const total = d.item.getTotalBytes();
  return { id, name: path.basename(d.path), state: d.state, received: d.item.getReceivedBytes(), total };
}

function send(id) {
  const d = items.get(id);
  if (!d || !d.wc || d.wc.isDestroyed()) return;
  d.wc.send("pt:download", info(id));
}

/** trang có tự hiện được ô thông báo không (đã đăng ký + cửa sổ đang mở trên màn hình) */
function pageShows(wc) {
  if (!wc || wc.isDestroyed() || !uiReady.has(wc.id)) return false;
  const w = BrowserWindow.fromWebContents(wc);
  return !!w && w.isVisible() && !w.isMinimized();
}

// Thông báo phải được giữ lại (Set) cho tới khi bấm / đóng: nếu bị dọn bộ nhớ thì bấm vào macOS chỉ mở app Pettaito,
// không chạy tới đoạn mở thư mục (lỗi anh Nam báo 03/12).
const notes = new Set();
let folderClickAt = 0;
/** true ngay sau khi bấm thông báo tải xong: main.js bỏ qua việc tự bật cửa sổ Pettaito (sự kiện "activate") */
const openingFolder = () => Date.now() - folderClickAt < 2000;

function notifyDone(d) {
  if (!Notification.isSupported()) return;
  const note = new Notification({ title: "Đã tải xong", body: `${path.basename(d.path)}\nBấm để mở thư mục`, silent: true });
  notes.add(note);
  const drop = () => notes.delete(note);
  note.on("click", () => {
    folderClickAt = Date.now();
    drop();
    // macOS bật app Pettaito lên trước khi báo "click" -> chờ một chút rồi mới mở Finder để Finder nằm trên cùng
    setTimeout(() => shell.showItemInFolder(d.path), 250);
  });
  note.on("close", drop);
  note.on("failed", drop);
  note.show();
}

function setup(ses) {
  ses.on("will-download", (_e, item, wc) => {
    if (wc && HIDDEN.has(wc.id)) return; // cửa sổ chạy ẩn tự lo phần tải về
    const id = String(++seq);
    const file = uniquePath(app.getPath("downloads"), item.getFilename());
    item.setSavePath(file);
    const d = { item, path: file, state: "progressing", wc, key: keyOf(item) };
    items.set(id, d);
    send(id);
    let last = 0;
    item.on("updated", (_ev, state) => {
      d.state = state === "interrupted" ? "interrupted" : "progressing";
      const now = Date.now();
      if (now - last < 250) return; // báo tối đa 4 lần / giây cho nhẹ
      last = now;
      send(id);
    });
    item.once("done", (_ev, state) => {
      d.state = state; // completed | cancelled | interrupted
      send(id);
      if (state !== "completed") return;
      prepIcon(id, file); // làm sẵn ảnh thu nhỏ để kéo file ra ngoài
      if (d.key) remember(d.key, file);
      if (process.platform === "darwin") app.dock?.downloadFinished(file); // icon Tải về trên Dock nhảy lên
      if (!pageShows(wc)) notifyDone(d);
    });
  });
}

/** key file chat của 1 lượt tải: link pettaito.com/api/files/<key> hoặc link R2 trang đã báo trước */
function keyOf(item) {
  const chain = item.getURLChain?.() || [item.getURL()];
  for (const u of chain) {
    const k = keyFromUrl(u) || pendingKeys.get(u);
    if (k) {
      pendingKeys.delete(u);
      return k;
    }
  }
  return null;
}

// Trang nhờ app tải 1 link (link R2 ký sẵn): tải thẳng từ kho, không đi vòng qua máy chủ web (nhanh hơn nhiều).
// Chỉ nhận link của kho R2 / pettaito.com.
ipcMain.on("pt:download-from", (e, { url, key } = {}) => {
  let host = "";
  try {
    const u = new URL(String(url));
    if (u.protocol === "https:") host = u.hostname;
  } catch {}
  if (!/\.r2\.cloudflarestorage\.com$|(^|\.)pettaito\.com$/.test(host)) return;
  if (typeof key === "string" && key) {
    if (pendingKeys.size > 200) pendingKeys.clear();
    pendingKeys.set(String(url), key);
  }
  e.sender.downloadURL(String(url));
});

ipcMain.on("pt:download-ui", (e) => {
  const wc = e.sender;
  if (uiReady.has(wc.id)) return;
  uiReady.add(wc.id);
  wc.once("destroyed", () => uiReady.delete(wc.id));
});
ipcMain.on("pt:download-open", (_e, id) => {
  const d = items.get(String(id));
  if (d && d.state === "completed") shell.openPath(d.path);
});
ipcMain.on("pt:download-show", (_e, id) => {
  const d = items.get(String(id));
  if (d) d.state === "completed" ? shell.showItemInFolder(d.path) : shell.openPath(path.dirname(d.path));
});
ipcMain.on("pt:download-cancel", (_e, id) => {
  const d = items.get(String(id));
  if (d && d.state === "progressing") d.item.cancel();
});

// kéo file đã tải xong ra Finder / màn hình / app khác (như Chrome); hình kéo theo = ảnh thu nhỏ của file
const dragIcons = new Map(); // id -> nativeImage
async function prepIcon(id, file) {
  let img = null;
  try {
    if (nativeImage.createThumbnailFromPath) img = await nativeImage.createThumbnailFromPath(file, { width: 96, height: 96 });
  } catch {}
  if (!img || img.isEmpty()) img = nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png")).resize({ width: 64, height: 64 });
  dragIcons.set(id, img);
}
ipcMain.on("pt:download-drag", (e, id) => {
  const d = items.get(String(id));
  if (!d || d.state !== "completed" || !fs.existsSync(d.path)) return;
  const icon = dragIcons.get(String(id)) || nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png")).resize({ width: 64, height: 64 });
  e.sender.startDrag({ file: d.path, icon });
});

// ===== File trong chat đã tải về máy (kiểu Viber) =====
// Nhớ "file đính kèm <key> đã tải về đường dẫn nào" (lưu trong thư mục dữ liệu của app), để thẻ file trong chat
// hiện ảnh xem trước lấy thẳng từ file trên máy và bấm vào là mở file. Xoá / dời file khỏi máy thì quên.
const INDEX_MAX = 3000;
let index = null; // key -> đường dẫn
const indexFile = () => path.join(app.getPath("userData"), "chat-downloads.json");
function loadIndex() {
  if (index) return index;
  try {
    index = new Map(Object.entries(JSON.parse(fs.readFileSync(indexFile(), "utf8"))));
  } catch {
    index = new Map();
  }
  return index;
}
let saveTimer = null;
function saveIndex() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.writeFileSync(indexFile(), JSON.stringify(Object.fromEntries(loadIndex())));
    } catch {}
  }, 500);
}
/** link tải trong chat: /api/files/<key>?download=1 -> key */
function keyFromUrl(u) {
  try {
    const url = new URL(u);
    if (!/(^|\.)pettaito\.com$|^localhost$/.test(url.hostname)) return null;
    const m = url.pathname.match(/^\/api\/files\/(.+)$/);
    return m ? m[1].split("/").map(decodeURIComponent).join("/") : null;
  } catch {
    return null;
  }
}
function remember(key, file) {
  const idx = loadIndex();
  idx.delete(key); // đưa lên cuối = mới nhất
  idx.set(key, file);
  while (idx.size > INDEX_MAX) idx.delete(idx.keys().next().value);
  saveIndex();
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("pt:local-file", { key });
}
function sameSize(p, size) {
  try {
    const st = fs.statSync(p);
    return st.isFile() && (!size || st.size === size);
  } catch {
    return false;
  }
}
/** đường dẫn file trên máy của một file đính kèm; file tải trước khi có tính năng này: tìm cùng tên + cùng dung lượng trong Tải về */
function localPath(f) {
  const idx = loadIndex();
  const known = idx.get(f.key);
  if (known) {
    if (sameSize(known, 0)) return known;
    idx.delete(f.key);
    saveIndex();
  }
  if (!f.name || !f.size) return null;
  const dir = app.getPath("downloads");
  const safe = String(f.name).replace(/[\/\\:*?"<>|]/g, "_");
  const ext = path.extname(safe);
  const base = safe.slice(0, safe.length - ext.length);
  for (let i = 0; i <= 3; i++) {
    const p = path.join(dir, i ? `${base} (${i})${ext}` : safe);
    if (sameSize(p, f.size)) {
      remember(f.key, p);
      return p;
    }
  }
  return null;
}
// ảnh xem trước (data URL) theo đường dẫn + giờ sửa; macOS tạo được cả PSD / PDF / AI (giống Finder)
const thumbs = new Map();
async function thumbOf(p) {
  let mt = 0;
  try {
    mt = fs.statSync(p).mtimeMs;
  } catch {
    return null;
  }
  const ck = p + "|" + mt;
  if (thumbs.has(ck)) return thumbs.get(ck);
  let img = null;
  try {
    if (nativeImage.createThumbnailFromPath) img = await nativeImage.createThumbnailFromPath(p, { width: 640, height: 640 });
  } catch {}
  if (!img || img.isEmpty()) {
    try {
      img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) {
        const s = img.getSize();
        if (s.width > 640 || s.height > 640) img = img.resize(s.width >= s.height ? { width: 640 } : { height: 640 });
      }
    } catch {}
  }
  let url = null;
  if (img && !img.isEmpty()) {
    // PNG / WebP / GIF có thể trong suốt -> giữ PNG; còn lại JPEG cho nhẹ
    url = /\.(png|webp|gif|psd|tiff?)$/i.test(p) ? img.toDataURL() : "data:image/jpeg;base64," + img.toJPEG(82).toString("base64");
  }
  if (thumbs.size > 300) thumbs.delete(thumbs.keys().next().value);
  thumbs.set(ck, url);
  return url;
}
ipcMain.handle("pt:local-files", async (_e, list) => {
  const out = {};
  for (const f of Array.isArray(list) ? list.slice(0, 200) : []) {
    if (!f || typeof f.key !== "string") continue;
    const p = localPath(f);
    if (!p) continue;
    out[f.key] = { name: path.basename(p), thumb: f.thumb === false ? null : await thumbOf(p) };
  }
  return out;
});
ipcMain.on("pt:local-open", (_e, key) => {
  const p = loadIndex().get(String(key));
  if (p && sameSize(p, 0)) shell.openPath(p);
});
ipcMain.on("pt:local-show", (_e, key) => {
  const p = loadIndex().get(String(key));
  if (p && sameSize(p, 0)) shell.showItemInFolder(p);
});
ipcMain.on("pt:local-drag", (e, key) => {
  const p = loadIndex().get(String(key));
  if (!p || !sameSize(p, 0)) return;
  let icon = null;
  try {
    const t = [...thumbs.entries()].find(([k]) => k.startsWith(p + "|"))?.[1];
    if (t) icon = nativeImage.createFromDataURL(t).resize({ width: 96 });
  } catch {}
  e.sender.startDrag({ file: p, icon: icon || nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png")).resize({ width: 64, height: 64 }) });
});

module.exports = { setup, openingFolder };
