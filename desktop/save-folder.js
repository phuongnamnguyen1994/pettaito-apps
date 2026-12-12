// Lưu file vào thư mục trên máy (AI ClickOn: các ô cắt lưu vào thư mục con mới).
// Trình duyệt chỉ tải về Downloads, không tạo được thư mục con -> app làm thay.
// An toàn: chỉ ghi vào Tải về (Downloads) hoặc thư mục người dùng tự chọn qua hộp thoại, chỉ file ảnh,
// tên thư mục con / tên file không được chứa dấu "/" hay "..".
const { app, dialog, ipcMain, shell, BrowserWindow, clipboard, nativeImage } = require("electron");
const path = require("path");
const fs = require("fs");

const SITE = "https://pettaito.com";
const EXT = /\.(png|jpe?g|webp|tiff?|gif|avif)$/i;
let allowed = null; // các thư mục người dùng đã chọn

function store() {
  return path.join(app.getPath("userData"), "save-folders.json");
}
function load() {
  if (allowed) return allowed;
  allowed = new Set();
  try {
    JSON.parse(fs.readFileSync(store(), "utf8")).forEach((d) => allowed.add(String(d)));
  } catch (e) {}
  return allowed;
}
function remember(dir) {
  load().add(dir);
  try {
    fs.writeFileSync(store(), JSON.stringify([...allowed].slice(-20)));
  } catch (e) {}
}
function okDir(dir) {
  if (typeof dir !== "string" || !path.isAbsolute(dir)) return false;
  const d = path.resolve(dir);
  return d === path.resolve(app.getPath("downloads")) || load().has(d);
}
function cleanPart(s, max) {
  return String(s || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.\s-]+/, "")
    .trim()
    .slice(0, max);
}
function fromSite(e) {
  try {
    return (e.senderFrame ? e.senderFrame.url : e.sender.getURL()).startsWith(SITE);
  } catch (err) {
    return false;
  }
}

function setup() {
  ipcMain.handle("pt:folder-default", (e) => (fromSite(e) ? app.getPath("downloads") : null));
  // ảnh đang nằm trong bộ nhớ tạm của máy (copy từ Photoshop…): trang AI ClickOn dán thành node.
  // Trang web không đọc được mọi định dạng app khác đưa ra (TIFF, PICT…), app đọc giúp rồi đổi sang PNG.
  ipcMain.handle("pt:clipboard-image", (e) => {
    if (!fromSite(e)) return null;
    try {
      let img = clipboard.readImage();
      if (img.isEmpty()) {
        for (const f of clipboard.availableFormats()) {
          if (!/tiff|png|jpe?g|bmp/i.test(f)) continue;
          const buf = clipboard.readBuffer(f);
          if (buf && buf.length) img = nativeImage.createFromBuffer(buf);
          if (!img.isEmpty()) break;
        }
      }
      if (img.isEmpty()) return null;
      const png = img.toPNG();
      return png.length && png.length < 300 * 1024 * 1024 ? { bytes: png, width: img.getSize().width, height: img.getSize().height } : null;
    } catch {
      return null;
    }
  });
  ipcMain.handle("pt:folder-pick", async (e, start) => {
    if (!fromSite(e)) return null;
    const w = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(w, {
      title: "Chọn thư mục lưu",
      buttonLabel: "Chọn thư mục này",
      defaultPath: okDir(start) ? start : app.getPath("downloads"),
      properties: ["openDirectory", "createDirectory"],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const d = path.resolve(r.filePaths[0]);
    remember(d);
    return d;
  });
  ipcMain.handle("pt:folder-save", async (e, dir, sub, name, bytes) => {
    if (!fromSite(e)) throw new Error("Không được phép");
    if (!okDir(dir)) throw new Error("Thư mục chưa được chọn trong app");
    const s = cleanPart(sub, 80);
    const n = cleanPart(name, 120);
    if (!n || !EXT.test(n)) throw new Error("Tên file không hợp lệ");
    const d = path.join(path.resolve(dir), s);
    await fs.promises.mkdir(d, { recursive: true });
    const f = path.join(d, n);
    if (!f.startsWith(path.resolve(dir) + path.sep)) throw new Error("Đường dẫn không hợp lệ");
    await fs.promises.writeFile(f, Buffer.from(bytes));
    return f;
  });
  // Văn Phòng ClickOn: Claude báo "File trên Mac: /Users/…/anh.png" -> bấm link mở Finder chọn đúng file.
  // Chỉ chọn file trong Finder (không mở / chạy file), chỉ trong thư mục nhà của máy này.
  // File không có trên máy này (vd lưu ở Mac mini khác) thì mở thư mục gần nhất còn tồn tại.
  ipcMain.handle("pt:reveal-file", (e, p) => {
    if (!fromSite(e) || typeof p !== "string" || p.length > 1024) return false;
    const home = app.getPath("home");
    let f = p.trim().replace(/^~(?=\/|$)/, home);
    if (!path.isAbsolute(f)) return false;
    f = path.resolve(f);
    if (f !== home && !f.startsWith(home + path.sep)) return "khac-may";
    try {
      if (fs.existsSync(f) && fs.statSync(f).isFile()) {
        shell.showItemInFolder(f);
        return "file";
      }
    } catch (err) {}
    let d = f;
    while (d.startsWith(home) && d !== home && !(fs.existsSync(d) && fs.statSync(d).isDirectory())) d = path.dirname(d);
    shell.openPath(d);
    return d === f ? "folder" : "gan-nhat";
  });
  ipcMain.handle("pt:folder-open", (e, dir, sub) => {
    if (!fromSite(e) || !okDir(dir)) return false;
    const d = path.join(path.resolve(dir), cleanPart(sub, 80));
    shell.openPath(fs.existsSync(d) ? d : path.resolve(dir));
    return true;
  });
}

module.exports = { setup };
