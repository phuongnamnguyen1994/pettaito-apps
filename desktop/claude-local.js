// "Claude cá nhân": pettaito.com nhờ Claude Code ĐÃ CÀI TRÊN MÁY NÀY (đăng nhập bằng gói Claude của chính người dùng)
// trả lời 1 lượt, vd. sửa trang artifact ở khung Điều chỉnh, thay cho khoá API của app (không tốn tiền AI của team).
// An toàn:
//  - chỉ trang pettaito.com (khung chính) gọi được; lần đầu hỏi người dùng có cho phép không, nhớ lại
//  - Claude chạy KHÔNG có công cụ nào (--tools ""), không MCP, không lệnh nhanh, trong thư mục tạm trống:
//    chỉ đọc lời nhờ rồi trả chữ, không đọc / ghi file, không chạy lệnh trên máy
//  - không lưu phiên, mỗi lần chỉ chạy 1 việc, quá 6 phút thì dừng
const { app, dialog, ipcMain, BrowserWindow } = require("electron");
const { spawn, execFile } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");

const SITE = "https://pettaito.com";
const MAX_IN = 1_500_000; // ký tự lời nhờ (HTML trang + yêu cầu)
const MAX_OUT = 4_000_000;
const TIMEOUT = 6 * 60_000;
const WIN = process.platform === "win32";

let bin = null; // đường dẫn claude đã tìm thấy
let running = null; // tiến trình đang chạy
let allowed = null; // người dùng đã cho phép chưa

function fromSite(e) {
  try {
    // chỉ khung chính của pettaito.com (trang artifact chạy trong iframe cách ly, không gọi được)
    if (e.senderFrame && e.senderFrame.parent) return false;
    return (e.senderFrame ? e.senderFrame.url : e.sender.getURL()).startsWith(SITE + "/");
  } catch (err) {
    return false;
  }
}

function store() {
  return path.join(app.getPath("userData"), "claude-local.json");
}
function isAllowed() {
  if (allowed === null) {
    try {
      allowed = !!JSON.parse(fs.readFileSync(store(), "utf8")).allowed;
    } catch (e) {
      allowed = false;
    }
  }
  return allowed;
}
async function askAllow(e) {
  if (isAllowed()) return true;
  const win = BrowserWindow.fromWebContents(e.sender) || undefined;
  const r = await dialog.showMessageBox(win, {
    type: "question",
    buttons: ["Cho phép", "Không"],
    defaultId: 0,
    cancelId: 1,
    message: "Dùng Claude cá nhân trên máy này?",
    detail:
      "Pettaito sẽ nhờ Claude Code đã cài trên máy này (gói Claude của bạn) sửa trang giúp, thay cho AI tính tiền của team. Claude chỉ đọc lời nhờ và trả lời, không đọc hay sửa file nào trên máy.",
  });
  if (r.response !== 0) return false;
  allowed = true;
  try {
    fs.writeFileSync(store(), JSON.stringify({ allowed: true }));
  } catch (err) {}
  return true;
}

/** các thư mục hay chứa claude / node (app mở từ Dock không có PATH của Terminal) */
function extraDirs() {
  const h = os.homedir();
  return WIN
    ? [path.join(h, ".local", "bin"), path.join(h, ".claude", "local"), path.join(process.env.APPDATA || "", "npm")]
    : [path.join(h, ".local", "bin"), path.join(h, ".claude", "local"), "/opt/homebrew/bin", "/usr/local/bin", path.join(h, ".npm-global", "bin"), path.join(h, ".bun", "bin")];
}
function envFor(binPath) {
  const env = { ...process.env };
  // dùng đăng nhập gói Claude của người dùng, không dùng khoá API nào lỡ có trong môi trường
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ELECTRON_RUN_AS_NODE;
  env.PATH = [path.dirname(binPath), ...extraDirs(), env.PATH || ""].filter(Boolean).join(path.delimiter);
  return env;
}
function exists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch (e) {
    return false;
  }
}
/**
 * Claude Code đi kèm app Claude (Claude Desktop): máy không cài lệnh `claude` riêng vẫn có bản này, vd. trên Mac
 * ~/Library/Application Support/Claude/claude-code/<phiên bản>/<mã>/claude.app/Contents/MacOS/claude.
 * Thư mục đổi theo mỗi lần app Claude cập nhật nên phải dò, lấy bản mới nhất.
 */
function desktopBundled() {
  const root = WIN
    ? path.join(process.env.APPDATA || "", "Claude", "claude-code")
    : process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support", "Claude", "claude-code")
      : path.join(os.homedir(), ".config", "Claude", "claude-code");
  const want = WIN ? "claude.exe" : "claude";
  const found = [];
  const walk = (dir, depth) => {
    let list = [];
    try {
      list = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      return;
    }
    for (const it of list) {
      const p = path.join(dir, it.name);
      if (it.isDirectory()) {
        if (depth < 6) walk(p, depth + 1);
      } else if (it.name === want) found.push(p);
    }
  };
  let vers = [];
  try {
    vers = fs.readdirSync(root).filter((v) => /^\d+(\.\d+)+/.test(v));
  } catch (e) {}
  const num = (v) => v.split(".").map((x) => parseInt(x, 10) || 0);
  vers.sort((a, b) => {
    const x = num(a);
    const y = num(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
    return 0;
  });
  for (const v of vers) {
    walk(path.join(root, v), 0);
    if (found.length) {
      // nhiều bản cùng phiên bản: lấy file mới nhất
      return found.map((p) => ({ p, t: fs.statSync(p).mtimeMs })).sort((a, b) => b.t - a.t)[0].p;
    }
  }
  return null;
}
function findBin() {
  if (bin && exists(bin)) return Promise.resolve(bin);
  bin = null;
  const names = WIN ? ["claude.exe", "claude.cmd"] : ["claude"];
  for (const d of extraDirs()) for (const n of names) if (!bin && exists(path.join(d, n))) bin = path.join(d, n);
  if (bin) return Promise.resolve(bin);
  // hỏi shell đăng nhập (cài kiểu khác: nvm, volta…)
  return new Promise((resolve) => {
    const done = (out) => {
      const p = String(out || "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && path.isAbsolute(s) && exists(s))
        .pop();
      // không có lệnh claude riêng -> dùng bản đi kèm app Claude
      bin = p || desktopBundled();
      resolve(bin);
    };
    if (WIN) execFile("where", ["claude"], { timeout: 8000, windowsHide: true }, (err, out) => done(err ? "" : out));
    else execFile(process.env.SHELL || "/bin/zsh", ["-lic", "command -v claude"], { timeout: 8000 }, (err, out) => done(err ? "" : out));
  });
}
function run(binPath, args, input, timeout) {
  return new Promise((resolve) => {
    let out = "";
    let errOut = "";
    let done = false;
    const cwd = path.join(app.getPath("temp"), "pettaito-claude");
    try {
      fs.mkdirSync(cwd, { recursive: true });
    } catch (e) {}
    // .cmd trên Windows phải chạy qua shell
    const child = spawn(binPath, args, { cwd, env: envFor(binPath), windowsHide: true, shell: WIN && /\.cmd$/i.test(binPath) });
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ code: -1, out, err: "timeout" });
    }, timeout);
    child.stdout.on("data", (d) => {
      if (out.length < MAX_OUT) out += d;
    });
    child.stderr.on("data", (d) => {
      if (errOut.length < 20_000) errOut += d;
    });
    child.on("error", (e) => finish({ code: -1, out, err: String(e && e.message) }));
    child.on("close", (code, signal) => finish({ code, out, err: signal ? "stopped" : errOut }));
    child.stdin.on("error", () => {});
    child.stdin.end(input || "");
    if (input !== null) running = child;
    child.on("close", () => {
      if (running === child) running = null;
    });
  });
}

const MISSING = "Máy này chưa có Claude Code. Cài app Claude (claude.com/download) rồi mở lại app này.";
const NEED_LOGIN = "Claude Code trên máy chưa đăng nhập. Bấm Đăng nhập, trình duyệt mở ra thì bấm Authorize bằng tài khoản Claude của bạn.";
let loggingIn = null; // tiến trình đăng nhập đang chờ người dùng bấm trên trình duyệt

/** Claude Code trên máy đã đăng nhập chưa (claude auth status --json) */
async function loggedIn(b) {
  const r = await run(b, ["auth", "status", "--json"], null, 20_000);
  try {
    return !!JSON.parse(r.out.slice(r.out.indexOf("{"))).loggedIn;
  } catch (e) {
    // bản cũ chưa có lệnh này: coi như đã đăng nhập, chạy thật sẽ báo nếu chưa
    return r.code === 0 || !/logged|login|auth/i.test(r.out + r.err);
  }
}

function setup() {
  // có dùng được không: { ok, version } hoặc { ok: false, reason }
  ipcMain.handle("pt:claude-local-status", async (e) => {
    if (!fromSite(e)) return { ok: false, reason: "Không dùng được ở trang này" };
    const b = await findBin();
    if (!b) return { ok: false, reason: MISSING };
    const r = await run(b, ["--version"], null, 15_000);
    if (r.code !== 0) return { ok: false, reason: MISSING };
    if (!(await loggedIn(b))) return { ok: false, needLogin: true, reason: NEED_LOGIN };
    return { ok: true, version: r.out.trim().slice(0, 60) };
  });
  // đăng nhập Claude Code bằng gói Claude của người dùng: Claude Code tự mở trình duyệt, người dùng bấm Authorize.
  // Trả về { ok } khi xong (chờ tối đa 5 phút).
  ipcMain.handle("pt:claude-local-login", async (e) => {
    if (!fromSite(e)) return { ok: false, error: "Không dùng được ở trang này" };
    const b = await findBin();
    if (!b) return { ok: false, error: MISSING };
    if (loggingIn) loggingIn.kill();
    const cwd = path.join(app.getPath("temp"), "pettaito-claude");
    try {
      fs.mkdirSync(cwd, { recursive: true });
    } catch (err) {}
    const code = await new Promise((resolve) => {
      // để ngỏ stdin (không đóng) cho Claude Code chờ trình duyệt gọi về
      const child = spawn(b, ["auth", "login", "--claudeai"], { cwd, env: envFor(b), windowsHide: true, shell: WIN && /\.cmd$/i.test(b), stdio: ["pipe", "ignore", "ignore"] });
      loggingIn = child;
      const timer = setTimeout(() => child.kill(), 5 * 60_000);
      child.on("error", () => resolve(-1));
      child.on("close", (c) => {
        clearTimeout(timer);
        if (loggingIn === child) loggingIn = null;
        resolve(c);
      });
    });
    if (await loggedIn(b)) return { ok: true };
    return { ok: false, error: code === 0 ? NEED_LOGIN : "Chưa đăng nhập xong. Bấm Đăng nhập để thử lại." };
  });
  // chạy 1 lượt: { system, prompt } -> { ok, text } hoặc { ok: false, error }
  ipcMain.handle("pt:claude-local-run", async (e, req) => {
    if (!fromSite(e)) return { ok: false, error: "Không dùng được ở trang này" };
    const system = String((req && req.system) || "").slice(0, 60_000);
    const prompt = String((req && req.prompt) || "");
    if (!prompt.trim() || prompt.length > MAX_IN) return { ok: false, error: "Lời nhờ trống hoặc quá dài" };
    if (running) return { ok: false, error: "Claude đang làm một việc khác, đợi xong đã nhé" };
    if (!(await askAllow(e))) return { ok: false, error: "Bạn chưa cho phép dùng Claude cá nhân trên máy này" };
    const b = await findBin();
    if (!b) return { ok: false, error: MISSING };
    const args = ["-p", "--output-format", "json", "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"];
    if (system) args.push("--system-prompt", system);
    const r = await run(b, args, prompt, TIMEOUT);
    if (r.err === "stopped") return { ok: false, error: "Đã dừng" };
    if (r.err === "timeout") return { ok: false, error: "Claude làm quá lâu (hơn 6 phút) nên đã dừng. Chia nhỏ yêu cầu ra nhé." };
    let j = null;
    try {
      j = JSON.parse(r.out.trim().split(/\r?\n/).pop());
    } catch (err) {}
    const text = j && typeof j.result === "string" ? j.result : "";
    if (!j || j.is_error || !text) {
      const why = (text || r.err || r.out || "").trim().slice(0, 300);
      if (/log ?in|\/login|not authenticated|authentication|OAuth|401/i.test(why))
        return { ok: false, needLogin: true, error: NEED_LOGIN };
      if (/limit|quota|429/i.test(why)) return { ok: false, error: `Gói Claude của bạn đang hết hạn mức: ${why}` };
      return { ok: false, error: `Claude trên máy chưa trả lời được${why ? `: ${why}` : ""}` };
    }
    return { ok: true, text };
  });
  ipcMain.on("pt:claude-local-stop", (e) => {
    if (fromSite(e) && running) running.kill();
  });
  app.on("before-quit", () => {
    if (loggingIn) loggingIn.kill();
    if (running) running.kill();
  });
}

module.exports = { setup };
