// Topaz Web + Canva tách nền chạy ẨN (anh Nam 13/12): Claude / Văn Phòng xếp việc upscale trên pettaito.com,
// app này hỏi việc mỗi ~10 giây, mở app.topazlabs.com trong cửa sổ KHÔNG hiện (không đụng màn hình, chuột của anh),
// tự bấm Standard Upscaler + model + scale, chờ xong, tải ảnh rồi gửi lên -> ảnh thành node mới trên canvas AI ClickOn.
// Dùng gói Topaz Web anh đã đăng nhập trong app (ngăn persist:web-topaz), không tốn credit Topaz API.
// Chạy ở nơi giữ đăng nhập Topaz: app con "Topaz Web" trên Mac (chạy nền, không icon Dock), các máy khác thì app chính.
const { BrowserWindow, session, app } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");
const HIDDEN = require("./hidden-wc");
const evoto = require("./evoto");

const SITE = "https://pettaito.com";
const API = `${SITE}/api/aiclickon/topaz-web`;
const IDLE_MS = 10_000;
const MAX_RUN_MS = 25 * 60_000;
let webTools = null;
let timer = null;
let busy = false;
let started = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (q, opt) => session.fromPartition("persist:pettaito").fetch(API + (q || ""), { cache: "no-store", credentials: "include", ...(opt || {}) });

async function report(id, fields, file) {
  const fd = new FormData();
  fd.set("id", id);
  for (const [k, v] of Object.entries(fields || {})) fd.set(k, String(v));
  if (file) fd.set("file", new Blob([file.bytes], { type: file.type }), file.name);
  try {
    const r = await api("", { method: "POST", body: fd });
    return r.ok;
  } catch {
    return false;
  }
}

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(tick, ms);
}

// Canva chạy SONG SONG tối đa 3 cửa sổ ẩn (anh Nam 14/12: giao 2 việc / nhiều ô thì mở cùng lúc);
// Topaz và Evoto vẫn 1 việc một lúc (Topaz Web tính credit, Evoto dùng chung 1 thư mục tự xử lý)
const SLOTS = { canva: 3, topaz: 1, evoto: 1 };
const running = { canva: 0, topaz: 0, evoto: 0 };
const NAME = { canva: "Canva", evoto: "Evoto", topaz: "Topaz Web" };

function freeTools() {
  const all = ["topaz", "canva"].concat(evoto.available() ? ["evoto"] : []);
  return all.filter((t) => running[t] < SLOTS[t]);
}

async function tick() {
  if (busy) return;
  busy = true; // chỉ 1 lượt hỏi việc một lúc (2 lượt cùng lúc có thể nhận trùng 1 việc)
  let next = IDLE_MS;
  try {
    const free = freeTools();
    // máy đang chạy hết chỗ: chờ việc đang chạy xong sẽ tự hỏi tiếp
    if (!free.length) next = IDLE_MS;
    else {
      // báo web app này còn nhận được những gì (app cũ không báo thì web không giao việc Canva / Evoto).
      // Lưu ý: luôn báo "canva" khi máy có Canva (kể cả đang đầy chỗ) để web không tưởng app cũ mà huỷ việc Canva
      const tools = free.includes("canva") ? free : free.concat(["canva"]);
      const r = await api(`?claim=1&tools=${tools.join(",")}${free.includes("canva") ? "" : "&full=canva"}`);
      if (r.status === 401) next = 60_000; // chưa đăng nhập pettaito.com -> hỏi thưa
      else if (r.ok) {
        const { job } = await r.json();
        if (job && job.id) {
          const tool = job.tool === "canva" || job.tool === "evoto" ? job.tool : "topaz";
          running[tool]++;
          (async () => {
            try {
              await (tool === "canva" ? runCanva(job) : tool === "evoto" ? evoto.run(job, api, report) : run(job));
            } catch (e) {
              await report(job.id, { error: `App ClickOn lỗi khi chạy ${NAME[tool]}: ${e && e.message ? e.message : e}` });
            }
            running[tool]--;
            schedule(300); // xong 1 việc: hỏi việc kế ngay
          })();
          next = 800; // còn chỗ thì nhận việc kế (việc Canva thứ 2 chạy song song)
        }
      }
    }
  } catch {
    next = 30_000;
  }
  busy = false;
  schedule(next);
}

/* -------- phần chạy trong trang Topaz Web -------- */
// bấm như người thật (menu của Topaz mở khi nhấn chuột xuống)
const HELPERS = `
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (s) => document.querySelector(s);
  const until = async (fn, ms) => { const t = Date.now() + ms; while (Date.now() < t) { const v = fn(); if (v) return v; await sleep(300); } return null; };
  const press = (el) => { for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) el.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' })); el.click(); };
  const esc = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
`;
const START = `(async (F, M, S, FACE) => {${HELPERS}
  const tab = await until(() => $('[data-testid=workflow-tab-standard-upscaler]'), 40000);
  if (!tab) return 'loi|Không thấy trang Topaz Web (chưa đăng nhập hoặc Topaz đổi giao diện)';
  press(tab); await sleep(900);
  const inp = await until(() => [...document.querySelectorAll('input[type=file]')].find((i) => /image/.test(i.accept || '')), 10000);
  if (!inp) return 'loi|Không thấy ô chọn ảnh của Topaz Web';
  const file = new File([Uint8Array.from(atob(F.b64), (c) => c.charCodeAt(0))], F.name, { type: F.type });
  const d = new DataTransfer(); d.items.add(file);
  inp.files = d.files; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
  const sub = await until(() => { const b = $('[data-testid=submit-button]'); return b && !b.disabled ? b : null; }, 180000);
  if (!sub) return 'loi|Topaz Web không nhận ảnh (tải ảnh lên quá 3 phút)';
  const pick = async (param, opt) => {
    const p = $('[data-testid=' + param + ']'); if (!p) return false;
    press(p);
    const o = await until(() => $('[data-testid=' + opt + ']'), 5000);
    if (o) press(o);
    await sleep(500); if ($('[data-testid=' + opt + ']')) { esc(); await sleep(300); }
    return !!o;
  };
  await pick('param-select-model', 'param-option-' + M);
  await pick('param-scale', 'param-option-' + S + 'x');
  if (FACE !== null) {
    const f = $('[data-testid=param-face-recovery]');
    if (f && /\\bon\\b/i.test(f.innerText) !== FACE) {
      press(f); await sleep(500);
      const o = $('[data-testid=param-option-' + (FACE ? 'on' : 'off') + ']'); if (o) { press(o); await sleep(400); }
      if (document.querySelector('[data-testid^=param-option-]')) esc();
    }
  }
  await sleep(400);
  const lab = ($('[data-testid=param-select-model]')?.innerText || '').trim() + ' | ' + ($('[data-testid=param-scale]')?.innerText || '').trim();
  return 'chon|' + lab;
})`;
const SUBMIT = `(async () => {${HELPERS}
  const b = $('[data-testid=submit-button]'); if (!b || b.disabled) return 'loi|Nút chạy của Topaz Web đang khoá';
  press(b); return 'ok';
})`;
const STATE = `(() => {
  const t = document.body.innerText || '';
  const m = /(\\d+)\\s+of\\s+(\\d+)\\s+enhanced/i.exec(t);
  const dl = document.querySelector('[data-testid=results-download-single]');
  return { url: location.href, done: !!m && m[1] === m[2] && m[1] !== '0', prog: m ? m[0] : '', dl: !!dl && !dl.disabled && dl.getAttribute('aria-disabled') !== 'true', fail: /failed to (enhance|process)|processing failed|out of credits|not enough credits/i.exec(t)?.[0] || '' };
})()`;
const DOWNLOAD = `(async () => {${HELPERS}
  const b = $('[data-testid=results-download-single]'); if (!b) return 'none';
  press(b); await sleep(1500);
  // Topaz có thể hỏi định dạng / xác nhận: bấm nút Download trong hộp đó
  const c = [...document.querySelectorAll('[role=dialog] button, [role=menu] [role=menuitem], [role=menu] button')].find((x) => /download|png|original/i.test(x.innerText || ''));
  if (c) { press(c); return 'dialog'; }
  return 'ok';
})`;

const MODEL_NAME = { standard: "Standard", high_fidelity: "High Fidelity", cgi: "CGI", natural: "Natural Enhance", low_resolution: "Low Resolution" };

async function run(job) {
  const t0 = Date.now();
  await report(job.id, { step: "đang tải ảnh gốc" });
  const sr = await api(`?src=${encodeURIComponent(job.id)}`);
  if (!sr.ok) return report(job.id, { error: "App không tải được ảnh gốc từ pettaito.com" });
  const type = (sr.headers.get("content-type") || "image/png").split(";")[0];
  const bytes = Buffer.from(await sr.arrayBuffer());
  const ext = type === "image/jpeg" ? "jpg" : type === "image/webp" ? "webp" : "png";
  const name = `${String(job.name || "anh").replace(/[\\/:*?"<>|]+/g, "-")}.${ext}`;

  webTools.sessionFor("topaz");
  const w = new BrowserWindow({
    show: false,
    width: 1440,
    height: 960,
    webPreferences: { partition: "persist:web-topaz", backgroundThrottling: false, spellcheck: false },
  });
  const wc = w.webContents;
  HIDDEN.add(wc.id);
  wc.setAudioMuted(true);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pt-tzw-"));
  try {
    await report(job.id, { step: "đang mở Topaz Web ẩn" });
    await w.loadURL("https://app.topazlabs.com/").catch(() => {});
    if (webTools.isLogin(wc.getURL())) return report(job.id, { error: "Topaz Web trong app ClickOn chưa đăng nhập: anh mở Topaz Web (icon trên Dock) đăng nhập 1 lần, rồi giao lại" });

    const r1 = String(await wc.executeJavaScript(`${START}(${JSON.stringify({ b64: bytes.toString("base64"), name, type })}, ${JSON.stringify(job.model)}, ${Number(job.scale)}, ${job.face === null || job.face === undefined ? "null" : !!job.face})`, true));
    if (r1.startsWith("loi|")) return report(job.id, { error: r1.slice(4) });
    // chọn sai model / scale thì dừng trước khi bấm chạy (không tốn credit Topaz Web)
    const lab = r1.slice(5);
    if (!lab.includes(MODEL_NAME[job.model]) || !new RegExp(`(^|\\D)${Number(job.scale)}x?(\\D|$)`).test(lab.split("|")[1] || ""))
      return report(job.id, { error: `Không chọn được ${MODEL_NAME[job.model]} ${job.scale}x trên Topaz Web (đang hiện: ${lab}). Chưa chạy, không tốn credit.` });
    const r2 = String(await wc.executeJavaScript(`${SUBMIT}()`, true));
    if (r2 !== "ok") return report(job.id, { error: r2.replace(/^loi\|/, "") });
    await report(job.id, { step: `Topaz Web đang upscale ${MODEL_NAME[job.model]} ${job.scale}x` });

    // chờ xong
    let st = null;
    let lastStep = Date.now();
    while (Date.now() - t0 < MAX_RUN_MS) {
      await sleep(3000);
      st = await wc.executeJavaScript(STATE, true).catch(() => null);
      if (!st) continue;
      if (st.fail) return report(job.id, { error: `Topaz Web báo: ${st.fail}` });
      if (st.done && st.dl) break;
      if (Date.now() - lastStep > 30_000) {
        lastStep = Date.now();
        await report(job.id, { step: `Topaz Web đang upscale${st.prog ? ` (${st.prog})` : ""}` });
      }
    }
    if (!st || !st.done) return report(job.id, { error: "Topaz Web chạy quá 25 phút chưa xong" });

    // tải ảnh kết quả về thư mục tạm
    const got = new Promise((resolve) => {
      const ses = session.fromPartition("persist:web-topaz");
      const on = (_e, item, from) => {
        if (!from || from.id !== wc.id) return;
        ses.removeListener("will-download", on);
        const fp = path.join(tmpDir, item.getFilename() || `topaz.${ext}`);
        item.setSavePath(fp);
        item.once("done", (_ev, state) => resolve(state === "completed" ? fp : null));
      };
      ses.on("will-download", on);
      setTimeout(() => {
        ses.removeListener("will-download", on);
        resolve(null);
      }, 10 * 60_000);
    });
    await report(job.id, { step: "đang tải ảnh kết quả" });
    await wc.executeJavaScript(`${DOWNLOAD}()`, true);
    const fp = await got;
    if (!fp) return report(job.id, { error: "Không tải được ảnh kết quả từ Topaz Web" });
    const out = fs.readFileSync(fp);
    const otype = /\.jpe?g$/i.test(fp) ? "image/jpeg" : /\.tiff?$/i.test(fp) ? "image/tiff" : "image/png";
    if (out.length > 95 * 1024 * 1024) return report(job.id, { error: `Ảnh kết quả ${Math.round(out.length / 1048576)}MB quá lớn để gửi lên: chia ô (Tách ô hàng loạt) rồi upscale từng ô` });
    await report(job.id, { step: "đang đưa ảnh lên canvas" });
    const ok = await report(job.id, {}, { bytes: out, type: otype, name: path.basename(fp) });
    if (!ok) await report(job.id, { error: "Gửi ảnh kết quả lên pettaito.com thất bại" });
  } finally {
    HIDDEN.delete(wc.id);
    if (!w.isDestroyed()) w.destroy();
    fs.rm(tmpDir, { recursive: true, force: true }, () => {});
  }
}

/* -------- Canva tách nền (canva.com/features/background-remover) chạy ẩn -------- */
// Đưa ảnh vào trang bằng INJECT có sẵn của web-tools (tự bấm "Tải ảnh lên" + chặn hộp chọn file),
// chờ Canva tách xong (hiện nút Tải xuống / Download) rồi bấm, bắt file tải về.
const CANVA_DL = `(async () => {${HELPERS}
  const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.disabled && el.getAttribute('aria-disabled') !== 'true'; };
  const btns = [...document.querySelectorAll('button, [role=button], a')].filter((el) => seen(el) && /^(tải xuống|tải về|download)(\\s|$)/i.test((el.innerText || el.getAttribute('aria-label') || '').trim()));
  const b = btns[btns.length - 1]; // nút trong hộp mới mở thường nằm sau cùng
  if (!b) return 'none';
  press(b); return 'ok';
})`;
// đưa ảnh thẳng vào ô chọn file của Canva (ưu tiên ô trong hộp thoại "Remove background" đang mở), kèm thả (drop) vào vùng kéo thả.
// 14/12: bấm nút "Upload image" làm Canva mở hộp thoại tải lên riêng, ảnh INJECT đưa vào ô cũ nên Canva đứng chờ mãi "Drop image here".
const CANVA_PUT = `(async (F) => {
  const f = new File([Uint8Array.from(atob(F.b64), (c) => c.charCodeAt(0))], F.name, { type: F.type });
  const dt = () => { const d = new DataTransfer(); d.items.add(f); return d; };
  const dlg = [...document.querySelectorAll('[role=dialog]')].pop();
  const q = (r) => [...r.querySelectorAll('input[type=file]')].filter((x) => !x.disabled && (!x.accept || /image|png|jpe?g|\\*/i.test(x.accept)));
  let ins = dlg ? q(dlg) : [];
  const inDlg = ins.length > 0;
  if (!inDlg) ins = q(document);
  let how = 'none';
  if (ins.length) {
    const x = ins[0];
    x.files = dt().files;
    x.dispatchEvent(new Event('input', { bubbles: true }));
    x.dispatchEvent(new Event('change', { bubbles: true }));
    how = (inDlg ? 'dlg' : 'page') + '-input';
  }
  if (dlg) {
    const zone = [...dlg.querySelectorAll('*')].filter((el) => /drop (an |your )?image|kéo thả|thả ảnh/i.test(el.textContent || '') && el.children.length < 8).pop();
    if (zone) {
      const d = dt();
      for (const t of ['dragenter', 'dragover', 'drop']) zone.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: d }));
      how += '+drop';
    }
  }
  return how;
})`;
// hộp thoại Canva còn đang chờ ảnh (chưa nhận ảnh)?
const CANVA_WAITING = `(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); const t = d ? d.innerText || '' : ''; return /(drop image here|upload your image|thả ảnh|tải ảnh lên)/i.test(t) && !/(removing|đang xoá|đang xóa)/i.test(t); })()`;
// chữ trên hộp thoại / trang Canva lúc kẹt (gửi kèm lỗi)
const CANVA_STATE = `(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); const t = ((d || document.body).innerText || '').replace(/\\s+/g, ' ').trim(); return location.pathname + ' | ' + t.slice(0, 260); })()`;
// Canva đòi đăng nhập mới cho tải
const CANVA_LOGIN = `(() => /(log in or sign up to continue|đăng nhập hoặc đăng ký để tiếp tục)/i.test(document.body.innerText || ''))()`;
const CANVA_ERR = `(() => { const t = document.body.innerText || ''; return /(upgrade to canva pro|nâng cấp lên canva pro|try canva pro|dùng thử canva pro)/i.exec(t)?.[0] || ''; })()`;

async function runCanva(job) {
  const t0 = Date.now();
  await report(job.id, { step: "đang tải ảnh gốc" });
  const sr = await api(`?src=${encodeURIComponent(job.id)}`);
  if (!sr.ok) return report(job.id, { error: "App không tải được ảnh gốc từ pettaito.com" });
  const type = (sr.headers.get("content-type") || "image/png").split(";")[0];
  const bytes = Buffer.from(await sr.arrayBuffer());
  const ext = type === "image/jpeg" ? "jpg" : type === "image/webp" ? "webp" : "png";
  const name = `${String(job.name || "anh").replace(/[\\/:*?"<>|]+/g, "-")}.${ext}`;
  webTools.sessionFor("canva");
  const w = new BrowserWindow({ show: false, width: 1440, height: 960, webPreferences: { partition: "persist:web-canva", backgroundThrottling: false, spellcheck: false } });
  const wc = w.webContents;
  HIDDEN.add(wc.id);
  wc.setAudioMuted(true);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pt-cva-"));
  try {
    await report(job.id, { step: "đang mở Canva ẩn" });
    await w.loadURL("https://www.canva.com/features/background-remover/").catch(() => {});
    const one = { name, type, b64: bytes.toString("base64") };
    // 1) đưa thẳng vào ô chọn file của trang (không bấm nút Upload), chờ trang có ô chọn file
    let r1 = "none";
    for (let i = 0; i < 20 && r1 === "none"; i++) {
      r1 = String(await wc.executeJavaScript(`${CANVA_PUT}(${JSON.stringify(one)})`, true).catch((e) => "loi|" + e.message));
      if (r1 === "none") await sleep(1000);
    }
    // 2) không có ô nào: cách cũ (bấm nút tải lên + chặn hộp chọn file)
    if (r1 === "none" || r1.startsWith("loi|")) r1 = String(await wc.executeJavaScript(`${webTools.INJECT}(${JSON.stringify([one])}, "")`, true).catch((e) => "loi|" + e.message));
    if (r1 === "none" || r1.startsWith("loi|")) return report(job.id, { error: `Không đưa được ảnh vào Canva Background Remover (${r1}). Có thể Canva trong app chưa đăng nhập: anh mở Canva trong AI ClickOn đăng nhập 1 lần.` });
    // 3) Canva mở hộp thoại tải lên mà vẫn chờ ảnh: đưa ảnh vào ô / vùng thả trong hộp thoại
    for (let i = 0; i < 4; i++) {
      await sleep(2500);
      if (!(await wc.executeJavaScript(CANVA_WAITING, true).catch(() => false))) break;
      await wc.executeJavaScript(`${CANVA_PUT}(${JSON.stringify(one)})`, true).catch(() => "");
    }
    await report(job.id, { step: "Canva đang tách nền" });
    const got = new Promise((resolve) => {
      const ses = session.fromPartition("persist:web-canva");
      const on = (_e, item, from) => {
        if (!from || from.id !== wc.id) return;
        ses.removeListener("will-download", on);
        const fp = path.join(tmpDir, item.getFilename() || "canva.png");
        item.setSavePath(fp);
        item.once("done", (_ev, state) => resolve(state === "completed" ? fp : null));
      };
      ses.on("will-download", on);
      setTimeout(() => {
        ses.removeListener("will-download", on);
        resolve(null);
      }, 6 * 60_000);
    });
    let fp = null;
    let clicks = 0;
    const race = got.then((v) => (fp = v || "x"));
    while (!fp && Date.now() - t0 < 6 * 60_000) {
      await sleep(3000);
      const pro = await wc.executeJavaScript(CANVA_ERR, true).catch(() => "");
      if (pro) return report(job.id, { error: `Canva đòi gói trả phí: "${pro}"` });
      // Canva tách nền xong nhưng đòi đăng nhập mới cho tải (14/12): báo ngay, không chờ hết 6 phút
      if (await wc.executeJavaScript(CANVA_LOGIN, true).catch(() => false))
        return report(job.id, { error: "Canva ẩn chưa có đăng nhập Canva nên không cho tải ảnh tách nền. Anh mở AI ClickOn (app tự chép đăng nhập Canva sang Canva ẩn), nếu Canva trong AI ClickOn cũng chưa đăng nhập thì đăng nhập 1 lần, rồi bấm ↻ Gọi lại." });
      if (clicks < 4) {
        const r = await wc.executeJavaScript(`${CANVA_DL}()`, true).catch(() => "none");
        if (r === "ok") {
          clicks++;
          await Promise.race([race, sleep(5000)]);
        }
      }
    }
    if (!fp || fp === "x") {
      // ghi lại Canva đang hiện gì để biết vì sao kẹt (14/12: kẹt cả ảnh nhỏ, không thấy được cửa sổ ẩn)
      const seenTxt = String(await wc.executeJavaScript(CANVA_STATE, true).catch((e) => "không đọc được trang: " + e.message));
      return report(job.id, { error: `Canva chưa cho tải ảnh tách nền sau 6 phút (bấm Tải xuống ${clicks} lần). Canva đang hiện: ${seenTxt}`.slice(0, 390) });
    }
    const out = fs.readFileSync(fp);
    await report(job.id, { step: "đang đưa ảnh lên canvas" });
    const ok = await report(job.id, {}, { bytes: out, type: /\.jpe?g$/i.test(fp) ? "image/jpeg" : "image/png", name: path.basename(fp) });
    if (!ok) await report(job.id, { error: "Gửi ảnh tách nền lên pettaito.com thất bại" });
  } finally {
    HIDDEN.delete(wc.id);
    if (!w.isDestroyed()) w.destroy();
    fs.rm(tmpDir, { recursive: true, force: true }, () => {});
  }
}

/** bật vòng hỏi việc (gọi 1 lần, sau khi app đã sẵn sàng + có đăng nhập pettaito.com) */
function start(wt) {
  if (started) return;
  started = true;
  webTools = wt;
  app.on("before-quit", () => clearTimeout(timer));
  schedule(5000);
}

module.exports = { start };
