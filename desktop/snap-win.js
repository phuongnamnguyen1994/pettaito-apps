// Ghép dính kiểu Blender — phần "tay chân" chạy trong từng app (app chính + mỗi app con):
// theo dõi cửa sổ của app này (kéo, đổi cỡ, thu nhỏ, bấm vào…) báo về bộ não snap.js ở app chính,
// và làm theo lệnh của bộ não (dời / đổi cỡ, thu nhỏ, đưa lên trước). Thêm menu "Tách ra (Split)".
// Cửa sổ muốn được nhớ chỗ khi mở lại: gán w.ptSnapKey ngay sau khi tạo. Không cho ghép: w.ptSnapSkip = true.
const { BrowserWindow, Menu, ipcMain } = require("electron");
const HIDDEN = require("./hidden-wc");

let opts = null; // { report(wid, ev, b, info), split(wid, all) }
const tracked = new Set(); // id cửa sổ đang theo dõi
let applying = 0; // đang dời cửa sổ theo lệnh bộ não -> không báo ngược lại

function infoOf(w) {
  const [minW, minH] = w.getMinimumSize();
  return { key: w.ptSnapKey || null, b: w.getBounds(), minW: Math.max(minW || 0, 200), minH: Math.max(minH || 0, 150), vis: w.isVisible() && !w.isMinimized() };
}

function track(w) {
  if (!w || w.isDestroyed() || w.ptSnapSkip || tracked.has(w.id)) return;
  if (HIDDEN.has(w.webContents.id) || w.getParentWindow()) return; // cửa sổ chạy ẩn / hộp thoại con
  const wid = w.id;
  tracked.add(wid);
  const say = (ev) => {
    if (applying || w.isDestroyed()) return;
    opts?.report(wid, ev, w.getBounds());
  };
  for (const ev of ["move", "moved", "resize", "resized"]) w.on(ev, () => say(ev));
  w.on("minimize", () => say("min"));
  w.on("restore", () => say("restore"));
  w.on("focus", () => say("focus"));
  w.on("show", () => say("show"));
  w.on("hide", () => say("hide"));
  w.on("maximize", () => say("max"));
  w.on("enter-full-screen", () => say("max"));
  w.on("closed", () => {
    tracked.delete(wid);
    opts?.report(wid, "close", null);
  });
  // chuột phải trong trang (chỗ trang không có menu riêng) khi đang ghép -> menu Tách ra
  w.webContents.on("context-menu", (_e, p) => {
    if (w.ptSnapGrouped) popup(w, p);
  });
  // trang tải lại -> báo lại cho preload biết đang ghép (chuột phải ở thanh trên cùng)
  w.webContents.on("did-finish-load", () => {
    if (w.ptSnapGrouped) w.webContents.send("pt:snap-grouped", true);
  });
  // Windows: chuột phải lên thanh tiêu đề
  w.on("system-context-menu", (e) => {
    if (!w.ptSnapGrouped) return;
    e.preventDefault();
    popup(w, null);
  });
  opts?.report(wid, "open", null, infoOf(w));
}

function popup(w, p) {
  const items = [];
  if (p && p.isEditable) items.push({ role: "cut" }, { role: "copy" }, { role: "paste" }, { type: "separator" });
  else if (p && p.selectionText) items.push({ role: "copy" }, { type: "separator" });
  items.push(
    { label: "Tách ra khỏi khối (Split)", click: () => opts?.split(w.id, false) },
    { label: "Tách hết cả khối", click: () => opts?.split(w.id, true) },
  );
  Menu.buildFromTemplate(items).popup({ window: w });
}

/** làm theo lệnh bộ não: m = { k: "set", b } | { k: "cmd", c: "min"|"restore"|"raise" } | { k: "grouped", on } */
function apply(wid, m) {
  const w = BrowserWindow.fromId(wid);
  if (!w || w.isDestroyed() || !m) return;
  if (m.k === "set" && m.b) {
    // phóng to / toàn màn hình / đang thu nhỏ: không dời được -> báo chỗ thật để bộ não không tưởng là đã dính
    if (w.isMaximized() || w.isFullScreen() || w.isMinimized()) return void opts?.report(wid, "sync", w.getBounds());
    applying++;
    try {
      w.setBounds(m.b, !!m.anim && process.platform === "darwin");
    } finally {
      applying--;
    }
    // macOS không cho đặt đúng chỗ (vướng thanh menu, cỡ tối thiểu…) -> báo chỗ thật
    if (!m.anim) {
      const a = w.getBounds();
      if (Math.abs(a.x - m.b.x) > 3 || Math.abs(a.y - m.b.y) > 3 || Math.abs(a.width - m.b.width) > 3 || Math.abs(a.height - m.b.height) > 3) opts?.report(wid, "sync", a);
    }
  } else if (m.k === "cmd") {
    applying++;
    try {
      if (m.c === "min" && !w.isMinimized()) w.minimize();
      else if (m.c === "restore" && w.isMinimized()) w.restore();
      else if (m.c === "raise" && !w.isFocused()) w.moveTop();
    } finally {
      applying--;
    }
  } else if (m.k === "grouped") {
    w.ptSnapGrouped = !!m.on;
    try {
      w.webContents.send("pt:snap-grouped", !!m.on);
    } catch {}
  }
}

/** tay cầm cho bộ não khi cửa sổ nằm cùng app với bộ não */
function handle(wid) {
  return {
    set: (b, anim) => apply(wid, { k: "set", b, anim }),
    cmd: (c) => apply(wid, { k: "cmd", c }),
    grouped: (on) => apply(wid, { k: "grouped", on }),
  };
}

/** mục cho menu Window trên thanh menu (cửa sổ đang chọn) */
function menuItems() {
  const pick = (all) => () => {
    const w = BrowserWindow.getFocusedWindow();
    if (w) opts?.split(w.id, all);
  };
  return [
    { label: "Tách ra khỏi khối (Split)", accelerator: "Alt+CmdOrCtrl+S", click: pick(false) },
    { label: "Tách hết cả khối", click: pick(true) },
  ];
}

/** bắt đầu theo dõi mọi cửa sổ của app này */
function start(o) {
  opts = o;
  const { app } = require("electron");
  // đợi 1 nhịp: chỗ tạo cửa sổ kịp gán ptSnapKey / ptSnapSkip, cửa sổ ẩn kịp vào HIDDEN
  app.on("browser-window-created", (_e, w) => setImmediate(() => track(w)));
  for (const w of BrowserWindow.getAllWindows()) track(w);
  ipcMain.on("pt:snap-menu", (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w && w.ptSnapGrouped) popup(w, null);
  });
}

/** báo lại mọi cửa sổ đang mở (app con vừa nối lại với app chính) */
function resync() {
  for (const wid of tracked) {
    const w = BrowserWindow.fromId(wid);
    if (w && !w.isDestroyed()) opts?.report(wid, "open", null, infoOf(w));
  }
}

module.exports = { start, apply, handle, menuItems, resync };
