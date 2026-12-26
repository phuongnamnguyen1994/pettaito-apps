// Phía app con (AI ClickOn / Topaz Web) có icon riêng dưới Dock — xem sub-roles.js.
// App con chỉ mở 1 việc: AI ClickOn = trang /aiclickon/ (+ cửa sổ Canva, Dreamina mở từ đó); Văn Phòng = trang /van-phong/; Topaz Web = web Topaz;
// Artifact = các trang artifact (/team/artifact/<mã>), mỗi trang 1 cửa sổ.
// Đăng nhập pettaito.com lấy từ app chính (cookie), không phải đăng nhập lại. Đóng hết cửa sổ = thoát app con.
const { app, BrowserWindow, Menu, shell, session, ipcMain, Notification, screen, nativeImage, dialog } = require("electron");
const path = require("path");
const fs = require("fs");
const net = require("net");
const { spawn } = require("child_process");
const variant = require("./variant.json"); // { name: tên app con, role, hubName, hubSlug }
const { ROLES, socketPath, hubBundlePath, lineStream, cookieForSet } = require("./sub-roles");

const SITE = "https://pettaito.com";
const role = variant.role;
const R = ROLES[role];
const SELFTEST = process.env.PT_SELFTEST === "1";
const HUBTEST = process.env.PT_HUBTEST === "1";
const BG = process.argv.includes("--pt-bg"); // app chính mở nền (Topaz Web tự upscale ẩn)
const HIDDEN = require("./hidden-wc");
const snapWin = require("./snap-win"); // ghép dính kiểu Blender: báo cửa sổ về app chính // kiểm tra lúc đóng gói: nối được app chính + nhận đăng nhập
let gotCookies = false;
let hub = null; // send() tới app chính
let mainWin = null;
let webTools = null;
let downloads = null;

// app con mở trang pettaito.com (cần chép đăng nhập cũ của app chính lần đầu)
// app con không giữ đăng nhập Canva / Dreamina riêng: mở công cụ web thì nhờ app chính
const FWD_TOOLS = ["artifact", "tasks", "tiendo", "gallery", "calendar", "duan"];
const PAGE_ROLES = ["artifact", "vanphong", "kho", "tasks", "tiendo", "gallery", "calendar", "duan"];
const icon = (f) => nativeImage.createFromPath(path.join(__dirname, "assets", f));
const lastUrlFile = () => path.join(app.getPath("userData"), "last-url.txt");

// Lần đầu chạy: chép dữ liệu cũ của AI ClickOn (lịch sử, cài đặt) / đăng nhập Topaz từ app chính sang
function migrateOnce() {
  const dst = app.getPath("userData");
  const mark = path.join(dst, ".copied-from-hub");
  if (fs.existsSync(mark)) return;
  const src = path.join(app.getPath("appData"), variant.hubName, "Partitions");
  const parts = PAGE_ROLES.includes(role) ? { pettaito: ["Local Storage"] } : role === "aiclickon" ? { pettaito: ["Local Storage", "IndexedDB"], "web-canva": ["Local Storage", "Cookies"], "web-dreamina": ["Local Storage", "Cookies"] } : { [`web-${R.tool}`]: ["Local Storage", "Cookies"] };
  for (const [part, items] of Object.entries(parts)) {
    for (const it of items) {
      const from = path.join(src, part, it);
      const to = path.join(dst, "Partitions", part, it);
      try {
        if (fs.existsSync(from) && !fs.existsSync(to)) fs.cpSync(from, to, { recursive: true, errorOnExist: false });
      } catch (e) {
        console.error("migrate", from, e);
      }
    }
  }
  // thư mục lưu ô cắt đã chọn ở app chính
  try {
    const sf = path.join(app.getPath("appData"), variant.hubName, "save-folders.json");
    if (role === "aiclickon" && fs.existsSync(sf)) {
      fs.mkdirSync(dst, { recursive: true });
      fs.copyFileSync(sf, path.join(dst, "save-folders.json"));
    }
  } catch {}
  try {
    fs.mkdirSync(dst, { recursive: true });
    fs.writeFileSync(mark, new Date().toISOString());
  } catch {}
}

// ---------------------------------------------------------------- nối với app chính
function connectHub() {
  return new Promise((resolve) => {
    const file = socketPath(app, variant.hubName);
    let tries = 0;
    let started = false;
    let cookiesIn = null;
    const ready = new Promise((r) => (cookiesIn = r));
    const attempt = () => {
      const sock = net.connect(file);
      let linked = false;
      sock.once("connect", () => {
        linked = true;
        let chain = Promise.resolve(); // xử lý lần lượt: nạp xong cookie rồi mới mở trang
        hub = lineStream(sock, (m) => (chain = chain.then(() => onHubMsg(m, cookiesIn)).catch(() => {})));
        hub({ t: "hi", role });
        if (role === "aiclickon") shareCanva();
        snapWin.resync(); // cửa sổ mở trước lúc nối được -> báo lại
        // báo app chính cửa sổ nào anh đang dùng: bấm icon thanh menu sẽ mở lại đúng cửa sổ này
        app.on("browser-window-focus", () => hub?.({ t: "focused" }));
        // chờ cookie đăng nhập tối đa 4 giây rồi mở trang
        Promise.race([ready, new Promise((r) => setTimeout(r, 4000))]).then(() => resolve(true));
      });
      sock.on("error", () => {});
      sock.on("close", () => {
        if (linked) return app.quit(); // app chính thoát -> app con thoát theo
        // app chính chưa chạy (bấm icon app con ghim trên Dock) -> mở app chính chạy nền rồi thử lại
        if (!started) {
          started = true;
          spawn("/usr/bin/open", ["-g", hubBundlePath(app), "--args", "--pt-hidden"], { detached: true, stdio: "ignore" }).unref();
        }
        if (++tries > 40) return resolve(false); // ~20 giây
        setTimeout(attempt, 500);
      });
    };
    attempt();
  });
}

// AI ClickOn: gửi đăng nhập Canva (cookie canva.com) cho app chính -> app con Topaz Web chạy Canva ẩn dùng chung đăng nhập
let canvaShared = false;
function shareCanva() {
  if (canvaShared) return;
  canvaShared = true;
  const ses = session.fromPartition("persist:web-canva");
  const push = async () => {
    const all = await ses.cookies.get({}).catch(() => []);
    const list = all.filter((c) => /(^|\.)canva\.com$/.test(String(c.domain || "").replace(/^\./, ""))).map(cookieForSet);
    if (list.length) hub?.({ t: "part-cookies", part: "web-canva", list });
  };
  push();
  let t = null;
  ses.cookies.on("changed", () => {
    clearTimeout(t);
    t = setTimeout(push, 3000);
  });
}

async function onHubMsg(m, cookiesIn) {
  const ses = session.fromPartition("persist:pettaito");
  if (m.t === "cookies") {
    for (const c of m.list || []) await ses.cookies.set(c).catch(() => {});
    gotCookies = true;
    cookiesIn();
  } else if (m.t === "cookie" && m.cookie) {
    if (m.removed) await ses.cookies.remove(m.cookie.url, m.cookie.name).catch(() => {});
    else await ses.cookies.set(m.cookie).catch(() => {});
  } else if (m.t === "part-cookies" && m.part === "web-canva" && Array.isArray(m.list)) {
    // app con Topaz Web nhận đăng nhập Canva từ AI ClickOn (cho Canva ẩn)
    const cs = session.fromPartition("persist:web-canva");
    for (const c of m.list) await cs.cookies.set(c).catch(() => {});
  } else if (m.t === "open") openHere(m.url, m.files);
  else if (m.t === "download") localDownload(m);
  else if (m.t === "quit") app.quit();
  else if (m.t === "snap-do") snapWin.apply(Number(m.wid), m);
  else if (m.t === "kho-r") {
    const done = khoWait.get(m.rid);
    khoWait.delete(m.rid);
    done?.(m.v ?? null);
  }
}

/** ảnh tải xong ở app con khác (Topaz) -> gửi vào trang AI ClickOn đang mở */
function localDownload(d) {
  if (!d || typeof d.file !== "string") return;
  fs.readFile(d.file, (err, bytes) => {
    if (err || !bytes || bytes.length > 300 * 1024 * 1024) return;
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.isDestroyed()) continue;
      try {
        if (w.webContents.getURL().startsWith(SITE)) w.webContents.send("pt:webtool-download", { tool: d.tool, name: d.name, bytes });
      } catch {}
    }
  });
}

/** hỏi app chính việc Kho Data, chờ trả lời tối đa 10 giây */
const khoWait = new Map();
let khoSeq = 0;
function khoAsk(m, ms = 10_000) {
  if (!hub) return Promise.resolve(null);
  const rid = ++khoSeq;
  return new Promise((resolve) => {
    khoWait.set(rid, resolve);
    hub({ t: "kho", rid, ...m });
    setTimeout(() => {
      if (khoWait.delete(rid)) resolve(null);
    }, ms);
  });
}

// ---------------------------------------------------------------- cửa sổ
function openHere(url, files) {
  if (role === "topaz") app.dock?.show(); // đang chạy nền thì hiện lại icon Dock
  if (app.isReady()) app.focus({ steal: true }); // bấm từ app chính -> đưa app con lên trước
  if (PAGES[role]) return openPage(url);
  if (role === "artifact") return openArtifact(url);
  webTools.open(R.tool, url || undefined, Array.isArray(files) ? files : undefined);
}

// App con mở 1 trang web của pettaito.com (AI ClickOn, Văn Phòng ClickOn): nhớ trang đang mở, mở lại thì đưa cửa sổ lên
const PAGES = {
  aiclickon: { prefix: `${SITE}/aiclickon/`, home: "canvas.html" },
  vanphong: { prefix: `${SITE}/van-phong/`, home: "index.html" },
  kho: { prefix: `${SITE}/team/kho`, home: "?w=1&ws=clickon" },
  // app Công việc mở riêng (?w=1: khung gọn, không cột chat, tự giữ đăng nhập riêng)
  tasks: { prefix: `${SITE}/team/tasks`, home: "?w=1" },
  tiendo: { prefix: `${SITE}/team/tien-do`, home: "?w=1" },
  gallery: { prefix: `${SITE}/team/galleries`, home: "?w=1" },
  calendar: { prefix: `${SITE}/team/calendar`, home: "?w=1" },
  duan: { prefix: `${SITE}/team/projects`, home: "?w=1" },
};
function openPage(url) {
  const { prefix, home } = PAGES[role];
  url = String(url || "");
  if (url.startsWith("/")) url = SITE + url;
  if (!url.startsWith(prefix)) {
    try {
      url = fs.readFileSync(lastUrlFile(), "utf8").trim();
    } catch {}
    if (!url.startsWith(prefix)) url = prefix + home;
  } else {
    try {
      fs.writeFileSync(lastUrlFile(), url);
    } catch {}
  }
  if (mainWin && !mainWin.isDestroyed()) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.show();
    mainWin.focus();
    return;
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(1600, area.width - 40);
  const h = Math.min(1000, area.height - 40);
  const v = new BrowserWindow({
    width: w,
    height: h,
    x: area.x + Math.round((area.width - w) / 2),
    y: area.y + Math.round((area.height - h) / 2),
    minWidth: 480,
    minHeight: 360,
    title: R.name,
    backgroundColor: "#0b0b0d",
    icon: icon(`${R.icon}.png`),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), partition: "persist:pettaito", spellcheck: false },
  });
  mainWin = v;
  v.ptSnapKey = role; // nhớ chỗ trong khối ghép dính
  v.on("closed", () => (mainWin = null));
  v.loadURL(url);
  v.webContents.setWindowOpenHandler(({ url: u }) => {
    if (u.startsWith(prefix) || u.startsWith(`${SITE}/api/files/`)) return { action: "allow" };
    if (u.startsWith(`${SITE}/xem?`)) hub?.({ t: "open-viewer", url: u });
    else if (isArtifact(u) || ART_LIST_RE.test(u)) hub?.({ t: "open-app", key: "artifact", url: u });
    else if (otherPage(u)) hub?.({ t: "open-app", key: otherPage(u), url: u });
    else if (u.startsWith(SITE)) hub?.({ t: "open-main", url: u });
    else shell.openExternal(u);
    return { action: "deny" };
  });
  v.webContents.on("will-navigate", (e, u) => {
    if (u.startsWith(prefix)) return;
    e.preventDefault();
    if (fileLink(u)) return v.webContents.downloadURL(u); // bấm Tải về: tải ngay ở app này, ô Tải về hiện ở đây
    if (otherPage(u)) hub?.({ t: "open-app", key: otherPage(u), url: u });
    else if (u.startsWith(SITE)) hub?.({ t: "open-main", url: u });
    else shell.openExternal(u);
  });
}

/** link file của pettaito.com (/api/files/…, /api/g/…): tải về ngay trong cửa sổ đang bấm, không chuyển sang app chat
 *  (anh Nam 14/12: tải về trong AI ClickOn mà ô Tải về nhảy sang cửa sổ chat) */
function fileLink(u) {
  return String(u).startsWith(`${SITE}/api/files/`) || /^https:\/\/pettaito\.com\/api\/.*[?&]download=1/.test(String(u));
}

/** link tới trang của app con khác (vd Văn Phòng bấm "Canvas ↗" -> AI ClickOn) */
function otherPage(u) {
  return Object.keys(PAGES).find((k) => k !== role && String(u).startsWith(PAGES[k].prefix)) || null;
}

// ---------------------------------------------------------------- Artifact: mỗi trang 1 cửa sổ
const ARTIFACT_RE = /^https:\/\/pettaito\.com\/(team\/artifact|p)\/([A-Za-z0-9]{12,32})(?:[/?#]|$)/;
// danh sách artifact của team (/team/artifact?w=1): 1 cửa sổ riêng trong app con Artifact
const ART_LIST_RE = /^https:\/\/pettaito\.com\/team\/artifact\/?(?:[?#]|$)/;
let listWin = null;
function openArtList(url) {
  if (!/[?&]w=/.test(url)) url += (url.includes("?") ? "&" : "?") + "w=1";
  if (listWin && !listWin.isDestroyed()) {
    if (listWin.isMinimized()) listWin.restore();
    listWin.show();
    listWin.focus();
    return;
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(1400, area.width - 60);
  const h = Math.min(900, area.height - 60);
  const v = new BrowserWindow({
    width: w,
    height: h,
    x: area.x + Math.round((area.width - w) / 2),
    y: area.y + Math.round((area.height - h) / 2),
    minWidth: 480,
    minHeight: 360,
    title: R.name,
    backgroundColor: "#090909",
    icon: icon(`${R.icon}.png`),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), partition: "persist:pettaito", spellcheck: false },
  });
  listWin = v;
  v.ptSnapKey = "artifact:list";
  v.on("closed", () => (listWin = null));
  v.loadURL(url);
  v.webContents.setWindowOpenHandler(({ url: u }) => {
    if (isArtifact(u)) openArtifact(u);
    else if (u.startsWith(`${SITE}/xem?`)) hub?.({ t: "open-viewer", url: u });
    else if (u.startsWith(`${SITE}/api/files/`)) return { action: "allow" };
    else if (u.startsWith(SITE)) hub?.({ t: "open-main", url: u });
    else shell.openExternal(u);
    return { action: "deny" };
  });
  v.webContents.on("will-navigate", (e, u) => {
    if (ART_LIST_RE.test(u) || u.startsWith(`${SITE}/login`)) return;
    e.preventDefault();
    if (fileLink(u)) return v.webContents.downloadURL(u);
    if (isArtifact(u)) openArtifact(u);
    else if (u.startsWith(SITE)) hub?.({ t: "open-main", url: u });
    else shell.openExternal(u);
  });
}
const isArtifact = (u) => ARTIFACT_RE.test(String(u || ""));
const artWins = new Map(); // mã trang -> cửa sổ
function openArtifact(url) {
  url = String(url || "");
  if (url.startsWith("/")) url = SITE + url;
  if (ART_LIST_RE.test(url)) return openArtList(url);
  let m = url.match(ARTIFACT_RE);
  if (!m) {
    // bấm icon dưới Dock: đưa cửa sổ đang mở lên, chưa có thì mở lại trang xem gần nhất
    const open = [...artWins.values()].filter((w) => !w.isDestroyed());
    if (open.length) {
      const w = open[open.length - 1];
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
      return;
    }
    try {
      url = fs.readFileSync(lastUrlFile(), "utf8").trim();
    } catch {}
    m = url.match(ARTIFACT_RE);
    if (!m) {
      // chưa từng mở trang nào -> mở app chính rồi tắt app con
      hub?.({ t: "open-main", url: `${SITE}/team/chat` });
      return app.quit();
    }
  }
  // /p/<mã>/<file> là file ảnh trong trang, không phải trang
  if (m[1] === "p" && /^\/p\/[A-Za-z0-9]+\/[^/?#]/.test(new URL(url).pathname)) return shell.openExternal(url);
  const id = m[2];
  try {
    fs.writeFileSync(lastUrlFile(), `${SITE}/team/artifact/${id}`);
  } catch {}
  const had = artWins.get(id);
  if (had && !had.isDestroyed()) {
    if (had.isMinimized()) had.restore();
    had.show();
    had.focus();
    return;
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(1280, area.width - 80);
  const h = Math.min(860, area.height - 60);
  const off = (artWins.size % 6) * 28;
  const v = new BrowserWindow({
    width: w,
    height: h,
    x: area.x + Math.round((area.width - w) / 2) + off,
    y: area.y + Math.round((area.height - h) / 2) + off,
    minWidth: 360,
    minHeight: 300,
    title: R.name,
    backgroundColor: "#090909",
    icon: icon(`${R.icon}.png`),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), partition: "persist:pettaito", spellcheck: false },
  });
  artWins.set(id, v);
  v.ptSnapKey = `artifact:${id}`;
  v.on("closed", () => artWins.delete(id));
  v.loadURL(`${SITE}/team/artifact/${id}?w=1`);
  v.webContents.setWindowOpenHandler(({ url: u }) => {
    if (isArtifact(u)) openArtifact(u);
    else if (u.startsWith(`${SITE}/xem?`)) hub?.({ t: "open-viewer", url: u });
    else if (u.startsWith(SITE)) hub?.({ t: "open-main", url: u });
    else shell.openExternal(u);
    return { action: "deny" };
  });
  v.webContents.on("will-navigate", (e, u) => {
    if (u.startsWith(`${SITE}/team/artifact/${id}`) || u.startsWith(`${SITE}/login`)) return;
    e.preventDefault();
    if (fileLink(u)) return v.webContents.downloadURL(u);
    if (isArtifact(u)) openArtifact(u);
    else if (u.startsWith(SITE)) hub?.({ t: "open-main", url: u });
    else shell.openExternal(u);
  });
}

function setupSession() {
  const ses = session.fromPartition("persist:pettaito");
  ses.setPermissionRequestHandler((wc, permission, cb, details) => cb((details.requestingUrl || "").startsWith(SITE)));
  ses.setPermissionCheckHandler((wc, permission, origin) => (origin || "").startsWith(SITE));
  downloads.setup(ses);
}

// ---------------------------------------------------------------- cầu nối trang (preload.js) — phần app con làm được
function setupIpc() {
  ipcMain.on("pt:scheme", (e) => (e.returnValue = `pettaito-${variant.hubSlug}`));
  ipcMain.on("pt:drag-ready", (e) => (e.returnValue = false));
  ipcMain.on("pt:open-external", (_e, url) => {
    if (/^https:\/\//i.test(String(url))) shell.openExternal(url);
  });
  ipcMain.on("pt:notify", (_e, n) => {
    if (!Notification.isSupported() || !n) return;
    new Notification({ title: String(n.title || R.name), body: String(n.body || "") }).show();
  });
  ipcMain.handle("pt:focused", (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    return !!w && w.isVisible() && w.isFocused();
  });
  ipcMain.on("pt:open-main", (_e, url) => hub?.({ t: "open-main", url }));
  ipcMain.on("pt:open-viewer", (_e, url) => hub?.({ t: "open-viewer", url }));
  ipcMain.handle("pt:open-app-window", (_e, key, url) => {
    if (key === role) {
      openHere(url);
      return true;
    }
    hub?.({ t: "open-app", key, url });
    return !!hub;
  });
  ipcMain.handle("pt:open-web-tool", (_e, key, url) => {
    key = String(key || "");
    // Topaz là app con riêng -> nhờ app chính mở; Canva / Dreamina mở ngay trong app con này
    // app con Artifact không có cửa sổ web công cụ riêng (chưa đăng nhập Canva): nhờ app chính mở
    if ((ROLES[key] && key !== role) || FWD_TOOLS.includes(role)) {
      hub?.({ t: "web-tool", key, url: url ? String(url) : undefined });
      return !!hub;
    }
    return webTools.open(key, url ? String(url) : undefined);
  });
  // AI ClickOn gửi ảnh sang Topaz Web / Canva: ghi file tạm, Topaz là app con khác -> nhờ app chính chuyển
  ipcMain.handle("pt:web-tool-send", (_e, key, files, url, opt) => {
    key = String(key || "");
    if (!webTools.TOOLS[key]) return false;
    const paths = webTools.writeTemp(files);
    url = url ? String(url) : undefined;
    // app con Artifact (xuất file vào Canva): nhờ app chính mở Canva, nơi đã đăng nhập sẵn
    if ((ROLES[key] && key !== role) || FWD_TOOLS.includes(role)) {
      hub?.({ t: "web-tool", key, url, files: paths });
      return !!hub;
    }
    return webTools.open(key, url, paths, opt && typeof opt.prompt === "string" ? opt.prompt : "");
  });
  // Kho Data: chọn thư mục ngay trong cửa sổ này, việc đồng bộ do app chính chạy -> nhờ app chính ghi lại
  ipcMain.handle("pt:kho-pick", async (e) => {
    if (!String(e.senderFrame?.url || "").startsWith(SITE)) return null;
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: "Chọn thư mục đồng bộ với Kho Data",
      buttonLabel: "Đồng bộ thư mục này",
      properties: ["openDirectory"],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return khoAsk({ op: "add", dir: r.filePaths[0] });
  });
  ipcMain.handle("pt:kho-device", () => khoAsk({ op: "device" }));
  ipcMain.handle("pt:kho-now", () => khoAsk({ op: "now" }));
  ipcMain.handle("pt:kho-toc", (e, set) => khoAsk({ op: "toc", set }));
  ipcMain.handle("pt:kho-xep", async (e, op, id, thu) => {
    if (op === "tra-cu") {
      // chọn folder ngay trong cửa sổ Kho, rồi nhờ app chính dời file về như cũ
      const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
        title: "Chọn folder đã xếp theo kệ để trả về như cũ",
        buttonLabel: "Trả folder này về như cũ",
        properties: ["openDirectory"],
      });
      if (r.canceled || !r.filePaths[0]) return { ok: true, huy: true };
      return khoAsk({ op: "xep", xep: op, dir: r.filePaths[0] }, 10 * 60_000);
    }
    return khoAsk({ op: "xep", xep: op, id, thu }, 10 * 60_000);
  });
  // các việc chỉ app chính có (khung Claude, ghép dính, thu nhỏ…): trả lời rỗng cho trang khỏi treo
  // lưu ô cắt vào thư mục con (AI ClickOn) — giống app chính
  require("./save-folder").setup();
  // "Claude cá nhân" (khung Điều chỉnh trong trang artifact): app con Artifact cũng phải trả lời được,
  // nếu không trang báo "Chưa kiểm tra được Claude trên máy" và nút bị mờ
  if (role === "artifact") require("./claude-local").setup();
  for (const ch of ["pt:dock-toggle", "pt:dock-current", "pt:claude-toggle", "pt:claude-open", "pt:focus-get"]) ipcMain.handle(ch, () => null);
}

// ---------------------------------------------------------------- chạy
function run() {
  app.setName(R.name);
  if (!SELFTEST && !HUBTEST) {
    if (!app.requestSingleInstanceLock()) {
      app.quit();
      return;
    }
    // app kia (PetTaiTo / ClickOn) gọi mở nền lúc bản này đã chạy: bỏ qua, không bật cửa sổ
    app.on("second-instance", (_e, argv) => {
      if (!(argv || []).includes("--pt-bg")) openHere(null);
    });
    migrateOnce();
  }
  downloads = require("./downloads");
  webTools = require("./web-tools");
  setupIpc();

  app.whenReady().then(async () => {
    // Tự kiểm tra lúc đóng gói: mở được cửa sổ + nạp trang là đạt
    if (SELFTEST) {
      const t = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, "preload.js") } });
      t.webContents.once("did-finish-load", async () => {
        const ok = await t.webContents.executeJavaScript("typeof window.ptNative === 'object' && document.title").catch(() => false);
        console.log(`PT_SELFTEST ${role} ${ok === "ok" ? "OK" : "FAIL"} ${app.getName()}`);
        app.exit(ok === "ok" ? 0 : 1);
      });
      t.loadURL("data:text/html,<title>ok</title>");
      return;
    }
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: "appMenu" },
        { role: "editMenu" },
        { role: "viewMenu" },
        { label: "Window", role: "window", submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, ...snapWin.menuItems(), { type: "separator" }, { role: "front" }] },
      ]),
    );
    // ghép dính: báo mọi cửa sổ của app con này về app chính (bộ não nằm ở app chính)
    snapWin.start({
      report: (wid, ev, b, info) => hub?.({ t: "snap", wid, ev, b, info }),
      split: (wid, all) => hub?.({ t: "snap-split", wid, all }),
    });
    setupSession();
    webTools.setup({
      icon: icon(`${R.icon}.png`),
      setupDownloads: (ses) => downloads.setup(ses),
      // ảnh tải xong ở Topaz (app con riêng) -> chuyển về app chính để tới trang AI ClickOn
      relay: role === "aiclickon" ? null : (d) => hub?.({ t: "download", ...d }),
    });
    const ok = await connectHub();
    if (!ok) console.error("không nối được app chính");
    if (HUBTEST) {
      console.log(`PT_HUBTEST ${role} ${ok && gotCookies ? "OK" : "FAIL"}`);
      return app.exit(ok && gotCookies ? 0 : 1);
    }
    // Topaz Web: luôn hỏi việc upscale ẩn (topaz-worker.js). Mở nền (--pt-bg) thì không mở cửa sổ, ẩn icon Dock.
    if (role === "topaz" && ok) require("./topaz-worker").start(webTools);
    if (BG) app.dock?.hide();
    // chưa có lệnh mở nào từ app chính (vd bấm icon ghim trên Dock) -> mở trang mặc định
    else
      setTimeout(() => {
        if (!BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && !HIDDEN.has(w.webContents.id))) openHere(null);
      }, 300);
    const t0 = Date.now();
    app.on("activate", () => {
      if (BG && Date.now() - t0 < 5000) return; // mở nền: macOS tự báo activate lúc khởi động, bỏ qua
      if (!BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isVisible())) openHere(null);
    });
  });
  // đóng cửa sổ cuối cùng = thoát app con (icon Dock tự biến mất nếu không ghim).
  // Riêng Topaz Web: chỉ ẩn icon Dock, vẫn chạy nền để tự upscale ẩn.
  app.on("window-all-closed", () => {
    if (role === "topaz") app.dock?.hide();
    else app.quit();
  });
}

module.exports = { run };
