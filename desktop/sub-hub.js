// Phía app chính: mở / điều khiển các app con có icon riêng dưới Dock (xem sub-roles.js).
// Chỉ bật trên Mac, bản đã đóng gói, và khi app con có thật trong ClickOn.app (bản cũ / PetTaiTo -> mở cửa sổ như trước).
const { app, session, BrowserWindow } = require("electron");
const fs = require("fs");
const net = require("net");
const { spawn, execFile } = require("child_process");
const { ROLES, socketPath, bundlePath, lineStream, cookieForSet } = require("./sub-roles");
const snap = require("./snap"); // ghép dính cửa sổ: cửa sổ app con cũng ghép được với app chính / app con khác

const SITE_HOST = "pettaito.com";
const peers = new Map(); // role -> send()
const pending = new Map(); // role -> url cần mở khi app con kết nối xong
// đăng nhập Canva của app con AI ClickOn (nơi anh đăng nhập Canva) -> chép sang app con Topaz Web (nơi chạy Canva ẩn),
// vì mỗi app con giữ cookie riêng (14/12: Canva ẩn "chưa đăng nhập" dù AI ClickOn đã đăng nhập). Chỉ giữ trong bộ nhớ.
let canvaCookies = null;
const launching = new Map(); // role -> thời điểm mở
let handlers = {};
let server = null;

/** app con này dùng được không */
function has(role) {
  if (process.platform !== "darwin" || !app.isPackaged || !server) return false;
  const p = bundlePath(app, role);
  return !!p && fs.existsSync(p);
}

function launch(role) {
  const t = launching.get(role) || 0;
  if (Date.now() - t < 15_000) return;
  launching.set(role, Date.now());
  spawn("/usr/bin/open", [bundlePath(app, role)], { detached: true, stdio: "ignore" }).unref();
}

/** mở trang trong app con (mở app con nếu chưa chạy); trả về true nếu đã giao cho app con */
function open(role, url, files) {
  if (!has(role)) return false;
  const send = peers.get(role);
  if (send) send({ t: "open", url: url || null, files: files || undefined });
  else {
    pending.set(role, { url: url || null, files: files || undefined });
    launch(role);
  }
  return true;
}

async function pettaitoCookies() {
  try {
    const all = await session.fromPartition("persist:pettaito").cookies.get({});
    return all.filter((c) => String(c.domain || "").replace(/^\./, "").endsWith(SITE_HOST)).map(cookieForSet);
  } catch {
    return [];
  }
}

/** ảnh tải xong ở cửa sổ Topaz / Canva (app con) -> các trang pettaito.com đang mở ở app chính + app con khác */
function relayDownload(from, d) {
  if (!d || typeof d.file !== "string") return;
  fs.readFile(d.file, (err, bytes) => {
    if (!err && bytes && bytes.length <= 300 * 1024 * 1024) {
      for (const w of BrowserWindow.getAllWindows()) {
        if (w.isDestroyed()) continue;
        try {
          if (w.webContents.getURL().startsWith("https://pettaito.com")) w.webContents.send("pt:webtool-download", { tool: d.tool, name: d.name, bytes });
        } catch {}
      }
    }
  });
  for (const [role, send] of peers) if (role !== from) send({ t: "download", tool: d.tool, name: d.name, file: d.file });
}

function onPeer(sock) {
  let role = null;
  const send = lineStream(sock, async (m) => {
    if (m.t === "hi" && ROLES[m.role]) {
      role = m.role;
      const old = peers.get(role);
      peers.set(role, send);
      if (old && old !== send) old({ t: "quit" });
      launching.delete(role);
      send({ t: "cookies", list: await pettaitoCookies() });
      if (role === "topaz" && canvaCookies) send({ t: "part-cookies", part: "web-canva", list: canvaCookies });
      const p = pending.get(role);
      pending.delete(role);
      if (p) send({ t: "open", url: p.url, files: p.files });
      return;
    }
    if (!role) return;
    if (m.t === "part-cookies" && role === "aiclickon" && m.part === "web-canva" && Array.isArray(m.list)) {
      canvaCookies = m.list;
      peers.get("topaz")?.({ t: "part-cookies", part: "web-canva", list: canvaCookies });
      // app chính tự chạy Canva ẩn (không có app con Topaz) thì nạp luôn vào app chính
      if (!has("topaz")) for (const c of canvaCookies) await session.fromPartition("persist:web-canva").cookies.set(c).catch(() => {});
      return;
    }
    if (m.t === "open-main") handlers.openMain?.(m.url);
    else if (m.t === "open-viewer") handlers.openViewer?.(m.url);
    else if (m.t === "open-app") handlers.openAppWindow?.(m.key, m.url);
    else if (m.t === "web-tool") handlers.openWebTool?.(m.key, m.url, m.files);
    else if (m.t === "download") relayDownload(role, m);
    else if (m.t === "focused") handlers.onFocus?.(role);
    else if (m.t === "snap") snapMsg(role, send, m);
    else if (m.t === "kho") Promise.resolve(khoOp(m)).then((v) => send({ t: "kho-r", rid: m.rid, v }));
    else if (m.t === "snap-split") m.all ? snap.splitAll(`${role}:${m.wid}`) : snap.split(`${role}:${m.wid}`);
  });
  sock.on("error", () => {});
  sock.on("close", () => {
    if (role && peers.get(role) === send) {
      peers.delete(role);
      snap.removePrefix(`${role}:`);
      handlers.onGone?.(role);
    }
  });
}

/** app con Kho Data: thư mục đồng bộ do app chính quản lý (kho-sync.js) */
function khoOp(m) {
  try {
    const kho = require("./kho-sync");
    if (m.op === "add" && typeof m.dir === "string") return kho.addDir(m.dir);
    if (m.op === "device") return kho.device();
    if (m.op === "now") return kho.now();
    if (m.op === "xep") return kho.xepOp(m.xep, m.id, m.thu, m.xep === "tra-cu" && m.dir ? String(m.dir) : null);
    if (m.op === "toc") return kho.tocOp(m.set);
  } catch (e) {
    console.error("kho", e);
  }
  return null;
}

/** cửa sổ của app con báo vị trí / trạng thái -> bộ não ghép dính; lệnh dời cửa sổ gửi ngược lại qua ổ cắm */
function snapMsg(role, send, m) {
  const wid = Number(m.wid);
  if (!Number.isFinite(wid)) return;
  const id = `${role}:${wid}`;
  if (m.ev === "open") {
    const info = { ...(m.info || {}) };
    info.key = info.key ? `${role}/${info.key}` : null; // tách tên với cửa sổ cùng tên của app khác
    snap.add(id, { set: (b, anim) => send({ t: "snap-do", wid, k: "set", b, anim }), cmd: (c) => send({ t: "snap-do", wid, k: "cmd", c }), grouped: (on) => send({ t: "snap-do", wid, k: "grouped", on }) }, info);
  } else if (m.ev === "close") snap.remove(id);
  else snap.report(id, m.ev, m.b || null);
}

/** khởi động ổ cắm nội bộ; h = { openMain, openViewer, openAppWindow, openWebTool, onFocus, onGone } của app chính */
function start(hubName, h) {
  handlers = h || {};
  if (process.platform !== "darwin" || !app.isPackaged) return;
  if (!Object.keys(ROLES).some((r) => fs.existsSync(bundlePath(app, r)))) return;
  const sockFile = socketPath(app, hubName);
  try {
    fs.unlinkSync(sockFile);
  } catch {}
  server = net.createServer(onPeer);
  server.on("error", (e) => {
    console.error("sub-hub", e);
    server = null;
  });
  server.listen(sockFile);
  // đăng nhập đổi (token mới mỗi giờ, đăng xuất…) -> báo ngay cho app con
  session.fromPartition("persist:pettaito").cookies.on("changed", (_e, c, _cause, removed) => {
    if (!String(c.domain || "").replace(/^\./, "").endsWith(SITE_HOST) || !peers.size) return;
    for (const send of peers.values()) send({ t: "cookie", cookie: cookieForSet(c), removed });
  });
}

/** thoát app chính -> đóng luôn app con */
function quitAll() {
  for (const send of peers.values()) send({ t: "quit" });
}

/** chạy nền app con (không cửa sổ, không icon Dock), vd Topaz Web để tự upscale ẩn; đang chạy rồi thì thôi */
function background(role) {
  if (!has(role) || peers.has(role)) return false;
  const t = launching.get(role) || 0;
  if (Date.now() - t < 60_000) return true;
  launching.set(role, Date.now());
  // PetTaiTo và ClickOn dùng chung 1 app con (chung thư mục dữ liệu, chung đăng nhập), chỉ 1 bản được chạy: app kia đang
  // giữ thì thôi, mở thêm sẽ làm bản đang chạy ẩn bật cửa sổ lên. App kia tắt thì lượt kiểm tra sau (5 phút) mở lại.
  execFile("/usr/bin/pgrep", ["-f", `/Contents/Helpers/${ROLES[role].name}\\.app/Contents/MacOS/`], (err, out) => {
    if (!err && String(out || "").trim()) return;
    if (peers.has(role)) return;
    spawn("/usr/bin/open", ["-g", "-j", bundlePath(app, role), "--args", "--pt-bg"], { detached: true, stdio: "ignore" }).unref();
  });
  return true;
}

/** app con này đang chạy (đã kết nối) */
function running(role) {
  return peers.has(role);
}

module.exports = { start, has, open, quitAll, running, background };
