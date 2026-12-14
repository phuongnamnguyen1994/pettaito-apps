// App con có icon riêng dưới Dock (chỉ Mac): AI ClickOn, Topaz Web, Artifact (danh sách + trang artifact + khung sửa trang), Văn Phòng ClickOn, Kho Data,
// Tasks, Tiến độ, Gallery, Calendar, Dự án (anh Nam 14/12: mọi app trong menu Công việc là app độc lập, không dính chat).
// macOS chỉ cho mỗi app 1 icon Dock, nên mỗi cửa sổ muốn icon riêng phải là 1 app riêng.
// Lúc đóng gói, build tạo sẵn các app con nhỏ trong ClickOn.app/Contents/Helpers/ (dùng chung bộ chạy Electron
// của app chính, không tốn thêm dung lượng). App chính và app con nói chuyện qua 1 ổ cắm nội bộ (sub.sock):
// app chính chuyển đăng nhập (cookie pettaito.com) + lệnh mở trang; app con chuyển ảnh tải về / link cần mở ở app chính.
const path = require("path");

const ROLES = {
  aiclickon: { name: "AI ClickOn", bundleId: "ai", icon: "sub-aiclickon", tool: null },
  topaz: { name: "Topaz Web", bundleId: "topaz", icon: "sub-topaz", tool: "topaz" },
  artifact: { name: "Artifact", bundleId: "artifact", icon: "sub-artifact", tool: null },
  vanphong: { name: "Văn Phòng", bundleId: "vanphong", icon: "sub-vanphong", tool: null },
  kho: { name: "Kho Data", bundleId: "kho", icon: "sub-kho", tool: null },
  tasks: { name: "Tasks", bundleId: "tasks", icon: "sub-tasks", tool: null },
  tiendo: { name: "Tiến độ", bundleId: "tiendo", icon: "sub-tiendo", tool: null },
  gallery: { name: "Gallery", bundleId: "gallery", icon: "sub-gallery", tool: null },
  calendar: { name: "Calendar", bundleId: "calendar", icon: "sub-calendar", tool: null },
  duan: { name: "Dự án", bundleId: "duan", icon: "sub-duan", tool: null },
};

/** ổ cắm nội bộ nằm trong thư mục dữ liệu của app chính */
function socketPath(app, hubName) {
  return path.join(app.getPath("appData"), hubName, "sub.sock");
}

/** đường dẫn app con nằm trong app chính đang chạy (Mac) */
function bundlePath(app, role) {
  const r = ROLES[role];
  if (!r) return null;
  // .../ClickOn.app/Contents/MacOS/ClickOn -> .../ClickOn.app/Contents/Helpers/AI ClickOn.app
  return path.join(path.dirname(app.getPath("exe")), "..", "Helpers", `${r.name}.app`);
}

/** app chính chứa app con này: .../ClickOn.app/Contents/Helpers/AI ClickOn.app/Contents/MacOS/ClickOn -> .../ClickOn.app */
function hubBundlePath(app) {
  return path.resolve(path.dirname(app.getPath("exe")), "..", "..", "..", "..");
}

/** Gửi / nhận từng dòng JSON qua ổ cắm */
function lineStream(sock, onMsg) {
  let buf = "";
  sock.setEncoding("utf8");
  sock.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        onMsg(JSON.parse(line));
      } catch {}
    }
  });
  return (msg) => {
    try {
      if (!sock.destroyed) sock.write(JSON.stringify(msg) + "\n");
    } catch {}
  };
}

/** cookie Electron -> tham số cookies.set */
function cookieForSet(c) {
  const host = String(c.domain || "").replace(/^\./, "");
  const out = {
    url: `${c.secure ? "https" : "http"}://${host}${c.path || "/"}`,
    name: c.name,
    value: c.value,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
  };
  if (c.domain && c.domain.startsWith(".")) out.domain = c.domain;
  if (c.expirationDate) out.expirationDate = c.expirationDate;
  return out;
}

module.exports = { ROLES, socketPath, bundlePath, hubBundlePath, lineStream, cookieForSet };
