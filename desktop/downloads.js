// Tải file về máy kiểu Chrome
// - Tự lưu vào thư mục Tải về (trùng tên thì thêm " (1)", " (2)"…), không hỏi chỗ lưu.
// - Báo tiến trình / tải xong cho trang web (ô thông báo góc trên bên phải, trang tự vẽ).
// - Trang chưa có ô thông báo (web cũ) hoặc cửa sổ đang ẩn -> thông báo hệ thống, bấm vào mở thư mục chứa file.
const { app, ipcMain, shell, Notification, BrowserWindow } = require("electron");
const path = require("path");
const fs = require("fs");

const items = new Map(); // id -> { item, path, name, wc }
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

function notifyDone(d) {
  if (!Notification.isSupported()) return;
  const note = new Notification({ title: "Đã tải xong", body: `${path.basename(d.path)}\nBấm để mở thư mục`, silent: true });
  note.on("click", () => shell.showItemInFolder(d.path));
  note.show();
}

function setup(ses) {
  ses.on("will-download", (_e, item, wc) => {
    const id = String(++seq);
    const file = uniquePath(app.getPath("downloads"), item.getFilename());
    item.setSavePath(file);
    const d = { item, path: file, state: "progressing", wc };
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
      if (process.platform === "darwin") app.dock?.downloadFinished(file); // icon Tải về trên Dock nhảy lên
      if (!pageShows(wc)) notifyDone(d);
    });
  });
}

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

module.exports = { setup };
