// Cầu nối an toàn giữa trang pettaito.com và app máy tính
const { contextBridge, ipcRenderer } = require("electron");

// Ghép dính kiểu Blender: cửa sổ đang ghép -> chuột phải ở dải trên cùng (thanh tiêu đề của trang) hiện menu "Tách ra (Split)"
let snapGrouped = false;
ipcRenderer.on("pt:snap-grouped", (_e, on) => (snapGrouped = !!on));
window.addEventListener(
  "contextmenu",
  (e) => {
    if (!snapGrouped || e.clientY > 44) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    ipcRenderer.send("pt:snap-menu");
  },
  true,
);

contextBridge.exposeInMainWorld("ptNative", {
  platform: process.platform,
  /** scheme để Chrome gọi về app sau khi đăng nhập Google */
  authScheme: ipcRenderer.sendSync("pt:scheme"),
  /** mở trang đăng nhập Google bằng trình duyệt thật */
  openExternal: (url) => ipcRenderer.send("pt:open-external", url),
  /** số tin chưa đọc -> số đỏ trên icon */
  setBadge: (n) => ipcRenderer.send("pt:badge", n),
  /** hiện thông báo hệ thống */
  notify: (n) => ipcRenderer.send("pt:notify", n),
  /** cửa sổ app có đang được chọn không */
  isFocused: () => ipcRenderer.invoke("pt:focused"),
  /** bấm thông báo -> mở đúng trang */
  onOpen: (cb) => ipcRenderer.on("pt:open", (_e, url) => cb(url)),
  /** kéo ảnh / file ra màn hình máy tính bằng FILE GỐC: tải sẵn khi rê chuột vào, kéo là ra file thật */
  prefetchFile: (url, name) => ipcRenderer.send("pt:drag-prefetch", { url, name }),
  dragReady: (url) => ipcRenderer.sendSync("pt:drag-ready", url),
  dragFile: (url) => ipcRenderer.send("pt:drag", url),
  /** Pettaito thu nhỏ nổi trên màn hình */
  toggleMini: () => ipcRenderer.send("pt:mini-toggle"),
  hideMini: () => ipcRenderer.send("pt:mini-hide"),
  openMain: (url) => ipcRenderer.send("pt:open-main", url),
  /** mở file (PDF, ảnh…) trong cửa sổ xem riêng, tự do, có zoom + kéo di chuyển */
  openViewer: (url) => ipcRenderer.send("pt:open-viewer", url),
  /** mở app lớn (vd AI ClickOn) ở cửa sổ rời, tách khỏi cửa sổ chat; trả về true nếu mở được */
  openAppWindow: (key, url) => ipcRenderer.invoke("pt:open-app-window", key, url),
  appWindows: ["aiclickon", "kho", "tasks", "tiendo", "gallery", "calendar", "duan", "artifact"],
  /** mở web công cụ (Dreamina, Google Flow, Canva) ở cửa sổ riêng, đăng nhập 1 lần là nhớ; trả về true nếu mở được */
  openWebTool: (key, url) => ipcRenderer.invoke("pt:open-web-tool", key, url),
  /** gửi ảnh sang Topaz Web / Canva: mở web đó và đặt sẵn ảnh vào trang; files = [{ name, bytes }] */
  sendToWebTool: (key, files, url, opt) => ipcRenderer.invoke("pt:web-tool-send", key, files, url, opt),
  // bản này gửi được cả file PowerPoint / PDF vào Canva (xuất artifact)
  webToolDocs: true,
  /** lưu file vào thư mục trên máy, tạo được thư mục con (trình duyệt không làm được) */
  /** ảnh trong bộ nhớ tạm của máy (copy từ Photoshop…) dạng PNG: { bytes, width, height } hoặc null */
  readClipboardImage: () => ipcRenderer.invoke("pt:clipboard-image"),
  folderDefault: () => ipcRenderer.invoke("pt:folder-default"),
  pickFolder: (start) => ipcRenderer.invoke("pt:folder-pick", start),
  saveToFolder: (dir, sub, name, bytes) => ipcRenderer.invoke("pt:folder-save", dir, sub, name, bytes),
  openFolder: (dir, sub) => ipcRenderer.invoke("pt:folder-open", dir, sub),
  /** Kho Data: chọn thư mục trên máy này để đồng bộ -> { path, name, device, deviceName } hoặc null */
  khoPick: () => ipcRenderer.invoke("pt:kho-pick"),
  /** mã + tên máy này (thư mục đồng bộ thuộc máy nào) */
  khoDevice: () => ipcRenderer.invoke("pt:kho-device"),
  /** quét các thư mục đồng bộ của máy này ngay */
  khoNow: () => ipcRenderer.invoke("pt:kho-now"),
  /** xếp folder đang sync trên máy theo kệ: op "xep" (thu=true chỉ đếm) | "hoan-tac" | "so" */
  khoXep: (op, id, thu) => ipcRenderer.invoke("pt:kho-xep", op, id, thu),
  /** tốc độ tải lên của Kho trên máy này: { toc: "nhe"|"vua"|"nhanh"|"max", dung } ; truyền set để đổi */
  khoToc: (set) => ipcRenderer.invoke("pt:kho-toc", set),
  /** mở Finder chọn đúng file theo đường dẫn trên máy (Văn Phòng ClickOn); "file" | "folder" | "gan-nhat" | "khac-may" | false */
  revealFile: (p) => ipcRenderer.invoke("pt:reveal-file", p),
  /** ảnh vừa tải xong trong cửa sổ Canva / Topaz Web: { tool, name, bytes } */
  onWebToolDownload: (cb) => {
    const f = (_e, d) => cb(d);
    ipcRenderer.on("pt:webtool-download", f);
    return () => ipcRenderer.removeListener("pt:webtool-download", f);
  },
  /** ghép dính Viber / Zalo cạnh cửa sổ Pettaito; trả về true nếu đang ghép */
  toggleDock: (app) => ipcRenderer.invoke("pt:dock-toggle", app),
  dockCurrent: () => ipcRenderer.invoke("pt:dock-current"),
  /** khung Claude (claude.ai) bên phải cửa sổ */
  toggleClaude: () => ipcRenderer.invoke("pt:claude-toggle"),
  claudeOpen: () => ipcRenderer.invoke("pt:claude-open"),
  setClaudeWidth: (w) => ipcRenderer.send("pt:claude-width", w),
  reloadClaude: () => ipcRenderer.send("pt:claude-reload"),
  /** Claude cá nhân: nhờ Claude Code cài trên máy này (gói Claude của người dùng) trả lời 1 lượt, không có công cụ nào */
  claudeLocalStatus: () => ipcRenderer.invoke("pt:claude-local-status"),
  claudeLocalRun: (req) => ipcRenderer.invoke("pt:claude-local-run", req),
  claudeLocalStop: () => ipcRenderer.send("pt:claude-local-stop"),
  /** đăng nhập Claude Code bằng gói Claude của người dùng (mở trình duyệt, bấm Authorize); { ok } khi xong */
  claudeLocalLogin: () => ipcRenderer.invoke("pt:claude-local-login"),
  /** Không làm phiền: { on, until, label, allowImportant } */
  focusInfo: () => ipcRenderer.invoke("pt:focus-get"),
  setFocus: (mode) => ipcRenderer.send("pt:focus-set", mode),
  /** kiểu báo: "both" | "silent" (chỉ thông báo) | "sound" (chỉ tiếng) */
  setNotifyStyle: (v) => ipcRenderer.send("pt:notify-style", v),
  onFocus: (cb) => {
    const f = (_e, s) => cb(s);
    ipcRenderer.on("pt:focus", f);
    return () => ipcRenderer.removeListener("pt:focus", f);
  },
  /** tải file kiểu Chrome: trang nhận tiến trình / tải xong ({ id, name, state, received, total }) để hiện ô góc phải */
  onDownload: (cb) => {
    const f = (_e, d) => cb(d);
    ipcRenderer.on("pt:download", f);
    ipcRenderer.send("pt:download-ui");
    return () => ipcRenderer.removeListener("pt:download", f);
  },
  /** tải 1 link (link R2 ký sẵn) thẳng về thư mục Tải về; key = file trong chat (để nhớ file đã tải về máy) */
  downloadFrom: (url, key) => ipcRenderer.send("pt:download-from", { url, key }),
  openDownload: (id) => ipcRenderer.send("pt:download-open", id),
  showDownload: (id) => ipcRenderer.send("pt:download-show", id),
  cancelDownload: (id) => ipcRenderer.send("pt:download-cancel", id),
  /** kéo file đã tải từ ô "Tải về gần đây" ra Finder / màn hình / app khác */
  dragDownload: (id) => ipcRenderer.send("pt:download-drag", id),
  /** lịch sử tải về dùng chung mọi app (30 ngày): [{ id, name, state, total, received, at, app, key, canRetry, gone? }] */
  listDownloads: () => ipcRenderer.invoke("pt:download-hist"),
  /** lịch sử đổi (tải ở app khác, xoá dòng…): trang gọi lại listDownloads */
  onDownloadHistory: (cb) => {
    const f = () => cb();
    ipcRenderer.on("pt:download-hist-changed", f);
    ipcRenderer.send("pt:download-hist-watch");
    return () => ipcRenderer.removeListener("pt:download-hist-changed", f);
  },
  /** xoá 1 dòng lịch sử (id) hoặc cả danh sách (null) — không xoá file trên máy */
  removeDownload: (id) => ipcRenderer.send("pt:download-hist-remove", id ?? null),
  /** tải lại 1 file trong lịch sử bằng link cũ */
  retryDownload: (id) => ipcRenderer.send("pt:download-retry", id),
  /** file trong chat đã tải về máy (kiểu Viber): list = [{ key, name, size, thumb? }] -> { key: { name, thumb } } */
  localFiles: (list) => ipcRenderer.invoke("pt:local-files", list),
  openLocal: (key) => ipcRenderer.send("pt:local-open", key),
  showLocal: (key) => ipcRenderer.send("pt:local-show", key),
  dragLocal: (key) => ipcRenderer.send("pt:local-drag", key),
  /** một file đính kèm vừa tải xong: { key } */
  onLocalFile: (cb) => {
    const f = (_e, d) => cb(d);
    ipcRenderer.on("pt:local-file", f);
    return () => ipcRenderer.removeListener("pt:local-file", f);
  },
  onClaudePanel: (cb) => {
    const f = (_e, s) => cb(s);
    ipcRenderer.on("pt:claude-panel", f);
    return () => ipcRenderer.removeListener("pt:claude-panel", f);
  },
});
