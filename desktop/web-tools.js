// Cửa sổ riêng cho web công cụ bên ngoài (Dreamina, Google Flow, Canva…) mở từ app "AI ClickOn" trên pettaito.com.
// - Mỗi web một cửa sổ, mở lại thì chỉ đưa cửa sổ đó lên trước.
// - Mỗi web một "ngăn" đăng nhập riêng (persist:web-<tên>): đăng nhập 1 lần là nhớ, không lẫn với pettaito.com.
// - Chỉ mở các web trong danh sách TOOLS (trang không tự mở web lạ được).
// - Cửa sổ bật lên để đăng nhập (Google, TikTok…) mở ngay trong cùng ngăn, xong tự đóng.
const { app, BrowserWindow, screen, shell, session } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");
const HIDDEN = require("./hidden-wc");

const TOOLS = {
  dreamina: { title: "Dreamina", home: "https://dreamina.capcut.com/ai-tool/home", hosts: ["capcut.com", "capcutapi.com", "dreamina.com", "bytedance.com", "byteoversea.com", "tiktok.com", "google.com", "facebook.com", "apple.com"] },
  topaz: { title: "Topaz", home: "https://app.topazlabs.com/", hosts: ["topazlabs.com", "auth0.com", "google.com", "apple.com", "microsoft.com", "live.com"] },
  canva: { title: "Canva", home: "https://www.canva.com/", hosts: ["canva.com", "google.com", "facebook.com", "apple.com", "microsoft.com", "live.com"] },
  // Google Flow (tạo ảnh / video của Google): dùng như Dreamina, đăng nhập bằng tài khoản Google
  flow: { title: "Google Flow", home: "https://flow.google.com/", hosts: ["flow.google.com", "labs.google", "google.com", "googleusercontent.com", "gstatic.com", "googleapis.com"] },
};
// trang làm việc của web công cụ nằm trên tên miền đăng nhập (flow.google.com thuộc google.com): không coi là trang đăng nhập
const WORK_HOSTS = ["flow.google.com", "labs.google"];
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

// trang đăng nhập (Google, TikTok, passport…): vẫn mở cửa sổ bật lên như trình duyệt, để web nhận kết quả đăng nhập
const LOGIN_HOSTS = ["google.com", "facebook.com", "apple.com", "tiktok.com", "auth0.com", "microsoft.com", "live.com", "microsoftonline.com"];
const isLogin = (url) => {
  try {
    const x = new URL(url);
    if (WORK_HOSTS.some((d) => x.hostname === d || x.hostname.endsWith("." + d))) return false;
    if (LOGIN_HOSTS.some((d) => x.hostname === d || x.hostname.endsWith("." + d))) return true;
    return /(^|[./_-])(login|signin|sign-in|oauth|passport|sso|auth)([./_?-]|$)/i.test(x.hostname + x.pathname);
  } catch {
    return false;
  }
};

/* ---------- nhớ trang Canvas Dreamina đang dùng: bấm Dreamina lần sau mở thẳng Canvas đó (Nam muốn mặc định là Canvas) ---------- */
const LAST_PAGE = { dreamina: /\/canvas/i, flow: /\/project\//i };
const lastFile = () => path.join(app.getPath("userData"), "web-last-page.json");
function readLast() {
  try {
    return JSON.parse(fs.readFileSync(lastFile(), "utf8")) || {};
  } catch {
    return {};
  }
}
function saveLast(key, url) {
  const all = readLast();
  if (all[key] === url) return;
  all[key] = url;
  try {
    fs.writeFileSync(lastFile(), JSON.stringify(all));
  } catch {}
}
/** theo dõi cửa sổ: vào trang Canvas thì nhớ lại địa chỉ */
function watchLast(key, v) {
  const rx = LAST_PAGE[key];
  if (!rx) return;
  const tool = TOOLS[key];
  const seen = (u) => {
    if (u && rx.test(u) && hostOk(tool, u) && !isLogin(u)) saveLast(key, u);
  };
  v.webContents.on("did-navigate", (_e, u) => seen(u));
  v.webContents.on("did-navigate-in-page", (_e, u, isMain) => {
    if (isMain) seen(u);
  });
}
/** trang mặc định (trang chủ) thì đổi sang trang Canvas đã nhớ */
const isHome = (tool, url) => !url || url.replace(/[?#].*$/, "").replace(/\/+$/, "") === tool.home.replace(/\/+$/, "");
function startUrl(key, tool, url) {
  if (LAST_PAGE[key] && isHome(tool, url)) {
    const last = readLast()[key];
    if (last && hostOk(tool, last)) return last;
  }
  return url && hostOk(tool, url) ? url : tool.home;
}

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
    ses.on("will-download", (_e, item, wc) => {
      if (wc && HIDDEN.has(wc.id)) return; // cửa sổ chạy ẩn (topaz-worker.js) tự lo
      item.once("done", (_ev, state) => {
        if (state !== "completed") return;
        const file = item.getSavePath();
        const name = path.basename(file || item.getFilename());
        // Dreamina / Google Flow còn tạo video: mp4 cũng đưa về canvas AI ClickOn
        if (!(key === "dreamina" || key === "flow" ? /\.(png|jpe?g|webp|mp4)$/i : /\.(png|jpe?g|webp|tiff?)$/i).test(name)) return;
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

/* ---------- gửi ảnh từ AI ClickOn thẳng vào trang web công cụ (Topaz Web, Canva) ----------
   Trang pettaito.com gửi bytes ảnh -> app ghi ra file tạm -> mở cửa sổ web -> khi trang sẵn sàng thì đặt file vào
   ô chọn ảnh của trang (như người dùng tự chọn file), không có ô chọn thì thả ảnh vào giữa trang. */
const SEND_DIR = path.join(os.tmpdir(), "pettaito-webtool");
const IMG = /\.(png|jpe?g|webp|tiff?)$/i;
// file thiết kế gửi vào Canva (xuất artifact ra PowerPoint / PDF trên pettaito.com): Canva tự mở thành thiết kế sửa được
const DOC = /\.(pptx|pdf|ai)$/i;
const SENDABLE = (n) => IMG.test(n) || DOC.test(n);

/** ghi ảnh ra file tạm, trả về danh sách đường dẫn (tự xoá sau 15 phút) */
function writeTemp(files) {
  fs.mkdirSync(SEND_DIR, { recursive: true });
  const out = [];
  for (const f of (Array.isArray(files) ? files : []).slice(0, 30)) {
    const name = String((f && f.name) || "anh.png").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/^\.+/, "").slice(0, 120) || "anh.png";
    if (!SENDABLE(name) || !f.bytes) continue;
    const dir = fs.mkdtempSync(path.join(SEND_DIR, "s-"));
    const p = path.join(dir, name);
    fs.writeFileSync(p, Buffer.from(f.bytes));
    out.push(p);
    setTimeout(() => fs.rm(dir, { recursive: true, force: true }, () => {}), 15 * 60 * 1000).unref?.();
  }
  return out;
}
const tempOk = (p) => typeof p === "string" && path.resolve(p).startsWith(SEND_DIR + path.sep) && SENDABLE(p);

function mimeOf(p) {
  if (/\.pptx$/i.test(p)) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  if (/\.pdf$/i.test(p)) return "application/pdf";
  // file .ai xuất từ artifact là PDF vector (Illustrator đọc được), Canva nhận như file Illustrator
  if (/\.ai$/i.test(p)) return "application/postscript";
  return /\.png$/i.test(p) ? "image/png" : /\.webp$/i.test(p) ? "image/webp" : /\.tiff?$/i.test(p) ? "image/tiff" : "image/jpeg";
}
// chạy trong trang web công cụ: đặt ảnh vào ô chọn file của trang (như người dùng tự chọn file).
// Trang chỉ tạo ô chọn file khi bấm nút "Tải ảnh lên" (vd Canva Background Remover): app tự bấm nút đó,
// đồng thời chặn hộp thoại chọn file của máy và đưa thẳng ảnh vào ô vừa được mở.
const INJECT = `(async (F, TEXT) => {
  const files = F.map((f) => new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
  const pack = (list) => { const d = new DataTransfer(); list.forEach((x) => d.items.add(x)); return d; };
  // gõ sẵn prompt vào ô nhập lớn nhất đang hiện của trang (textarea hoặc ô soạn kiểu contenteditable)
  const typeText = async () => {
    if (!TEXT) return false;
    for (let i = 0; i < 30; i++) {
      const box = [...document.querySelectorAll('textarea, [contenteditable=true], [contenteditable=""], [role=textbox]')]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 120 && r.height > 16 && !el.disabled && !el.readOnly && getComputedStyle(el).visibility !== 'hidden'; })
        .sort((a, b) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return y.width * y.height - x.width * x.height; })[0];
      if (box) {
        box.focus();
        if (box.tagName === 'TEXTAREA') {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, TEXT);
          box.dispatchEvent(new Event('input', { bubbles: true }));
          box.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          const sel = getSelection(); sel.selectAllChildren(box);
          if (!document.execCommand('insertText', false, TEXT)) box.textContent = TEXT, box.dispatchEvent(new InputEvent('input', { bubbles: true, data: TEXT, inputType: 'insertText' }));
        }
        return true;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    return false;
  };
  if (!files.length) return (await typeText()) ? 'text' : 'none';
  // file PowerPoint / PDF: chỉ đưa vào ô nhận mọi loại file (vd ô Tải lên ở trang chủ Canva), không đưa vào ô chỉ nhận ảnh
  const doc = files.some((f) => !/^image\\//.test(f.type));
  const okInp = (x) => x && x.type === 'file' && !x.disabled && (!x.accept || (doc ? /\\*\\/\\*|presentation|pptx|pdf|postscript|illustrator|\\.ai/i : /image|png|jpe?g|\\*/i).test(x.accept));
  const fill = (inp) => {
    inp.files = pack(inp.multiple ? files : files.slice(0, 1)).files;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  };
  let got = null;
  const P = HTMLInputElement.prototype, oClick = P.click, oPick = P.showPicker;
  const hook = function () { if (!got && okInp(this)) { got = this; fill(this); return; } return oClick.apply(this, arguments); };
  P.click = hook;
  if (oPick) P.showPicker = function () { if (!got && okInp(this)) { got = this; fill(this); return; } return oPick.apply(this, arguments); };
  // trang dùng hộp chọn file kiểu mới (showOpenFilePicker): trả luôn ảnh của mình
  const oFsp = window.showOpenFilePicker;
  if (oFsp) window.showOpenFilePicker = async function (opt) { if (got) return oFsp.apply(this, arguments); got = true; return files.slice(0, opt && opt.multiple ? files.length : 1).map((f) => ({ kind: 'file', name: f.name, getFile: async () => f, queryPermission: async () => 'granted', requestPermission: async () => 'granted', isSameEntry: async () => false })); };
  const unhook = () => { P.click = oClick; if (oPick) P.showPicker = oPick; if (oFsp) window.showOpenFilePicker = oFsp; };
  const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const RX = /^(upload|tải (ảnh |hình ảnh |tệp )?lên|chọn (ảnh|tệp|file)|upload (your |an )?(image|photo|file)s?|tải lên (ảnh|hình ảnh) của bạn)/i;
  let tries = 0;
  try {
    for (let i = 0; i < 60 && !got; i++) {
      // ô chọn file đang hiện / nằm sẵn trong trang (trừ trang có nút tải lên riêng: thử nút trước)
      const btn = [...document.querySelectorAll('button, [role=button], a, label')].find((el) => seen(el) && RX.test((el.innerText || el.getAttribute('aria-label') || '').trim()));
      if (btn && tries < 3 && i % 4 === 0) {
        tries++;
        const lb = btn.tagName === 'LABEL' && (btn.control || btn.querySelector('input[type=file]'));
        if (okInp(lb)) { got = lb; fill(lb); break; }
        btn.click();
        await new Promise((r) => setTimeout(r, 700));
        if (got) break;
      }
      const inp = [...document.querySelectorAll('input[type=file]')].find(okInp);
      if (inp && (!btn || tries >= 1)) { got = inp; fill(inp); break; }
      await new Promise((r) => setTimeout(r, 500));
    }
  } finally { setTimeout(unhook, 1500); }
  if (got) { await new Promise((r) => setTimeout(r, 600)); await typeText(); return 'input'; }
  await typeText();
  const dt = pack(files), el = document.elementFromPoint(innerWidth / 2, innerHeight / 2) || document.body;
  for (const t of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt }));
  return 'drop';
})`;

// Topaz Web đã nhận ảnh chưa (chữ "N image(s) attached", "Uploading", hoặc đã có ảnh xem trước của asset)
const TOPAZ_GOT = `(() => /\\b\\d+ (image|video|asset|file)s? (attached|selected|added)|uploading|uploaded/i.test(document.body ? document.body.innerText : '') || !/add assets to enhance/i.test(document.body ? document.body.innerText : ''))()`;

/** đặt ảnh vào trang khi trang tải xong; trang đăng nhập thì chờ tới trang sau (tối đa 5 phút) */
function deliver(v, key, paths, text) {
  paths = (paths || []).filter(tempOk);
  text = typeof text === "string" ? text.slice(0, 20000) : "";
  if ((!paths.length && !text) || !v || v.isDestroyed()) return;
  let data;
  try {
    data = paths.map((p) => ({ name: path.basename(p), type: mimeOf(p), b64: fs.readFileSync(p).toString("base64") }));
  } catch {
    return;
  }
  const wc = v.webContents;
  let done = false, busy = false, tries = 0;
  const stop = () => {
    done = true;
    wc.removeListener("did-finish-load", tryNow);
  };
  const tryNow = async () => {
    if (done || busy || v.isDestroyed()) return;
    if (isLogin(wc.getURL())) return; // đăng nhập xong mới gửi
    busy = true;
    try {
      const r = await wc.executeJavaScript(`${INJECT}(${JSON.stringify(data)}, ${JSON.stringify(text)})`, true);
      // Topaz Web (giao diện mới 12/2026): trang chưa chạy xong đã nhận ảnh thì bỏ qua ảnh, ô vẫn "Add assets to enhance"
      // -> xem trang đã nhận ảnh chưa ("1 image attached" / "Uploading"), chưa thì đưa lại (tối đa 6 lần)
      if (key === "topaz" && (r === "input" || r === "drop") && tries < 6) {
        await new Promise((res) => setTimeout(res, 3500));
        const ok = await wc.executeJavaScript(TOPAZ_GOT, true).catch(() => true);
        if (!ok) {
          tries++;
          busy = false;
          setTimeout(tryNow, 1500);
          return;
        }
      }
      if (r === "input" || r === "drop" || r === "text") stop();
    } catch {}
    busy = false;
  };
  wc.on("did-finish-load", tryNow);
  setTimeout(stop, 5 * 60 * 1000);
  if (!wc.isLoading()) tryNow();
}

/** Mở (hoặc đưa lên trước) cửa sổ web công cụ. url (tuỳ chọn) phải thuộc đúng web đó. files: ảnh cần gửi vào trang. */
function open(key, url, files, text) {
  const tool = TOOLS[key];
  if (!tool) return false;
  const target = startUrl(key, tool, url);
  const had = wins.get(key);
  if (had && !had.isDestroyed()) {
    if (had.isMinimized()) had.restore();
    // cửa sổ đang mở: bấm nút mở trang chủ thì giữ nguyên trang đang làm (vd Canvas), chỉ đưa lên trước
    if (url && hostOk(tool, url) && !(LAST_PAGE[key] && isHome(tool, url))) had.loadURL(target);
    had.show();
    had.focus();
    deliver(had, key, files, text);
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
  v.ptSnapKey = `web:${key}`; // nhớ chỗ trong khối ghép dính
  v.on("closed", () => wins.delete(key));
  watchLast(key, v);
  const wa = WIN_APP[key];
  if (process.platform === "win32" && wa) {
    const ic = path.join(__dirname, "assets", wa.icon);
    if (fs.existsSync(ic)) v.setIcon(ic);
    v.setAppDetails({ appId: wa.appId });
  }
  v.loadURL(target);
  // cửa sổ bật lên: đăng nhập / chọn tài khoản thì mở trong app (cùng ngăn), còn lại mở trình duyệt thật
  // Nam muốn mọi thứ nằm trong 1 cửa sổ: trang của chính web đó (vd Dreamina -> Canvas) mở luôn trong cửa sổ này,
  // chỉ cửa sổ đăng nhập mới bật riêng (đăng nhập xong web tự đóng nó).
  v.webContents.setWindowOpenHandler(({ url: u }) => {
    if (hostOk(tool, u) && !isLogin(u)) {
      v.loadURL(u);
      return { action: "deny" };
    }
    if (hostOk(tool, u) || u === "about:blank") return { action: "allow", overrideBrowserWindowOptions: popupOpts(key) };
    shell.openExternal(u);
    return { action: "deny" };
  });
  // cửa sổ mở trống rồi mới chuyển trang: chuyển sang trang thường của web thì đóng nó, mở trong cửa sổ chính
  v.webContents.on("did-create-window", (child) => {
    const wc = child.webContents;
    const check = (e, u0, _inPlace, isMain0) => {
      const u = u0 || (e && e.url);
      const isMain = isMain0 !== undefined ? isMain0 : e && e.isMainFrame;
      if (isMain === false || !u || u === "about:blank") return;
      wc.removeListener("did-start-navigation", check);
      if (hostOk(tool, u) && !isLogin(u) && !v.isDestroyed()) {
        setImmediate(() => {
          if (!child.isDestroyed()) child.destroy();
          v.loadURL(u);
        });
      }
    };
    wc.on("did-start-navigation", check);
  });
  deliver(v, key, files, text);
  return true;
}

module.exports = { setup, open, writeTemp, sessionFor, isLogin, TOOLS, INJECT };
