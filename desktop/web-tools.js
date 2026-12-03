// Cửa sổ riêng cho web công cụ bên ngoài (Dreamina, Canva…) mở từ app "AI ClickOn" trên pettaito.com.
// - Mỗi web một cửa sổ, mở lại thì chỉ đưa cửa sổ đó lên trước.
// - Mỗi web một "ngăn" đăng nhập riêng (persist:web-<tên>): đăng nhập 1 lần là nhớ, không lẫn với pettaito.com.
// - Chỉ mở các web trong danh sách TOOLS (trang không tự mở web lạ được).
// - Cửa sổ bật lên để đăng nhập (Google, TikTok…) mở ngay trong cùng ngăn, xong tự đóng.
const { BrowserWindow, screen, shell, session } = require("electron");
const fs = require("fs");
const path = require("path");

const TOOLS = {
  dreamina: { title: "Dreamina", home: "https://dreamina.capcut.com/ai-tool/home", hosts: ["capcut.com", "capcutapi.com", "dreamina.com", "bytedance.com", "byteoversea.com", "tiktok.com", "google.com", "facebook.com", "apple.com"] },
  topaz: { title: "Topaz", home: "https://app.topazlabs.com/", hosts: ["topazlabs.com", "auth0.com", "google.com", "apple.com", "microsoft.com", "live.com"] },
  canva: { title: "Canva", home: "https://www.canva.com/", hosts: ["canva.com", "google.com", "facebook.com", "apple.com", "microsoft.com", "live.com"] },
};
// giả làm Chrome thường để web không chặn "trình duyệt không hỗ trợ" (nhất là đăng nhập Google)
const chromeUA = () => {
  const v = process.versions.chrome || "140.0.0.0";
  const os = process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : "Windows NT 10.0; Win64; x64";
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v} Safari/537.36`;
};
const hostOk = (tool, url) => {
  try {
    const h = new URL(url).hostname;
    return tool.hosts.some((d) => h === d || h.endsWith("." + d));
  } catch {
    return false;
  }
};

const wins = new Map(); // tên -> cửa sổ
let iconPath = null;
let onDownloadSetup = null;
let relay = null; // app con (Topaz Web): chuyển ảnh tải xong về app chính
// Windows: cửa sổ này thành nút riêng dưới thanh taskbar (Mac thì Topaz Web là app con riêng, xem sub-roles.js)
const WIN_APP = { topaz: { appId: "com.pettaito.clickon.topaz", icon: "sub-topaz.png" } };

function setup({ icon, setupDownloads, relay: r }) {
  iconPath = icon;
  onDownloadSetup = setupDownloads;
  relay = r || null;
}

function sessionFor(key) {
  const ses = session.fromPartition(`persist:web-${key}`);
  if (!ses.__ptReady) {
    ses.__ptReady = true;
    ses.setUserAgent(chromeUA());
    // tải ảnh từ Dreamina / Canva: dùng chung cách tải của app (lưu vào Tải về + ô báo)
    if (onDownloadSetup) onDownloadSetup(ses);
    // ảnh tải xong trong cửa sổ Canva / Topaz: gửi luôn về trang pettaito.com (app AI ClickOn tự nhận ảnh, như extension)
    ses.on("will-download", (_e, item) => {
      item.once("done", (_ev, state) => {
        if (state !== "completed") return;
        const file = item.getSavePath();
        const name = path.basename(file || item.getFilename());
        if (!/\.(png|jpe?g|webp|tiff?)$/i.test(name)) return;
        if (relay) relay({ tool: key, name, file });
        fs.readFile(file, (err, buf) => {
          if (err || !buf || buf.length > 300 * 1024 * 1024) return;
          const toolWins = new Set([...wins.values()].filter((w) => !w.isDestroyed()).map((w) => w.webContents.id));
          for (const w of BrowserWindow.getAllWindows()) {
            if (w.isDestroyed() || toolWins.has(w.webContents.id)) continue;
            try {
              w.webContents.send("pt:webtool-download", { tool: key, name, bytes: buf });
            } catch {}
          }
        });
      });
    });
  }
  return ses;
}

function popupOpts(key) {
  return { webPreferences: { partition: `persist:web-${key}`, spellcheck: false }, autoHideMenuBar: true, icon: iconPath };
}

/** Mở (hoặc đưa lên trước) cửa sổ web công cụ. url (tuỳ chọn) phải thuộc đúng web đó. */
function open(key, url) {
  const tool = TOOLS[key];
  if (!tool) return false;
  const target = url && hostOk(tool, url) ? url : tool.home;
  const had = wins.get(key);
  if (had && !had.isDestroyed()) {
    if (had.isMinimized()) had.restore();
    if (url && hostOk(tool, url)) had.loadURL(target);
    had.show();
    had.focus();
    return true;
  }
  sessionFor(key);
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(1440, area.width - 60);
  const h = Math.min(920, area.height - 40);
  const v = new BrowserWindow({
    width: w,
    height: h,
    x: area.x + Math.round((area.width - w) / 2),
    y: area.y + Math.round((area.height - h) / 2),
    minWidth: 480,
    minHeight: 360,
    title: tool.title,
    backgroundColor: "#111111",
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: { partition: `persist:web-${key}`, spellcheck: false },
  });
  wins.set(key, v);
  v.on("closed", () => wins.delete(key));
  const wa = WIN_APP[key];
  if (process.platform === "win32" && wa) {
    const ic = path.join(__dirname, "assets", wa.icon);
    if (fs.existsSync(ic)) v.setIcon(ic);
    v.setAppDetails({ appId: wa.appId });
  }
  v.loadURL(target);
  // cửa sổ bật lên: đăng nhập / chọn tài khoản thì mở trong app (cùng ngăn), còn lại mở trình duyệt thật
  v.webContents.setWindowOpenHandler(({ url: u }) => {
    if (hostOk(tool, u) || u === "about:blank") return { action: "allow", overrideBrowserWindowOptions: popupOpts(key) };
    shell.openExternal(u);
    return { action: "deny" };
  });
  return true;
}

module.exports = { setup, open, TOOLS };
