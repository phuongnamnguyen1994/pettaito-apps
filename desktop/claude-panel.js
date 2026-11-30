// Khung Claude bên phải cửa sổ Pettaito: chạy claude.ai thật (tài khoản Claude của chính người dùng).
// Trang Pettaito tự chừa chỗ bên phải (nhận sự kiện "pt:claude-panel" với độ rộng khung).
const { app, WebContentsView, shell, screen } = require("electron");
const fs = require("fs");
const path = require("path");

const CLAUDE_URL = "https://claude.ai/new";
// trang được mở ngay trong khung (đăng nhập Claude, Google, Apple); còn lại mở bằng trình duyệt
const INSIDE = /^https:\/\/([a-z0-9-]+\.)*(claude\.ai|claude\.com|anthropic\.com|accounts\.google\.com|google\.com|gstatic\.com|appleid\.apple\.com|apple\.com)(\/|$)/i;

let view = null;
let host = null;
let open = false;
let width = 460;

const cfgFile = () => path.join(app.getPath("userData"), "claude-panel.json");
try {
  const c = JSON.parse(fs.readFileSync(cfgFile(), "utf8"));
  if (c.width) width = c.width;
} catch {}
const save = () => {
  try {
    fs.writeFileSync(cfgFile(), JSON.stringify({ width }));
  } catch {}
};

// Trang Pettaito có thể đang phóng to / thu nhỏ (⌘+ / ⌘-): khung Claude tính theo điểm cửa sổ,
// còn trang tính theo px CSS = điểm / zoom. Phải đổi đơn vị, nếu không vạch ngăn bị lệch vào giữa vùng chat.
const zoomOf = () => {
  try {
    return host.webContents.getZoomFactor() || 1;
  } catch {
    return 1;
  }
};
let lastZoom = 1;
let zoomTimer = null;

// Sidebar của claude.ai (danh sách cuộc trò chuyện) đang chiếm bao nhiêu px bên trái khung.
// `width` đã lưu = phần nội dung Claude; khung thật = width + sidebar. Khung rộng / hẹp thì cửa sổ
// nới ra / thu vào đúng chừng đó (xem resizeBy), nên chat Pettaito ở giữa giữ nguyên độ rộng.
let side = 0;
let sideSeen = 0;
let sideTimer = null;
const SIDE_JS = `(() => {
  const H = innerHeight, W = innerWidth;
  let r0 = 0;
  for (const el of document.querySelectorAll('nav, aside, [data-testid*="sidebar" i], [class*="sidebar" i]')) {
    const r = el.getBoundingClientRect();
    if (r.height < H * 0.8 || r.left > 2 || r.right < 30 || r.width > W * 0.75) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.2) continue;
    r0 = Math.max(r0, r.right);
  }
  return Math.round(r0);
})()`;

// đo nhẹ 2 lần/giây; chỉ đổi khi số đo đứng yên qua 2 lần (tránh đổi giữa lúc sidebar đang trượt)
function watchSide(on) {
  clearInterval(sideTimer);
  sideTimer = on
    ? setInterval(async () => {
        if (!view || !open) return;
        let v = 0;
        try {
          v = Number(await view.webContents.executeJavaScript(SIDE_JS, true)) || 0;
        } catch {
          return;
        }
        if (Math.abs(v - sideSeen) > 4) {
          sideSeen = v;
          return;
        }
        if (Math.abs(v - side) > 8) {
          resizeBy(v - side); // sidebar Claude mở / ẩn -> cửa sổ nới / thu, chat Pettaito không đổi
          side = v;
          layout();
        }
      }, 500)
    : null;
}

// Cửa sổ đã được nới ra bao nhiêu điểm cho khung Claude -> đóng khung / ẩn sidebar thì thu lại đúng chừng đó.
let grown = 0;
let cur = 0; // độ rộng khung đang hiện (điểm cửa sổ)

// Nới / thu cửa sổ để khung Claude mở ra phía ngoài, phần Pettaito giữ nguyên độ rộng.
// Ưu tiên nới sang phải; sát mép màn hình thì đẩy cửa sổ sang trái. Hết chỗ (hoặc cửa sổ đang
// phóng to / toàn màn hình) thì phần thiếu vẫn lấy bớt từ Pettaito như trước.
function resizeBy(delta) {
  if (!host || host.isDestroyed() || !delta) return;
  if (host.isMaximized() || host.isFullScreen() || host.isSimpleFullScreen?.()) return;
  const b = host.getBounds();
  if (delta > 0) {
    const wa = screen.getDisplayMatching(b).workArea;
    const toRight = Math.min(delta, Math.max(0, wa.x + wa.width - (b.x + b.width)));
    const toLeft = Math.min(delta - toRight, Math.max(0, b.x - wa.x));
    const add = toRight + toLeft;
    if (!add) return;
    host.setBounds({ x: b.x - toLeft, y: b.y, width: b.width + add, height: b.height });
    grown += add;
  } else {
    // thu từ mép phải: phần Pettaito đứng yên trên màn hình
    const minW = host.getMinimumSize()[0] || 0;
    const cut = Math.min(-delta, grown, Math.max(0, b.width - minW));
    if (!cut) return;
    host.setBounds({ x: b.x, y: b.y, width: b.width - cut, height: b.height });
    grown -= cut;
  }
}

function layout() {
  if (!host || host.isDestroyed() || !view || !open) return;
  const [w, h] = host.getContentSize();
  const pw = Math.round(Math.min(Math.max(width, 320) + side, Math.max(320, w - 360)));
  view.setBounds({ x: w - pw, y: 0, width: pw, height: h });
  cur = pw;
  lastZoom = zoomOf();
  host.webContents.send("pt:claude-panel", { open: true, width: pw / lastZoom });
}

// phím tắt zoom trong menu không phát sự kiện -> kiểm tra nhẹ mỗi 0,5 giây khi khung đang mở
function watchZoom(on) {
  clearInterval(zoomTimer);
  zoomTimer = on
    ? setInterval(() => {
        if (host && !host.isDestroyed() && open && zoomOf() !== lastZoom) layout();
      }, 500)
    : null;
}

function ensure() {
  if (view) return;
  view = new WebContentsView({ webPreferences: { partition: "persist:claude", spellcheck: true } });
  // giống Chrome bình thường để đăng nhập Google / claude.ai không bị chặn
  const ua = view.webContents.getUserAgent().replace(/\s*Electron\/\S+/i, "").replace(/\s*[\w.-]*pettaito[\w.-]*\/\S+/gi, "");
  view.webContents.setUserAgent(ua);
  view.webContents.setWindowOpenHandler(({ url }) => {
    if (INSIDE.test(url)) return { action: "allow", overrideBrowserWindowOptions: { width: 520, height: 680, autoHideMenuBar: true } };
    shell.openExternal(url);
    return { action: "deny" };
  });
  view.webContents.on("will-navigate", (e, url) => {
    if (!INSIDE.test(url)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });
  view.webContents.loadURL(CLAUDE_URL);
}

/** bật / tắt khung Claude; trả về true nếu đang mở */
function toggle(win) {
  if (!win || win.isDestroyed()) return false;
  if (host !== win) {
    host = win;
    for (const ev of ["resize", "resized", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) win.on(ev, layout);
  }
  if (open) {
    win.contentView.removeChildView(view);
    open = false;
    resizeBy(-cur); // thu cửa sổ lại phần đã nới cho khung
    cur = 0;
    watchZoom(false);
    watchSide(false);
    win.webContents.send("pt:claude-panel", { open: false, width: 0 });
    win.webContents.focus();
    return false;
  }
  ensure();
  win.contentView.addChildView(view);
  open = true;
  resizeBy(Math.max(width, 320) + side); // nới cửa sổ ra cho khung, không chiếm chỗ của Pettaito
  layout();
  watchZoom(true);
  watchSide(true);
  view.webContents.focus();
  return true;
}

function setWidth(w) {
  if (!Number.isFinite(w)) return;
  // trang gửi px CSS -> đổi sang điểm cửa sổ; người dùng kéo cả khung -> trừ phần sidebar Claude đang hiện
  width = Math.max(320, Math.round(w * zoomOf()) - side);
  layout();
  save();
}

function reload() {
  if (view) view.webContents.loadURL(CLAUDE_URL);
}

module.exports = { toggle, setWidth, reload, refresh: layout, isOpen: () => open };
