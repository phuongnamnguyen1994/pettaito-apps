// App máy tính PetTaiTo / ClickOn (Mac + Windows)
// Mở thẳng pettaito.com trong cửa sổ riêng; đóng cửa sổ = chạy nền (icon trên thanh menu / khay hệ thống),
// vẫn nhận thông báo & số đỏ trên icon. Nội dung luôn là bản web mới nhất -> không cần cập nhật app khi web đổi.
const { app, BrowserWindow, Menu, Tray, nativeImage, shell, session, desktopCapturer, ipcMain, Notification, globalShortcut, screen } = require("electron");
const path = require("path");
const fs = require("fs");
const variant = require("./variant.json"); // { name, slug, url, color } — app con thì có thêm { role }
// App con có icon Dock riêng (AI ClickOn, Topaz Web — chỉ Mac): chạy phần riêng trong sub-app.js, bỏ qua phần dưới
if (variant.role) {
  require("./sub-app").run();
  return;
}
const updater = require("./updater");
const dock = require("./dock");
const claudePanel = require("./claude-panel");
const focus = require("./focus");
const downloads = require("./downloads");
const webTools = require("./web-tools");
const subHub = require("./sub-hub");
const saveFolder = require("./save-folder");
const claudeLocal = require("./claude-local");
const snap = require("./snap"); // ghép dính cửa sổ kiểu Blender (bộ não)
const snapWin = require("./snap-win");

const SITE = "https://pettaito.com";
let win = null;
let mini = null; // khung thu nhỏ nổi trên màn hình
let tray = null;
let quitting = false;
let unread = 0;

app.setName(variant.name);
if (process.platform === "win32") app.setAppUserModelId(`com.pettaito.${variant.slug}`);

// Đăng nhập Google: Google cấm đăng nhập trong app nhúng -> mở Chrome thật, xong Chrome gọi
// "pettaito-<slug>://auth#access_token=…" về app -> app nạp phiên đăng nhập.
const SCHEME = `pettaito-${variant.slug}`;
let pendingAuth = null;
if (process.defaultApp) app.setAsDefaultProtocolClient(SCHEME, process.execPath, [path.resolve(process.argv[1] || ".")]);
else app.setAsDefaultProtocolClient(SCHEME);
function handleDeepLink(url) {
  if (!url || !url.startsWith(`${SCHEME}://`)) return;
  const hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
  if (!/access_token=/.test(hash)) return;
  const target = `${SITE}/login?app=${Date.now()}${hash}`; // ?app= để tải lại trang hẳn (chỉ đổi # thì trang không nhận)
  if (!win) {
    pendingAuth = target;
    return;
  }
  win.loadURL(target);
  show();
}
app.on("open-url", (e, url) => {
  e.preventDefault();
  if (app.isReady()) handleDeepLink(url);
  else pendingAuth = url;
});

// chỉ chạy 1 cửa sổ: mở lại thì đưa cửa sổ cũ lên (Windows: link đăng nhập đến qua đây)
if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", (_e, argv) => {
  const link = argv.find((a) => a.startsWith(`${SCHEME}://`));
  if (link) handleDeepLink(link);
  else show();
});

function icon(file) {
  return nativeImage.createFromPath(path.join(__dirname, "assets", file));
}

// cửa sổ anh dùng gần nhất: "main" (chat) hoặc khoá app riêng (vanphong, aiclickon…).
// Bấm icon thanh menu / "Mở ClickOn" thì mở lại đúng cửa sổ đó, không nhảy về chat.
let lastApp = "main";
function showLast() {
  const k = lastApp;
  if (k !== "main") {
    const had = appWins.get(k);
    if (had && !had.isDestroyed()) {
      updater.checkNow(variant.name);
      if (had.isMinimized()) had.restore();
      had.show();
      had.focus();
      return;
    }
    if (subHub.running(k) && subHub.open(k, null)) {
      updater.checkNow(variant.name);
      return;
    }
    lastApp = "main";
  }
  show();
}

function show() {
  updater.checkNow(variant.name);
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// app con (AI ClickOn…) mở app chính chạy nền để lấy đăng nhập: không bật cửa sổ chat lên
let startHidden = process.argv.includes("--pt-hidden");
function createWindow() {
  const hidden = startHidden;
  startHidden = false;
  win = new BrowserWindow({
    show: !hidden,
    width: 1280,
    height: 820,
    minWidth: 380,
    minHeight: 560,
    title: variant.name,
    backgroundColor: "#090909",
    icon: icon("icon.png"),
    autoHideMenuBar: true,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition: { x: 12, y: 14 },
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      partition: "persist:pettaito", // giữ đăng nhập
      spellcheck: false,
      backgroundThrottling: false, // ẩn vẫn gia hạn đăng nhập đúng giờ (app con dùng chung khoá)
    },
  });
  win.ptSnapKey = "main"; // nhớ chỗ trong khối ghép dính
  win.loadURL(variant.url);
  // trang tải lại -> báo lại khung Claude đang mở để trang chừa chỗ
  win.webContents.on("did-finish-load", () => claudePanel.refresh());

  // link ngoài (Google Drive, web khác…) -> mở bằng trình duyệt; link trong app -> mở ngay trong cửa sổ
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`${SITE}/xem?`)) {
      openViewer(url);
      return { action: "deny" };
    }
    if (appKeyOf(url)) {
      openAppWindow(appKeyOf(url), url);
      return { action: "deny" };
    }
    if (isArtifact(url)) {
      openArtifact(url);
      return { action: "deny" };
    }
    if (url.startsWith(`${SITE}/team`) || url.startsWith(`${SITE}/clickon`)) {
      win.loadURL(url);
      return { action: "deny" };
    }
    shell.openExternal(url);
    return { action: "deny" };
  });
  const inApp = (url) => url.startsWith(SITE);
  win.webContents.on("will-navigate", (e, url) => {
    if (!inApp(url)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });

  // đóng cửa sổ = ẩn xuống nền (vẫn nhận tin); thoát hẳn bằng menu / Cmd+Q
  win.on("focus", () => (lastApp = "main"));
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  win.on("closed", () => {
    dock.detach();
    win = null;
  });
}

// ---------------------------------------------------------------- giữ đăng nhập cho app con
// Khoá đăng nhập pt_at chỉ do trang chat (cửa sổ chính) gia hạn mỗi giờ rồi chuyển sang app con (AI ClickOn, Văn Phòng…).
// Anh dùng app con, cửa sổ chính ẩn: macOS cho app chính "ngủ" (App Nap) / trang ẩn bị chậm đồng hồ -> khoá hết hạn,
// AI ClickOn báo "cần đăng nhập lại pettaito.com" (14/12). Nên: không cho app chính ngủ, và cứ 5 phút xem khoá,
// sắp hết hạn mà cửa sổ chính đang ẩn thì tải lại trang ngầm để trang tự gia hạn.
function keepLogin() {
  try {
    require("electron").powerSaveBlocker.start("prevent-app-suspension");
  } catch {}
  const check = async () => {
    try {
      if (!win || win.isDestroyed() || (win.isVisible() && !win.isMinimized())) return; // đang mở: trang tự gia hạn
      const cs = await session.fromPartition("persist:pettaito").cookies.get({ name: "pt_at" });
      const tok = cs[0]?.value;
      if (!tok) return;
      const exp = JSON.parse(Buffer.from(tok.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString()).exp * 1000;
      if (exp - Date.now() < 12 * 60_000) win.webContents.reload();
    } catch {}
  };
  setTimeout(check, 20_000);
  setInterval(check, 5 * 60_000);
}

// ---------------------------------------------------------------- khung mờ báo trước chỗ hít (kiểu Fill & Arrange của macOS)
let snapBox = null;
function showSnapPreview(b) {
  if (!b) {
    if (snapBox && !snapBox.isDestroyed()) snapBox.hide();
    return;
  }
  if (!snapBox || snapBox.isDestroyed()) {
    const mac = process.platform === "darwin";
    snapBox = new BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      fullscreenable: false,
      ...(mac ? { vibrancy: "hud", visualEffectState: "active", roundedCorners: true } : {}),
      webPreferences: { spellcheck: false },
    });
    snapBox.ptSnapSkip = true; // không phải cửa sổ thật: không ghép
    snapBox.setIgnoreMouseEvents(true);
    snapBox.setAlwaysOnTop(true, "floating");
    snapBox.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    const html = `<html><body style="margin:0;background:transparent;overflow:hidden"><div style="position:fixed;inset:0;border-radius:12px;background:rgba(255,255,255,${mac ? 0.14 : 0.22});border:1.5px solid rgba(255,255,255,.55);box-shadow:inset 0 0 0 1px rgba(0,0,0,.12)"></div></body></html>`;
    snapBox.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  }
  const pad = 4; // chừa mép như macOS
  snapBox.setBounds({ x: b.x + pad, y: b.y + pad, width: Math.max(40, b.width - pad * 2), height: Math.max(40, b.height - pad * 2) });
  if (!snapBox.isVisible()) snapBox.showInactive();
}

// ---------------------------------------------------------------- Pettaito thu nhỏ (luôn nằm trên cùng)
const MINI_FILE = () => path.join(app.getPath("userData"), "mini.json");
function miniBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(MINI_FILE(), "utf8"));
    const area = screen.getDisplayMatching(b).workArea;
    if (b.x >= area.x - 50 && b.y >= area.y - 50 && b.x < area.x + area.width && b.y < area.y + area.height) return b;
  } catch {}
  const a = screen.getPrimaryDisplay().workArea;
  return { width: 340, height: 500, x: a.x + a.width - 360, y: a.y + a.height - 520 };
}
function createMini() {
  mini = new BrowserWindow({
    ...miniBounds(),
    minWidth: 280,
    minHeight: 320,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    minimizable: false,
    title: `${variant.name} mini`,
    backgroundColor: "#090909",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      partition: "persist:pettaito",
      spellcheck: false,
    },
  });
  mini.ptSnapSkip = true; // khung nổi nhỏ: không ghép dính
  // nổi trên cả Viber / Zalo đang mở toàn màn hình
  mini.setAlwaysOnTop(true, "floating");
  mini.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mini.loadURL(`${SITE}/team/mini`);
  mini.webContents.setWindowOpenHandler(({ url }) => {
    if (isArtifact(url)) openArtifact(url);
    else if (url.startsWith(SITE)) openMain(url);
    else shell.openExternal(url);
    return { action: "deny" };
  });
  mini.webContents.on("will-navigate", (e, url) => {
    if (url.startsWith(`${SITE}/team/mini`)) return;
    e.preventDefault();
    if (url.startsWith(SITE)) openMain(url);
    else shell.openExternal(url);
  });
  const save = () => {
    try {
      if (mini && !mini.isDestroyed()) fs.writeFileSync(MINI_FILE(), JSON.stringify(mini.getBounds()));
    } catch {}
  };
  mini.on("moved", save);
  mini.on("resized", save);
  mini.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    mini.hide();
  });
  mini.on("closed", () => (mini = null));
}
function toggleMini() {
  if (!mini) return createMini();
  if (mini.isVisible()) mini.hide();
  else {
    mini.showInactive();
    mini.focus();
  }
}
async function toggleDock(appName) {
  if (!win) createWindow();
  show();
  const on = await dock.toggle(win, appName);
  refreshTrayMenu();
  return on;
}
// ---------------------------------------------------------------- Cửa sổ xem file riêng (PDF, ảnh…)
// Cửa sổ tự do, không dính vào cửa sổ chính: kéo đi đâu cũng được, mở nhiều file cùng lúc, có zoom + kéo di chuyển.
const viewers = new Set();
function openViewer(url) {
  url = String(url || "");
  if (url.startsWith("/")) url = SITE + url;
  if (!url.startsWith(`${SITE}/xem?`)) return;
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(1100, area.width - 80);
  const h = Math.min(900, area.height - 60);
  const off = (viewers.size % 6) * 28; // mở nhiều file: xếp lệch nhau
  const v = new BrowserWindow({
    width: w,
    height: h,
    x: area.x + Math.round((area.width - w) / 2) + off,
    y: area.y + Math.round((area.height - h) / 2) + off,
    minWidth: 360,
    minHeight: 300,
    title: "Xem file",
    backgroundColor: "#090909",
    icon: icon("icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      partition: "persist:pettaito", // dùng chung đăng nhập để mở được file
      spellcheck: false,
    },
  });
  viewers.add(v);
  v.on("closed", () => viewers.delete(v));
  v.loadURL(url);
  v.webContents.setWindowOpenHandler(({ url: u }) => {
    if (u.startsWith(`${SITE}/xem?`)) openViewer(u);
    else if (isArtifact(u)) openArtifact(u);
    else if (u.startsWith(SITE)) openMain(u);
    else shell.openExternal(u);
    return { action: "deny" };
  });
  v.webContents.on("will-navigate", (e, u) => {
    if (u.startsWith(`${SITE}/xem?`) || u.startsWith(`${SITE}/api/files/`)) return;
    e.preventDefault();
    if (u.startsWith(SITE)) openMain(u);
    else shell.openExternal(u);
  });
}

// ---------------------------------------------------------------- Cửa sổ artifact riêng (/team/artifact/<mã>)
// Trang artifact (slide, checklist…) mở ở cửa sổ riêng như cửa sổ xem file: kéo đi đâu cũng được, thu nhỏ, đóng;
// cửa sổ chính giữ nguyên trang chat. Mở lại đúng trang đang mở thì chỉ đưa cửa sổ đó lên trước.
// Link có ?w=1 để trang biết đang ở cửa sổ riêng (không hiện nút "Quay lại" dành cho app bản cũ).
const ARTIFACT_RE = /^https:\/\/pettaito\.com\/(team\/artifact|p)\/([A-Za-z0-9]{12,32})(?:[/?#]|$)/;
const isArtifact = (url) => ARTIFACT_RE.test(String(url || ""));
const artifacts = new Map(); // mã trang -> cửa sổ
function openArtifact(url) {
  const m = String(url || "").match(ARTIFACT_RE);
  if (!m) return;
  // /p/<mã>/<file> là file ảnh trong trang, không phải trang
  if (m[1] === "p" && /^\/p\/[A-Za-z0-9]+\/[^/?#]/.test(new URL(url).pathname)) return shell.openExternal(url);
  const id = m[2];
  // Mac: mở bằng app con "Artifact" có icon Dock riêng (nếu bản này có)
  if (subHub.open("artifact", url)) return;
  const had = artifacts.get(id);
  if (had && !had.isDestroyed()) {
    if (had.isMinimized()) had.restore();
    had.show();
    had.focus();
    return;
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(1280, area.width - 80);
  const h = Math.min(860, area.height - 60);
  const off = (artifacts.size % 6) * 28;
  const v = new BrowserWindow({
    width: w,
    height: h,
    x: area.x + Math.round((area.width - w) / 2) + off,
    y: area.y + Math.round((area.height - h) / 2) + off,
    minWidth: 360,
    minHeight: 300,
    title: "Artifact",
    backgroundColor: "#090909",
    icon: icon("icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      partition: "persist:pettaito", // dùng chung đăng nhập
      spellcheck: false,
    },
  });
  artifacts.set(id, v);
  v.ptSnapKey = `artifact:${id}`;
  v.on("closed", () => artifacts.delete(id));
  v.loadURL(`${SITE}/team/artifact/${id}?w=1`);
  v.webContents.setWindowOpenHandler(({ url: u }) => {
    if (u.startsWith(`${SITE}/xem?`)) openViewer(u);
    else if (isArtifact(u)) openArtifact(u);
    else if (u.startsWith(SITE)) openMain(u);
    else shell.openExternal(u);
    return { action: "deny" };
  });
  v.webContents.on("will-navigate", (e, u) => {
    if (u.startsWith(`${SITE}/team/artifact/${id}`) || u.startsWith(`${SITE}/login`)) return;
    e.preventDefault();
    if (isArtifact(u)) openArtifact(u);
    else if (u.startsWith(SITE)) openMain(u);
    else shell.openExternal(u);
  });
}

// ---------------------------------------------------------------- Cửa sổ app riêng (AI ClickOn…)
// App lớn trong pettaito.com (đường dẫn nằm trong APP_WINDOWS) mở ở cửa sổ rời, tách khỏi cửa sổ chat:
// kéo sang màn hình khác, phóng to, đóng riêng. Mở lại thì chỉ đưa cửa sổ đang có lên trước.
const APP_WINDOWS = {
  aiclickon: { prefix: `${SITE}/aiclickon/`, title: "AI ClickOn", winAppId: "com.pettaito.clickon.ai" },
  vanphong: { prefix: `${SITE}/van-phong/`, title: "Văn Phòng ClickOn", winAppId: "com.pettaito.clickon.vanphong" },
  kho: { prefix: `${SITE}/team/kho`, title: "Kho Data", winAppId: "com.pettaito.clickon.kho" },
  // anh Nam 14/12: mọi app trong menu Công việc là app độc lập, không dính chat (trang ?w=1 tự giữ đăng nhập riêng)
  tasks: { prefix: `${SITE}/team/tasks`, title: "Tasks", winAppId: "com.pettaito.app.tasks" },
  tiendo: { prefix: `${SITE}/team/tien-do`, title: "Tiến độ", winAppId: "com.pettaito.app.tiendo" },
  gallery: { prefix: `${SITE}/team/galleries`, title: "Gallery", winAppId: "com.pettaito.app.gallery" },
  calendar: { prefix: `${SITE}/team/calendar`, title: "Calendar", winAppId: "com.pettaito.app.calendar" },
  duan: { prefix: `${SITE}/team/projects`, title: "Dự án", winAppId: "com.pettaito.app.duan" },
  // danh sách artifact (trang artifact /team/artifact/<mã> vẫn mở mỗi trang 1 cửa sổ, xem openArtifact)
  artifact: { prefix: `${SITE}/team/artifact?`, title: "Artifact", winAppId: "com.pettaito.app.artifact" },
};
const appWins = new Map(); // khoá app -> cửa sổ
function appKeyOf(url) {
  return Object.keys(APP_WINDOWS).find((k) => String(url || "").startsWith(APP_WINDOWS[k].prefix)) || null;
}
function openAppWindow(key, url) {
  // trang artifact gửi từ app Công việc khác -> mở như artifact (mỗi trang 1 cửa sổ)
  if (key === "artifact" && isArtifact(url)) return openArtifact(url), true;
  const cfg = APP_WINDOWS[key];
  if (!cfg) return false;
  url = String(url || "");
  if (url.startsWith("/")) url = SITE + url;
  if (!url.startsWith(cfg.prefix)) return false;
  // Mac: mở bằng app con có icon Dock riêng (nếu bản này có)
  if (subHub.open(key, url)) return true;
  const had = appWins.get(key);
  if (had && !had.isDestroyed()) {
    if (had.isMinimized()) had.restore();
    had.show();
    had.focus();
    return true;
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
    title: cfg.title,
    backgroundColor: "#0b0b0d",
    icon: icon("icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      partition: "persist:pettaito", // dùng chung đăng nhập
      spellcheck: false,
    },
  });
  appWins.set(key, v);
  v.ptSnapKey = `app:${key}`;
  lastApp = key;
  v.on("focus", () => (lastApp = key));
  v.on("closed", () => {
    appWins.delete(key);
    if (lastApp === key) lastApp = "main";
  });
  // Windows: nút riêng dưới thanh taskbar, không gộp chung với cửa sổ chat
  if (process.platform === "win32" && cfg.winAppId) {
    v.setAppDetails({ appId: cfg.winAppId });
    const ic = path.join(__dirname, "assets", `sub-${key}.png`);
    if (fs.existsSync(ic)) v.setIcon(ic);
  }
  v.loadURL(url);
  v.webContents.setWindowOpenHandler(({ url: u }) => {
    if (u.startsWith(`${SITE}/xem?`)) openViewer(u);
    else if (isArtifact(u)) openArtifact(u);
    else if (u.startsWith(cfg.prefix) || u.startsWith(`${SITE}/api/files/`)) return { action: "allow" };
    else if (appKeyOf(u)) openAppWindow(appKeyOf(u), u);
    else if (u.startsWith(SITE)) openMain(u);
    else shell.openExternal(u);
    return { action: "deny" };
  });
  v.webContents.on("will-navigate", (e, u) => {
    if (u.startsWith(cfg.prefix)) return;
    e.preventDefault();
    // bấm Tải về trong app riêng: tải ở chính cửa sổ đó (ô Tải về hiện ở đó), không chuyển sang cửa sổ chat
    if (u.startsWith(`${SITE}/api/files/`) || /^https:\/\/pettaito\.com\/api\/.*[?&]download=1/.test(u)) return v.webContents.downloadURL(u);
    if (u.startsWith(SITE)) openMain(u);
    else shell.openExternal(u);
  });
  return true;
}

function openMain(url) {
  show();
  if (url && win) win.loadURL(url.startsWith("http") ? url : `${SITE}${url}`);
}

function setupSession() {
  const ses = session.fromPartition("persist:pettaito");
  // mic / camera / thông báo / chia sẻ màn hình cho pettaito.com
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    cb((details.requestingUrl || "").startsWith(SITE));
  });
  ses.setPermissionCheckHandler((wc, permission, origin) => (origin || "").startsWith(SITE));
  // tải file: tự lưu vào Tải về + ô thông báo góc phải kiểu Chrome
  downloads.setup(ses);
  // chia sẻ màn hình trong cuộc gọi: dùng bảng chọn của hệ thống (macOS 15+), máy khác: chia sẻ cả màn hình
  ses.setDisplayMediaRequestHandler(
    (req, cb) => {
      desktopCapturer
        .getSources({ types: ["screen", "window"] })
        .then((sources) => cb({ video: sources[0], audio: process.platform === "win32" ? "loopback" : undefined }))
        .catch(() => cb({}));
    },
    { useSystemPicker: true },
  );
}

function buildTray() {
  const img = icon("tray.png");
  tray = new Tray(img);
  tray.setToolTip(variant.name);
  refreshTrayMenu();
  tray.on("click", showLast);
}

function refreshTrayMenu() {
  if (!tray) return;
  const up = updater.hasUpdate();
  const dl = updater.downloading();
  const menu = () =>
    Menu.buildFromTemplate([
      { label: `Mở ${variant.name}`, click: showLast },
      ...focus.menuItems(),
      { type: "separator" },
      { label: "Pettaito thu nhỏ (luôn nổi)", accelerator: "CommandOrControl+Shift+Space", click: toggleMini },
      { label: "Ghép dính Viber bên cạnh", type: "checkbox", checked: dock.current() === "viber", click: () => toggleDock("viber") },
      { label: "Ghép dính Zalo bên cạnh", type: "checkbox", checked: dock.current() === "zalo", click: () => toggleDock("zalo") },
      { label: "Ghép dính Claude bên cạnh", type: "checkbox", checked: dock.current() === "claude", click: () => toggleDock("claude") },
      { label: "Khung Claude trong Pettaito", click: () => { show(); claudePanel.toggle(win); } },
      // bấm là hỏi GitHub ngay, tải bản MỚI NHẤT (nếu chưa có), tải xong tự cài + mở lại
      {
        label: dl
          ? `⏳ Đang tải bản ${dl.version}… ${dl.pct}% (xong tự mở lại)`
          : up
            ? `⬆️ Cập nhật lên bản mới nhất (${up.version}) & mở lại`
            : "Cập nhật lên bản mới nhất",
        click: () => updater.updateNow(variant.name),
      },
      { type: "separator" },
      {
        label: "Mở cùng máy tính",
        type: "checkbox",
        checked: app.getLoginItemSettings().openAtLogin,
        click: (it) => app.setLoginItemSettings({ openAtLogin: it.checked, openAsHidden: true }),
      },
      { type: "separator" },
      { label: `Phiên bản ${app.getVersion()}`, enabled: false },
      {
        label: "Thoát",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]);
  tray.setContextMenu(menu());
}

// trang web báo số tin chưa đọc -> số đỏ trên icon Dock / thanh tác vụ
ipcMain.on("pt:badge", (_e, n) => {
  unread = Math.max(0, Number(n) || 0);
  if (process.platform === "darwin") app.dock.setBadge(unread ? (unread > 99 ? "99+" : String(unread)) : "");
  else app.setBadgeCount(unread);
  if (win && process.platform === "win32") {
    // Windows: chấm đỏ nhỏ trên icon thanh tác vụ
    win.setOverlayIcon(unread ? icon("badge.png") : null, unread ? `${unread} tin chưa đọc` : "");
  }
  tray?.setToolTip(unread ? `${variant.name} — ${unread} tin chưa đọc` : variant.name);
});

// thông báo từ trang web (khi cửa sổ không được chọn); bấm vào -> mở đúng nhóm
// ảnh đại diện nhóm / người gửi cho thông báo (Windows hiện được; Mac luôn dùng icon app)
const avatarCache = new Map();
async function notifyIcon(url) {
  const fallback = icon(process.platform === "darwin" ? "icon-mac.png" : "icon.png");
  if (process.platform === "darwin" || typeof url !== "string" || !url.startsWith("/api/files/avatars/")) return fallback;
  if (avatarCache.has(url)) return avatarCache.get(url);
  try {
    const res = await session.fromPartition("persist:pettaito").fetch(SITE + url);
    if (!res.ok) return fallback;
    const img = nativeImage.createFromBuffer(Buffer.from(await res.arrayBuffer())).resize({ width: 96, height: 96 });
    if (img.isEmpty()) return fallback;
    if (avatarCache.size > 200) avatarCache.clear();
    avatarCache.set(url, img);
    return img;
  } catch {
    return fallback;
  }
}

// ===== Kéo file gốc từ chat ra màn hình máy tính =====
const fsp = require("fs/promises");
const DRAG_DIR = path.join(require("os").tmpdir(), "pettaito-drag");
const dragCache = new Map(); // url -> { file, icon } | Promise
fsp.rm(DRAG_DIR, { recursive: true, force: true }).catch(() => {});
ipcMain.on("pt:drag-prefetch", (_e, { url, name }) => {
  if (typeof url !== "string" || !url.startsWith(SITE + "/api/files/") || dragCache.has(url)) return;
  const job = (async () => {
    try {
      const res = await session.fromPartition("persist:pettaito").fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      const safe = String(name || "file").replace(/[\/:*?"<>|]/g, "_").slice(0, 150) || "file";
      const dir = path.join(DRAG_DIR, String(dragCache.size));
      await fsp.mkdir(dir, { recursive: true });
      const file = path.join(dir, safe);
      await fsp.writeFile(file, Buffer.from(await res.arrayBuffer()));
      let img = nativeImage.createThumbnailFromPath ? await nativeImage.createThumbnailFromPath(file, { width: 96, height: 96 }).catch(() => null) : null;
      if (!img || img.isEmpty()) img = icon("icon.png").resize({ width: 64, height: 64 });
      dragCache.set(url, { file, icon: img });
    } catch {
      dragCache.delete(url);
    }
  })();
  dragCache.set(url, job);
});
ipcMain.on("pt:drag-ready", (e, url) => {
  const v = dragCache.get(url);
  e.returnValue = !!v && !(v instanceof Promise);
});
ipcMain.on("pt:drag", (e, url) => {
  const v = dragCache.get(url);
  if (v && !(v instanceof Promise)) e.sender.startDrag({ file: v.file, icon: v.icon });
});

ipcMain.on("pt:notify", async (_e, n) => {
  if (!Notification.isSupported()) return;
  if (focus.blocks(n)) return; // đang Không làm phiền
  // kiểu báo: chỉ tiếng -> kêu "ting" của máy, không hiện khung (nhắc nhở hẹn giờ thì vẫn hiện)
  const st = focus.style();
  if (st === "sound" && !n.alarm) {
    shell.beep();
    return;
  }
  const note = new Notification({ title: String(n.title || variant.name), body: String(n.body || ""), silent: st === "silent" && !n.alarm, icon: await notifyIcon(n.icon) });
  note.on("click", () => {
    show();
    if (n.url && win) win.webContents.send("pt:open", n.url);
  });
  note.show();
});

ipcMain.on("pt:scheme", (e) => (e.returnValue = SCHEME));

// Không làm phiền: trang hỏi trạng thái / bật tắt từ trong app
ipcMain.handle("pt:focus-get", () => focus.info());
ipcMain.on("pt:focus-set", (_e, mode) => focus.set(["1h", "evening", "morning", "forever", "off"].includes(mode) ? mode : "off"));
ipcMain.on("pt:notify-style", (_e, v) => focus.setStyle(v));

/** cập nhật biểu tượng 🌙 trên thanh menu + báo cho trang */
function applyFocusUi() {
  const f = focus.info();
  if (tray && process.platform === "darwin") tray.setTitle(f.on ? "☾" : "");
  for (const w of [win, mini]) if (w && !w.isDestroyed()) w.webContents.send("pt:focus", f);
}

// trang đăng nhập nhờ mở Chrome (chỉ cho trang đăng nhập Google / Supabase)
ipcMain.on("pt:open-external", (_e, url) => {
  if (/^https:\/\/([a-z0-9-]+\.supabase\.co\/auth\/|accounts\.google\.com\/)/i.test(String(url))) shell.openExternal(url);
});

ipcMain.on("pt:mini-toggle", () => toggleMini());
ipcMain.handle("pt:dock-toggle", (_e, appName) => toggleDock(appName === "zalo" || appName === "claude" ? appName : "viber"));
ipcMain.handle("pt:dock-current", () => dock.current());
// khung Claude bên phải
ipcMain.handle("pt:claude-toggle", () => claudePanel.toggle(win));
ipcMain.handle("pt:claude-open", () => claudePanel.isOpen());
ipcMain.on("pt:claude-width", (_e, w) => claudePanel.setWidth(Number(w)));
ipcMain.on("pt:claude-reload", () => claudePanel.reload());
ipcMain.on("pt:mini-hide", () => mini && mini.hide());
ipcMain.on("pt:open-main", (_e, url) => openMain(url));
ipcMain.on("pt:open-viewer", (_e, url) => openViewer(url));
ipcMain.handle("pt:open-app-window", (_e, key, url) => openAppWindow(String(key || ""), String(url || "")));
// web công cụ bên ngoài (Dreamina, Canva…) ở cửa sổ riêng, nhớ đăng nhập
ipcMain.handle("pt:open-web-tool", (_e, key, url) => openWebTool(String(key || ""), url ? String(url) : undefined));
// AI ClickOn gửi ảnh sang Topaz Web / Canva: mở web đó và đặt sẵn ảnh vào trang
ipcMain.handle("pt:web-tool-send", (_e, key, files, url, opt) => {
  key = String(key || "");
  if (!webTools.TOOLS[key]) return false;
  // url: trang cần mở (vd Canva Background Remover); web-tools tự kiểm tra đúng tên miền
  // opt.prompt: chữ gõ sẵn vào ô prompt của trang (Dreamina)
  return openWebTool(key, url ? String(url) : undefined, webTools.writeTemp(files), opt && typeof opt.prompt === "string" ? opt.prompt : "");
});
/** Topaz Web trên Mac = app con có icon Dock riêng; còn lại mở cửa sổ trong app chính */
function openWebTool(key, url, files, text) {
  if (key === "topaz" && subHub.open("topaz", url, files)) return true;
  return webTools.open(key, url, files, text);
}
// lưu file vào thư mục con (AI ClickOn)
saveFolder.setup();
claudeLocal.setup();
ipcMain.handle("pt:focused", () => !!win && win.isVisible() && win.isFocused());

app.whenReady().then(() => {
  // Windows: bản mới đã tải sẵn từ lần trước -> cài rồi tự mở lại (đang mở bằng link đăng nhập thì để lần sau)
  if (app.hasSingleInstanceLock() && !process.argv.some((a) => a.startsWith(`${SCHEME}://`)) && updater.installPending(variant.name)) return;
  // menu tối giản (giữ phím tắt copy / paste / zoom / reload)
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
      { role: "editMenu" },
      { role: "viewMenu" },
      // Window: thêm "Tách ra khỏi khối (Split)" cho ghép dính kiểu Blender
      process.platform === "darwin"
        ? { label: "Window", role: "window", submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, ...snapWin.menuItems(), { type: "separator" }, { role: "front" }] }
        : { label: "Window", submenu: [{ role: "minimize" }, { type: "separator" }, ...snapWin.menuItems(), { type: "separator" }, { role: "close" }] },
    ]),
  );
  // ghép dính cửa sổ: bộ não ở đây, cửa sổ của app chính báo thẳng vào (app con báo qua sub-hub.js)
  snap.load(path.join(app.getPath("userData"), "snap-groups.json"));
  snap.setPreview(showSnapPreview);
  snapWin.start({
    report: (wid, ev, b, info) => {
      const id = `main:${wid}`;
      if (ev === "open") snap.add(id, snapWin.handle(wid), info);
      else if (ev === "close") snap.remove(id);
      else snap.report(id, ev, b);
    },
    split: (wid, all) => (all ? snap.splitAll(`main:${wid}`) : snap.split(`main:${wid}`)),
  });
  setupSession();
  webTools.setup({ icon: icon("icon.png"), setupDownloads: (ses) => downloads.setup(ses) });
  subHub.start(variant.name, {
    openMain,
    openViewer,
    openAppWindow: (k, u) => openAppWindow(String(k || ""), String(u || "")),
    openWebTool: (k, u, f) => openWebTool(String(k || ""), u ? String(u) : undefined, Array.isArray(f) ? f : undefined),
    onFocus: (role) => (lastApp = role),
    onGone: (role) => {
      if (lastApp === role) lastApp = "main";
    },
  });
  createWindow();
  keepLogin();
  buildTray();
  // Topaz Web chạy ẩn (tự upscale cho Claude / Văn Phòng): chạy ở nơi giữ đăng nhập Topaz.
  // Mac có app con Topaz Web -> giữ app con đó chạy nền; máy khác -> chạy ngay trong app chính.
  // App PetTaiTo trên Mac cũng nhận việc (anh Nam 26/12: máy anh chỉ có app PetTaiTo, tách nền gửi đi không ai làm),
  // chỉ khi máy này đã từng mở AI ClickOn: người chỉ chat thì không chạy thêm app nền.
  if (variant.slug === "clickon" || subHub.has("topaz")) {
    if (subHub.has("topaz")) {
      const dung = () => variant.slug === "clickon" || fs.existsSync(path.join(app.getPath("appData"), "AI ClickOn"));
      const keep = () => dung() && subHub.background("topaz");
      setTimeout(keep, 8000);
      setInterval(keep, 5 * 60_000);
    } else require("./topaz-worker").start(webTools);
  }
  // Kho Data: đồng bộ thư mục trên máy (chỉ thư mục người dùng tự chọn trong app)
  require("./kho-sync").start();
  focus.init(() => {
    refreshTrayMenu();
    applyFocusUi();
  });
  applyFocusUi();
  // phím tắt toàn máy: bật / ẩn khung thu nhỏ từ bất kỳ app nào (Viber, Zalo…)
  try {
    globalShortcut.register("CommandOrControl+Shift+Space", toggleMini);
  } catch {}
  // bấm thông báo "Đã tải xong" -> mở Finder, không bật cửa sổ Pettaito đè lên
  app.on("activate", () => {
    if (!downloads.openingFolder()) show();
  });
  updater.start(variant.name, () => refreshTrayMenu());
  // mở app bằng link đăng nhập (Windows: nằm trong argv; Mac: open-url trước khi sẵn sàng)
  const link = pendingAuth || process.argv.find((a) => a.startsWith(`${SCHEME}://`));
  pendingAuth = null;
  if (link) handleDeepLink(link.startsWith(SITE) ? `${SCHEME}://auth${link.slice(link.indexOf("#"))}` : link);
});

app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("before-quit", (e) => {
  quitting = true;
  subHub.quitAll();
  // có bản mới đã tải -> cài luôn khi thoát
  if (updater.hasUpdate()) {
    e.preventDefault();
    updater.install(variant.name);
  }
});
app.on("window-all-closed", () => {
  /* chạy nền */
});
