// Topaz Web + Canva tách nền chạy ẨN (anh Nam 13/12): Claude / Văn Phòng xếp việc upscale trên pettaito.com,
// app này hỏi việc mỗi ~10 giây, mở app.topazlabs.com trong cửa sổ KHÔNG hiện (không đụng màn hình, chuột của anh),
// tự bấm Creative Upscaler (Bloom 2 + độ sáng tạo, 18/12) hoặc Standard Upscaler + model + scale, chờ xong, tải ảnh rồi gửi lên -> ảnh thành node mới trên canvas AI ClickOn.
// Dùng gói Topaz Web anh đã đăng nhập trong app (ngăn persist:web-topaz), không tốn credit Topaz API.
// Chạy ở nơi giữ đăng nhập Topaz: app con "Topaz Web" trên Mac (chạy nền, không icon Dock), các máy khác thì app chính.
const { BrowserWindow, session, app, nativeImage } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");
const HIDDEN = require("./hidden-wc");
const evoto = require("./evoto");
const variant = require("./variant.json");

const TEN = variant.hubName || variant.name; // PetTaiTo / ClickOn, để ghi vào câu báo lỗi

const SITE = "https://pettaito.com";
const API = `${SITE}/api/aiclickon/topaz-web`;
const IDLE_MS = 10_000;
const MAX_RUN_MS = 25 * 60_000;
const TREO_MS = 3 * 60_000; // trang Topaz không trả lời lâu vậy = treo
let webTools = null;
let timer = null;
let busy = false;
let started = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** chờ có hạn: quá giờ thì coi như hỏng. 27/12 việc upscale đứng im 17 phút tới khi mở lại app: 1 lệnh không bao giờ trả lời
 *  là cả hàng việc đứng theo */
const coHan = (p, ms, ten) => {
  let t;
  return Promise.race([p, new Promise((_, no) => (t = setTimeout(() => no(new Error(`${ten} quá ${Math.round(ms / 1000)} giây không trả lời`)), ms)))]).finally(() => clearTimeout(t));
};
const JS_MS = 7 * 60_000; // lâu nhất là đưa ảnh vào Topaz (tự chờ tối đa ~5,5 phút)
/** mọi lệnh chạy trong cửa sổ ẩn đều có hạn; trang bị sập thì trả lỗi ngay */
function canhCuaSo(wc) {
  const goc = wc.executeJavaScript.bind(wc);
  let sap = null;
  const chet = new Promise((_, no) => (sap = no));
  chet.catch(() => {});
  wc.once("render-process-gone", (_e, d) => sap(new Error(`cửa sổ ẩn bị sập (${(d && d.reason) || "?"})`)));
  wc.executeJavaScript = (code, user, ms) => coHan(Promise.race([goc(code, user), chet]), ms || JS_MS, "Cửa sổ ẩn");
}
const lenh = (dbg, ten, a) => coHan(dbg.sendCommand(ten, a), 15_000, "Cú bấm");
const taiTrang = (w, url) => coHan(w.loadURL(url), 60_000, "Trang web").catch(() => {});
// hỏi máy chủ cũng có hạn: gửi ảnh 15 phút, còn lại 3 phút
const api = (q, { lau, ...opt } = {}) =>
  session.fromPartition("persist:pettaito").fetch(API + (q || ""), { cache: "no-store", credentials: "include", signal: AbortSignal.timeout((lau ? 15 : 3) * 60_000), ...opt });

async function report(id, fields, file) {
  const fd = new FormData();
  fd.set("id", id);
  for (const [k, v] of Object.entries(fields || {})) fd.set(k, String(v));
  if (file) fd.set("file", new Blob([file.bytes], { type: file.type }), file.name);
  try {
    const r = await api("", { method: "POST", body: fd, lau: !!file });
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
// cato = cắt ô ảnh quá 100 triệu điểm ảnh ngay trên Mac (máy chủ Cloudflare không đọc nổi ảnh cỡ đó), 1 việc một lúc
const SLOTS = { canva: 3, topaz: 1, evoto: 1, cato: 1 };
const running = { canva: 0, topaz: 0, evoto: 0, cato: 0 };
const NAME = { canva: "Canva", evoto: "Evoto", topaz: "Topaz Web", cato: "cắt ô" };

function freeTools() {
  const all = ["topaz", "canva", "cato"].concat(evoto.available() ? ["evoto"] : []);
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
      const tools = (free.includes("canva") ? free : free.concat(["canva"])).concat(free.includes("topaz") ? ["bloom", "wf"] : []);
      const r = await api(`?claim=1&tools=${tools.join(",")}${free.includes("canva") ? "" : "&full=canva"}`);
      if (r.status === 401) next = 60_000; // chưa đăng nhập pettaito.com -> hỏi thưa
      else if (r.ok) {
        const { job } = await r.json();
        if (job && job.id) {
          const tool = job.tool === "canva" || job.tool === "evoto" || job.tool === "cato" ? job.tool : "topaz";
          running[tool]++;
          // ô của ảnh lớn ("<tên>-o1", "-o2"…): nhận luôn các ô cùng ảnh, cùng cài đặt để gửi Topaz 1 lượt
          const lo = [job];
          const sau = [];
          if (tool === "topaz" && O_RE.test(job.name || "")) {
            for (let i = 0; i < LO_MAX - 1; i++) {
              const r2 = await api(`?claim=1&tools=topaz,canva,bloom,wf&full=canva`).catch(() => null);
              const j2 = r2 && r2.ok ? (await r2.json().catch(() => ({}))).job : null;
              if (!j2 || !j2.id) break;
              if (cungLo(job, j2)) lo.push(j2);
              else {
                sau.push(j2); // việc khác lỡ nhận: chạy ngay sau lô này
                break;
              }
            }
          }
          (async () => {
            try {
              await (tool === "cato" ? runCat(job) : tool === "canva" ? runCanva(job) : tool === "evoto" ? evoto.run(job, api, report) : lo.length > 1 ? runLo(lo) : run(job));
            } catch (e) {
              for (const j of lo) await report(j.id, { error: `App ${TEN} lỗi khi chạy ${NAME[tool]}: ${e && e.message ? e.message : e}` });
            }
            for (const j of sau) {
              try {
                await (j.tool === "evoto" ? evoto.run(j, api, report) : j.tool === "canva" ? runCanva(j) : run(j));
              } catch (e) {
                await report(j.id, { error: `App ${TEN} lỗi: ${e && e.message ? e.message : e}` });
              }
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
// 18/12: menu chọn model / scale của Topaz Web CHỈ mở khi có cú bấm thật (sự kiện isTrusted), nên bấm giả bằng JS
// không mở được -> lỗi "Không chọn được High Fidelity 2x (đang hiện Standard | 1)". Giờ: mở menu bằng cú bấm thật
// (Chrome DevTools Protocol, chạy được cả trong cửa sổ ẩn, không đụng chuột thật của anh), rồi chọn mục trong menu bằng JS.
// Mã nút (data-testid) soi trên app.topazlabs.com ngày 18/12:
//  tab: workflow-tab-creative-upscaler / workflow-tab-standard-upscaler
//  Creative: param-creative-model (option standard=Bloom, bloom_2, realism, redefine, precision), param-scale (1x 2x 4x 6x),
//            param-creativity-strength (subtle low medium high max), param-outputs (1–4), param-color-preservation, param-face-recovery
//  Standard: param-select-model (standard high_fidelity cgi natural low_resolution), param-scale (1x…8x), param-face-recovery
const UPLOAD = `(async (F) => {${HELPERS}
  const inp = await until(() => [...document.querySelectorAll('input[type=file]')].find((i) => /image/.test(i.accept || '')), 10000);
  if (!inp) return 'loi|Không thấy ô chọn ảnh của Topaz Web';
  const d = new DataTransfer();
  for (const f of Array.isArray(F) ? F : [F]) d.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
  inp.files = d.files; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
  const sub = await until(() => { const b = $('[data-testid=submit-button]'); return b && !b.disabled ? b : null; }, 180000);
  if (!sub) return 'loi|Topaz Web không nhận ảnh (tải ảnh lên quá 3 phút)';
  // nhiều ảnh: chờ thêm cho Topaz nhận đủ rồi soát lại nút chạy
  if (d.files.length > 1) { await sleep(4000); if (!(await until(() => { const b = $('[data-testid=submit-button]'); return b && !b.disabled ? b : null; }, 120000))) return 'loi|Topaz Web không nhận đủ ảnh'; }
  return 'ok';
})`;
// toạ độ giữa 1 nút (để bấm thật); null nếu không thấy / bị ẩn
const RECT = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'center', inline: 'center' }); const r = e.getBoundingClientRect(); if (!r.width || !r.height) return null; return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`;
// các ô cài đặt ĐANG CÓ trên trang (thanh dưới): { mã ô: chữ }. Mỗi model Topaz hiện một bộ ô khác nhau.
// Ô kiểu công tắc không có chữ thì đọc trạng thái bật / tắt thành Yes / No; không đọc được thì để ""
const LABELS = `(() => {
  const o = {};
  for (const e of document.querySelectorAll('[data-testid^=param-]')) {
    const id = e.dataset.testid;
    if (/^param-(option|popup)/.test(id)) continue;
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    let t = (e.innerText || '').trim();
    if (!t) {
      const k = e.matches('[aria-checked],[aria-pressed],[role=switch]') ? e : e.querySelector('[aria-checked],[aria-pressed],[role=switch],input[type=checkbox]');
      const v = k && (k.getAttribute('aria-checked') || k.getAttribute('aria-pressed') || (k.type === 'checkbox' ? String(k.checked) : { checked: 'true', on: 'true', unchecked: 'false', off: 'false' }[k.dataset.state]));
      if (v === 'true') t = 'Yes';
      if (v === 'false') t = 'No';
    }
    o[id] = t;
  }
  return o;
})()`;
// menu đang mở có mục này không -> bấm (bấm JS được khi menu đã mở)
const PICK = `(async (ids) => {${HELPERS}
  for (const id of ids) { const o = $('[data-testid=param-option-' + id + ']'); if (o) { press(o); await sleep(500); return 'ok|' + id; } }
  return 'none|' + [...document.querySelectorAll('[data-testid^=param-option-]')].map((x) => x.dataset.testid.slice(13)).join(',');
})`;
const SUBMIT = `(async () => {${HELPERS}
  const b = $('[data-testid=submit-button]'); if (!b || b.disabled) return 'loi|Nút chạy của Topaz Web đang khoá';
  press(b); await sleep(1500);
  // Topaz còn đang tính credit thì hỏi "Proceed without final credit estimates": gói tháng không trừ credit, bấm Submit anyway
  const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const go = [...document.querySelectorAll('[data-testid=modal-confirm-button]')].find((x) => seen(x) && /submit anyway/i.test(x.innerText || ''));
  if (go) { press(go); return 'ok|anyway'; }
  return 'ok';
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

// 18/12 (anh Nam: "anh cần làm nhanh, nhanh như cách a làm thủ công"): các ô của 1 ảnh lớn gửi Topaz CÙNG 1 LƯỢT
// (Topaz chạy song song), lấy kết quả từng ô qua sổ việc của Topaz (/api/transactions/feed: file_name "<tên ô>-bloom-2.png" + output_file_id)
const FEED = `(async (names, since) => {
  const f = await fetch('/api/transactions/feed', { cache: 'no-store' }).then((r) => r.json());
  const out = {};
  (function walk(o) {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== 'object') return;
    if (typeof o.file_name === 'string' && (!o.created_at || Date.parse(o.created_at) >= since))
      for (const n of names) if (o.file_name.startsWith(n + '-')) {
        const cur = out[n];
        const st = String(o.status || '');
        if (!cur || (o.output_file_id && !cur.id)) out[n] = { st, id: o.output_file_id || null, fn: o.file_name };
      }
    Object.values(o).forEach(walk);
  })(f);
  return out;
})`;
// 26/12 (anh Nam "qa lâu"): mạng gửi lên chậm thì mỗi ô PNG ~18MB mất 4–5 phút. Nén ô trước khi gửi, kiểu = 'webp' (không mất
// điểm ảnh nào, nhẹ hơn ~30%) hoặc 'jpeg' chất lượng 100 (lệch tối đa vài mức / 255, nhẹ bằng nửa, chỉ dùng khi mạng rất chậm).
// Ô có trong suốt, 16 bit hoặc hệ màu khác sRGB thì giữ nguyên file của Topaz; nén hỏng hay không nhẹ hơn cũng giữ nguyên.
const NEN = `async (b, kieu) => {
  try {
    const h = new Uint8Array(await b.slice(0, 4096).arrayBuffer());
    if (h[0] !== 0x89 || h[1] !== 0x50 || h[24] !== 8 || (h[25] !== 2 && h[25] !== 6)) return b;
    const t = new TextDecoder('latin1').decode(h);
    const icc = t.indexOf('iCCP');
    if (t.includes('tRNS') || (icc > 0 && !/^sRGB/i.test(t.slice(icc + 4)))) return b;
    const im = await createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = new OffscreenCanvas(im.width, im.height);
    const x = c.getContext('2d');
    x.drawImage(im, 0, 0);
    im.close();
    if (h[25] === 6)
      for (let y = 0; y < c.height; y += 512) {
        const d = x.getImageData(0, y, c.width, Math.min(512, c.height - y)).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) return b;
      }
    const type = 'image/' + kieu;
    const o = await c.convertToBlob({ type, quality: 1 });
    return o.type === type && o.size < b.size * 0.95 ? o : b;
  } catch { return b; }
}`;
const GET_OUT = `(async (id, fn, kieu) => {
  const g = await fetch('/api/files/' + id, { cache: 'no-store' }).then((r) => (r.ok ? r.blob() : null));
  if (!g || !g.size) return 'loi';
  const b = await (${NEN})(g, kieu);
  if (b !== g) fn = fn.replace(/\\.\\w+$/, '') + (kieu === 'jpeg' ? '.jpg' : '.webp');
  const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = fn; document.body.appendChild(a); a.click(); a.remove();
  return 'ok|' + b.size;
})`;

const MODEL_NAME = { standard: "Standard", high_fidelity: "High Fidelity", cgi: "CGI", natural: "Natural Enhance", low_resolution: "Low Resolution", bloom_2: "Bloom 2", precision: "Precision", redefine: "Redefine", realism: "Realism", bloom: "Bloom" };
const CREATIVE = new Set(["bloom_2", "precision", "redefine", "realism", "bloom"]);
// mã mục trong menu Creative Model của Topaz (Bloom đời đầu tên mã là "standard")
const CREATIVE_OPT = { bloom_2: "bloom_2", precision: "precision", redefine: "redefine", realism: "realism", bloom: "standard" };
const STRENGTH_NAME = { subtle: "Subtle", low: "Low", medium: "Medium", high: "High", max: "Max" };

/** bấm thật (isTrusted) vào giữa 1 phần tử, qua Chrome DevTools Protocol; cửa sổ ẩn vẫn nhận, chuột thật không bị đụng */
async function realClick(wc, sel) {
  const p = await wc.executeJavaScript(RECT(sel), true).catch(() => null);
  if (!p) return false;
  const dbg = wc.debugger;
  try {
    if (!dbg.isAttached()) dbg.attach("1.3");
    const ev = { x: Math.round(p.x), y: Math.round(p.y), button: "left", clickCount: 1, pointerType: "mouse" };
    await lenh(dbg, "Input.dispatchMouseEvent", { type: "mouseMoved", x: ev.x, y: ev.y });
    await sleep(120);
    await lenh(dbg, "Input.dispatchMouseEvent", { ...ev, type: "mousePressed" });
    await sleep(60);
    await lenh(dbg, "Input.dispatchMouseEvent", { ...ev, type: "mouseReleased" });
  } catch {
    // dự phòng: sự kiện chuột của Electron (cũng là sự kiện thật với trang)
    wc.sendInputEvent({ type: "mouseMove", x: Math.round(p.x), y: Math.round(p.y) });
    wc.sendInputEvent({ type: "mouseDown", x: Math.round(p.x), y: Math.round(p.y), button: "left", clickCount: 1 });
    wc.sendInputEvent({ type: "mouseUp", x: Math.round(p.x), y: Math.round(p.y), button: "left", clickCount: 1 });
  }
  await sleep(700);
  return true;
}

/**
 * Đặt 1 ô cài đặt: mở menu bằng cú bấm thật rồi chọn mục; thử tối đa 3 lần.
 * Trả { co, ok, lab, opts }: co = model này có ô đó không, lab = chữ đang hiện, opts = các mục Topaz cho chọn.
 * Không có ô, hoặc ô không đọc được đang bật hay tắt thì không bấm mò, để nguyên mặc định của Topaz.
 */
async function pickParam(wc, param, ids, want) {
  const ok = (t) => (want instanceof RegExp ? want.test(t) : t === want);
  const doc = () => wc.executeJavaScript(LABELS, true).catch(() => ({}));
  let opts = [];
  for (let i = 0; ; i++) {
    const o = await doc();
    if (!(param in o)) return { co: false, ok: false, lab: "", opts };
    const lab = o[param];
    if (ok(lab)) return { co: true, ok: true, lab, opts };
    if (!lab || i >= 3) return { co: true, ok: false, lab, opts };
    if (!(await realClick(wc, `[data-testid=${param}]`))) return { co: true, ok: false, lab, opts };
    const r = String(await wc.executeJavaScript(`${PICK}(${JSON.stringify(ids)})`, true).catch(() => ""));
    if (r.startsWith("none|") && r.length > 5) opts = r.slice(5).split(",");
    await sleep(400);
    // đóng menu còn mở (bấm thật ra chỗ trống phía trên)
    if (await wc.executeJavaScript(`!!document.querySelector('[data-testid=param-popup]')`, true).catch(() => false)) {
      await wc.executeJavaScript(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`, true).catch(() => {});
      await sleep(300);
    }
  }
}

/* -------- workflow khác Upscaler (anh Nam 19/12: Unblur, Denoise, Sharpen, Photo Restoration…) --------
 * Topaz Web: các workflow hay dùng hiện thành tab (data-testid workflow-tab-…), còn lại nằm trong nút "More +"
 * -> ô "Find a different workflow…" -> danh sách (tên + mô tả). Chọn theo TÊN, để cài đặt mặc định của Topaz. */
const WF_FIND = `((name, slug) => {
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const low = String(name).toLowerCase();
  const first = (e) => ((e.innerText || '').split('\\n')[0] || '').trim().toLowerCase();
  document.querySelectorAll('[data-pt]').forEach((e) => e.removeAttribute('data-pt'));
  const tabs = [...document.querySelectorAll('[data-testid^=workflow-tab-]')].filter(seen);
  const t = tabs.find((e) => e.dataset.testid === 'workflow-tab-' + slug || first(e) === low);
  const isOn = (e) => e.getAttribute('aria-selected') === 'true' || e.dataset.state === 'active' || e.getAttribute('aria-pressed') === 'true' || e.dataset.selected === 'true' || !!e.getAttribute('aria-current') || /(^|\\s|-)(active|selected)(\\s|$)/i.test(e.className || '');
  if (t) t.setAttribute('data-pt', 'wf-tab');
  return { tab: !!t, on: !!t && isOn(t), tabs: tabs.map((e) => (e.innerText || '').trim().split('\\n')[0]) };
})`;
const WF_MORE = `(() => {
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const b = [...document.querySelectorAll('button, [role=button], [role=tab]')].filter(seen).find((e) => /^more\\b/i.test((e.innerText || '').trim()));
  if (!b) return false;
  b.setAttribute('data-pt', 'wf-more');
  return true;
})()`;
const WF_SEARCH = `(() => {
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const i = [...document.querySelectorAll('input')].filter(seen).find((e) => /workflow/i.test(e.placeholder || ''));
  if (!i) return false;
  i.setAttribute('data-pt', 'wf-search');
  return true;
})()`;
const WF_ITEM = `((name) => {
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 110; };
  const low = String(name).toLowerCase();
  let best = null, area = 0;
  for (const e of document.querySelectorAll('div, li, button, a, [role=option], [role=menuitem]')) {
    const tx = (e.innerText || '').trim();
    if (!tx || tx.length > 140 || !seen(e)) continue;
    if ((tx.split('\\n')[0] || '').trim().toLowerCase() !== low) continue;
    const r = e.getBoundingClientRect();
    if (r.width * r.height > area) { area = r.width * r.height; best = e; }
  }
  if (!best) return [...document.querySelectorAll('[role=option], [role=menuitem], li')].filter(seen).map((e) => (e.innerText || '').trim().split('\\n')[0]).slice(0, 15).join(', ') || 'none';
  document.querySelectorAll('[data-pt=wf-item]').forEach((e) => e.removeAttribute('data-pt'));
  best.setAttribute('data-pt', 'wf-item');
  return 'ok';
})`;

/** gõ chữ như bàn phím thật (CDP Input.insertText); không được thì đặt giá trị bằng JS */
async function realType(wc, sel, text) {
  try {
    const dbg = wc.debugger;
    if (!dbg.isAttached()) dbg.attach("1.3");
    await lenh(dbg, "Input.insertText", { text });
  } catch {
    await wc
      .executeJavaScript(
        `(() => { const i = document.querySelector(${JSON.stringify(sel)}); if (!i) return; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        true,
      )
      .catch(() => {});
  }
  await sleep(900);
}

/** chọn 1 workflow theo tên: tab có sẵn thì bấm tab, không thì More -> tìm -> chọn. Trả { ok, lab } */
async function chonWorkflow(wc, name, slug, thu = 3) {
  const find = () => wc.executeJavaScript(`${WF_FIND}(${JSON.stringify(name)}, ${JSON.stringify(String(slug || "").replace(/_/g, "-"))})`, true).catch(() => ({ tab: false, tabs: [] }));
  for (let i = 0; i < thu; i++) {
    let f = await find();
    if (f.tab) {
      await realClick(wc, "[data-pt=wf-tab]");
      await sleep(800);
      f = await find();
      if (f.tab) return { ok: true, lab: f.tabs.join(" | ") };
    }
    if (!(await wc.executeJavaScript(WF_MORE, true).catch(() => false))) return { ok: false, lab: `không thấy nút More (tab đang có: ${f.tabs.join(", ")})` };
    await realClick(wc, "[data-pt=wf-more]");
    await sleep(900);
    if (await wc.executeJavaScript(WF_SEARCH, true).catch(() => false)) {
      await realClick(wc, "[data-pt=wf-search]");
      await realType(wc, "[data-pt=wf-search]", name);
    }
    const it = String(await wc.executeJavaScript(`${WF_ITEM}(${JSON.stringify(name)})`, true).catch(() => "none"));
    if (it !== "ok") {
      await wc.executeJavaScript(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`, true).catch(() => {});
      if (i === thu - 1) return { ok: false, lab: `không thấy workflow "${name}" trong More (thấy: ${it})` };
      await sleep(800);
      continue;
    }
    await realClick(wc, "[data-pt=wf-item]");
    await sleep(1500);
    f = await find();
    if (f.tab) return { ok: true, lab: f.tabs.join(" | ") };
  }
  const f = await find();
  return { ok: false, lab: `tab đang có: ${f.tabs.join(", ")}` };
}

/**
 * Mở đúng tab Upscaler và BIẾT CHẮC đã sang tab đó. 28/12: bấm tab một lần rồi đi tiếp, tab không đổi nên trang vẫn ở
 * Upscaler khác, không có ô Model của Bloom 2 → hỏng cả tấm. dung(ô đang hiện) = đã đúng tab chưa.
 * Tab không nằm sẵn trên trang (Topaz đẩy vào "More") thì tìm trong More.
 */
async function moTab(wc, { ten, slug, dung }, lan, ms) {
  const co = async () => dung(await wc.executeJavaScript(LABELS, true).catch(() => ({})));
  const cho = async (t) => {
    for (const h = Date.now() + t; Date.now() < h; await sleep(500)) if (await co()) return true;
    return co();
  };
  if (await co()) return true;
  for (let i = 0; i < lan; i++) {
    // không có tab sẵn, trong More cũng không có: tài khoản này không có workflow đó, thôi luôn để thử cách khác
    if (!(await realClick(wc, `[data-testid=workflow-tab-${slug}]`)) && !(await chonWorkflow(wc, ten, slug, 1)).ok) return false;
    if (await cho(ms)) return true;
  }
  return false;
}
/**
 * Các cách mở đúng model, theo thứ tự nên thử. Topaz có 2 workflow cùng chạy được Bloom 2, tài khoản hiện cái này, tài khoản hiện cái kia
 * (28/12, máy bé Mười: chỉ có tab wonder, image-hdr, standard-upscaler, bloom-2, denoise-max):
 *  - "Creative Upscaler": chọn model trong ô Creative Model
 *  - "Bloom 2" riêng một tab: mở tab là đã đúng model, có thể không còn ô Creative Model
 */
async function cachMo(wc, job) {
  if (!CREATIVE.has(job.model)) return [{ ten: "Standard Upscaler", slug: "standard-upscaler", dung: (L) => "param-select-model" in L }];
  const name = MODEL_NAME[job.model];
  const chung = { ten: "Creative Upscaler", slug: "creative-upscaler", dung: (L) => "param-creative-model" in L };
  // ô Model của Standard Upscaler còn hiện (mà không phải đúng model này) = chưa rời tab cũ
  const dung = (L) => (!("param-select-model" in L) || L["param-select-model"] === name) && ["param-creative-model", "param-scale", "param-creativity-strength"].some((o) => o in L);
  const rieng = { ten: name, slug: job.model.replace(/_/g, "-"), rieng: true, dung };
  const coTab = (c) => wc.executeJavaScript(`!!document.querySelector('[data-testid=workflow-tab-${c.slug}]')`, true).catch(() => false);
  return !(await coTab(chung)) && (await coTab(rieng)) ? [rieng, chung] : [chung, rieng];
}
/** trang đang có gì, để câu báo lỗi nói rõ vì sao */
const TRANG = `(() => {
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const l = (s, n) => [...document.querySelectorAll(s)].filter(seen).map((e) => e.dataset.testid.slice(n)).filter((x) => !/^(option|popup)/.test(x)).slice(0, 12).join(', ') || 'không có';
  return 'tab: ' + l('[data-testid^=workflow-tab-]', 13) + '; ô: ' + l('[data-testid^=param-]', 6);
})()`;

/** chọn đủ cài đặt; trả { ok, lab } (lab = chữ trên các chip, để báo lỗi rõ) */
async function setupTopaz(wc, job) {
  if (job.workflow) {
    const name = job.workflowName || job.workflow;
    const c = await chonWorkflow(wc, name, job.workflow);
    if (!c.ok) return { ok: false, lab: c.lab, name };
    await sleep(600);
    const r = String(await wc.executeJavaScript(`${UPLOAD}(${JSON.stringify(job.__files || job.__file)})`, true));
    if (r.startsWith("loi|")) return { err: r.slice(4) };
    return { ok: true, lab: c.lab, name };
  }
  const creative = CREATIVE.has(job.model);
  const cach = await cachMo(wc, job);
  let tab = cach[0];
  const S = Number(job.scale);
  // chọn tab trước khi đưa ảnh vào (đổi tab sau có thể làm mất ảnh)
  if (!(await moTab(wc, tab, 2, 2500)) && cach[1] && (await moTab(wc, cach[1], 1, 2500))) tab = cach[1];
  const dua = async () => String(await wc.executeJavaScript(`${UPLOAD}(${JSON.stringify(job.__files || job.__file)})`, true));
  let r = await dua();
  if (r.startsWith("loi|")) return { err: r.slice(4) };
  // có trang chỉ hiện ô cài đặt sau khi nhận ảnh: soát lại, còn sai tab thì đổi tab rồi đưa ảnh vào lại
  if (!(await moTab(wc, tab, 0, 0)) && (await sleep(2500), !(await moTab(wc, tab, 0, 0)))) {
    let duoc = false;
    for (const c of cach) {
      duoc = await moTab(wc, c, 2, 5000);
      if (!duoc) continue;
      tab = c;
      break;
    }
    if (!duoc)
      return { ok: false, mo: true, lab: `không mở được ${cach.map((c) => c.ten).join(" / ")}; ${await wc.executeJavaScript(TRANG, true).catch(() => "?")}`, name: MODEL_NAME[job.model] };
    if (await wc.executeJavaScript(`(() => { const b = document.querySelector('[data-testid=submit-button]'); return !b || b.disabled; })()`, true).catch(() => true)) {
      r = await dua();
      if (r.startsWith("loi|")) return { err: r.slice(4) };
    }
  }
  const YES = /^(yes|on)$/i;
  const NO = /^(no|off)$/i;
  const yn = (v) => (v ? [["yes", "on", "true"], YES] : [["no", "off", "false"], NO]);
  const st = job.creativity || "subtle";
  // Anh Nam 26/12: "sao cứng nhắc vậy" — Precision không có ô Color mà app vẫn đòi Color = Yes nên dừng.
  // Giờ chọn model trước, rồi chỉ đặt những ô model đó CÓ trên trang:
  //  - phai: sai là ra ảnh khác hẳn (model, scale; độ sáng tạo và số ảnh nếu có ô) -> dừng trước khi chạy
  //  - còn lại (Color, Face): có thì đặt, không có / không đặt được thì để mặc định của Topaz và ghi chú lại
  const ds = creative
    ? [
        { o: "param-creative-model", ten: "Model", ids: [CREATIVE_OPT[job.model]], v: MODEL_NAME[job.model], phai: true, canCo: !tab.rieng },
        { o: "param-scale", ten: "Scale", ids: [`${S}x`], v: new RegExp(`^${S}x?$`), phai: true, canCo: true },
        { o: "param-creativity-strength", ten: "Độ sáng tạo", ids: [st], v: STRENGTH_NAME[st], phai: true },
        { o: "param-outputs", ten: "Số ảnh", ids: ["1"], v: "1", phai: true },
        { o: "param-color-preservation", ten: "Color", ids: yn(job.color !== false)[0], v: yn(job.color !== false)[1] },
        { o: "param-face-recovery", ten: "Face Recovery", ids: yn(job.face === true)[0], v: yn(job.face === true)[1] },
      ]
    : [
        { o: "param-select-model", ten: "Model", ids: [job.model], v: MODEL_NAME[job.model], phai: true, canCo: true },
        { o: "param-scale", ten: "Scale", ids: [`${S}x`], v: new RegExp(`^${S}x?$`), phai: true, canCo: true },
        ...(job.face === null || job.face === undefined ? [] : [{ o: "param-face-recovery", ten: "Face Recovery", ids: yn(job.face)[0], v: yn(job.face)[1] }]),
      ];
  const lab = [];
  const ghi = [];
  const sai = [];
  const thieu = [];
  for (const d of ds) {
    const r1 = await pickParam(wc, d.o, d.ids, d.v);
    lab.push(`${d.ten}: ${r1.co ? r1.lab || "?" : "không có"}`);
    if (r1.ok) continue;
    if (d.canCo || (d.phai && r1.co)) sai.push(`${d.ten}${r1.opts.length ? ` (Topaz chỉ có: ${r1.opts.join(", ")})` : ""}`);
    else if (r1.co) ghi.push(`${d.ten} để mặc định của Topaz${r1.lab ? ` (${r1.lab})` : ""}`);
    else thieu.push(d.ten);
  }
  if (thieu.length) ghi.unshift(`model này không có ô ${thieu.join(", ")} nên bỏ qua`);
  const name = creative ? `${MODEL_NAME[job.model]} ${STRENGTH_NAME[st]} ${S}x` : `${MODEL_NAME[job.model]} ${S}x`;
  return { ok: !sai.length, lab: `${sai.length ? `sai ô ${sai.join(", ")}; ` : ""}${lab.join(" | ")}`, name, ghi: ghi.join("; ") };
}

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
  canhCuaSo(wc);
  wc.setAudioMuted(true);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pt-tzw-"));
  try {
    await report(job.id, { step: "đang mở Topaz Web ẩn" });
    await taiTrang(w, "https://app.topazlabs.com/");
    if (webTools.isLogin(wc.getURL())) return report(job.id, { error: `Topaz Web trong app ${TEN} chưa đăng nhập: anh mở Topaz Web đăng nhập 1 lần, rồi giao lại` });

    // chờ trang Topaz hiện xong rồi mới bấm
    for (let i = 0; i < 40; i++) {
      if (await wc.executeJavaScript(`!!document.querySelector('[data-testid^=workflow-tab-]')`, true).catch(() => false)) break;
      await sleep(1000);
    }
    job.__file = { b64: bytes.toString("base64"), name, type };
    let set = await setupTopaz(wc, job);
    if (!set.err && !set.ok) {
      // trang tải dở hay hiện thiếu ô: mở lại trang sạch rồi chọn lại 1 lần trước khi báo lỗi (chưa bấm chạy nên không tốn gì)
      await report(job.id, { step: "Topaz Web hiện thiếu ô, đang mở lại trang" });
      await taiTrang(w, "https://app.topazlabs.com/");
      for (let i = 0; i < 40 && !(await wc.executeJavaScript(`!!document.querySelector('[data-testid^=workflow-tab-]')`, true).catch(() => false)); i++) await sleep(1000);
      set = await setupTopaz(wc, job);
    }
    delete job.__file;
    if (set.err) return report(job.id, { error: set.err });
    // chọn sai cài đặt thì dừng trước khi bấm chạy (không tốn credit Topaz Web)
    if (!set.ok) return report(job.id, { error: `Không chọn được ${set.name} trên Topaz Web (đang hiện: ${set.lab}). Chưa chạy, không tốn credit.` });
    const r2 = String(await wc.executeJavaScript(`${SUBMIT}()`, true));
    if (!r2.startsWith("ok")) return report(job.id, { error: r2.replace(/^loi\|/, "") });
    await report(job.id, { step: `Topaz Web đang chạy ${set.name}` });
    job.__name = set.name;
    if (set.ghi) await report(job.id, { step: `Topaz Web đang chạy ${set.name}`, ghi: set.ghi });


    // chờ xong
    let st = null;
    let lastStep = Date.now();
    let nghe = Date.now();
    while (Date.now() - t0 < MAX_RUN_MS) {
      await sleep(3000);
      st = await wc.executeJavaScript(STATE, true, 45_000).catch(() => null);
      if (!st) {
        if (Date.now() - nghe > TREO_MS) return report(job.id, { error: "Cửa sổ Topaz Web chạy ẩn bị treo, giao lại việc này là chạy lại" });
        continue;
      }
      nghe = Date.now();
      if (st.fail) return report(job.id, { error: `Topaz Web báo: ${st.fail}` });
      if (st.done && st.dl) break;
      if (Date.now() - lastStep > 30_000) {
        lastStep = Date.now();
        await report(job.id, { step: `Topaz Web đang chạy ${job.__name || ""}${st.prog ? ` (${st.prog})` : ""}` });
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
    try {
      if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
    } catch {
      /* đã đóng */
    }
    HIDDEN.delete(wc.id);
    if (!w.isDestroyed()) w.destroy();
    fs.rm(tmpDir, { recursive: true, force: true }, () => {});
  }
}

/* -------- nhiều ô của 1 ảnh lớn: 1 lượt Topaz -------- */
const O_RE = /-o\d+$/;
const LO_MAX = 6; // Topaz Web nhận 6 ảnh 1 lượt (thử 15/12)
function cungLo(a, b) {
  return (
    (b.tool || "topaz") === "topaz" &&
    String(b.name || "").replace(O_RE, "") === String(a.name || "").replace(O_RE, "") &&
    O_RE.test(b.name || "") &&
    b.model === a.model &&
    Number(b.scale) === Number(a.scale) &&
    (b.creativity || "") === (a.creativity || "") &&
    (b.color ?? null) === (a.color ?? null) &&
    (b.face ?? null) === (a.face ?? null) &&
    (b.workflow || "") === (a.workflow || "")
  );
}

/** chờ 1 file tải về từ cửa sổ wc (đặt trước khi bấm tải) */
function choTai(wc, dir, ms) {
  return new Promise((resolve) => {
    const ses = session.fromPartition("persist:web-topaz");
    const on = (_e, item, from) => {
      if (!from || from.id !== wc.id) return;
      ses.removeListener("will-download", on);
      const fp = path.join(dir, item.getFilename() || `topaz-${Date.now()}.png`);
      item.setSavePath(fp);
      item.once("done", (_ev, state) => resolve(state === "completed" ? fp : null));
    };
    ses.on("will-download", on);
    setTimeout(() => {
      ses.removeListener("will-download", on);
      resolve(null);
    }, ms);
  });
}

/** tốc độ gửi đo ở ô gần nhất (byte / giây); chậm hơn CHAM thì ô sau nén mạnh hơn */
let tocDo = 0;
const CHAM = 300 * 1024;
/** gửi 1 ô kết quả lên, rớt mạng thì gửi lại 1 lần trước khi báo lỗi (1 ô lỗi là hỏng cả ảnh) */
async function guiO(id, bytes, name) {
  const type = /\.jpe?g$/i.test(name) ? "image/jpeg" : /\.webp$/i.test(name) ? "image/webp" : "image/png";
  for (let lan = 0; lan < 2; lan++) {
    if (lan) await sleep(5000);
    const t = Date.now();
    if (await report(id, {}, { bytes, type, name })) {
      tocDo = bytes.length / Math.max(0.5, (Date.now() - t) / 1000);
      return;
    }
  }
  await report(id, { error: "Gửi ảnh kết quả lên pettaito.com thất bại" });
}

async function runLo(jobs) {
  const t0 = Date.now();
  const n = jobs.length;
  const all = (step) => Promise.all(jobs.map((j) => report(j.id, { step })));
  await all(`đang tải ảnh gốc (${n} ô gửi Topaz 1 lượt)`);
  const files = [];
  for (const j of jobs) {
    const sr = await api(`?src=${encodeURIComponent(j.id)}`);
    if (!sr.ok) {
      for (const x of jobs) await report(x.id, { error: "App không tải được ảnh gốc từ pettaito.com" });
      return;
    }
    const type = (sr.headers.get("content-type") || "image/png").split(";")[0];
    const ext = type === "image/jpeg" ? "jpg" : type === "image/webp" ? "webp" : "png";
    const base = String(j.name || "anh").replace(/[\\/:*?"<>|]+/g, "-");
    files.push({ b64: Buffer.from(await sr.arrayBuffer()).toString("base64"), name: `${base}.${ext}`, type, base });
  }

  webTools.sessionFor("topaz");
  const w = new BrowserWindow({ show: false, width: 1440, height: 960, webPreferences: { partition: "persist:web-topaz", backgroundThrottling: false, spellcheck: false } });
  const wc = w.webContents;
  HIDDEN.add(wc.id);
  canhCuaSo(wc);
  wc.setAudioMuted(true);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pt-tzw-"));
  const xong = new Set();
  let gui = Promise.resolve(); // hàng gửi ô lên web
  let conGui = 0;
  let leTung = false; // lô không chạy được -> chạy lại từng ô như cũ
  const lam = async () => {
    await all("đang mở Topaz Web ẩn");
    await taiTrang(w, "https://app.topazlabs.com/");
    if (webTools.isLogin(wc.getURL())) {
      for (const j of jobs) {
        xong.add(j.id);
        await report(j.id, { error: `Topaz Web trong app ${TEN} chưa đăng nhập: anh mở Topaz Web đăng nhập 1 lần, rồi giao lại` });
      }
      return;
    }
    for (let i = 0; i < 40; i++) {
      if (await wc.executeJavaScript(`!!document.querySelector('[data-testid^=workflow-tab-]')`, true).catch(() => false)) break;
      await sleep(1000);
    }
    const job = { ...jobs[0], __files: files.map(({ b64, name, type }) => ({ b64, name, type })) };
    const set = await setupTopaz(wc, job);
    if (set.err || !set.ok) {
      leTung = true;
      return;
    }
    const since = Date.now() - 90_000;
    const r2 = String(await wc.executeJavaScript(`${SUBMIT}()`, true));
    if (!r2.startsWith("ok")) {
      leTung = true;
      return;
    }
    await Promise.all(jobs.map((j) => report(j.id, { step: `Topaz Web đang chạy ${set.name} (${n} ô 1 lượt)`, ...(set.ghi ? { ghi: set.ghi } : {}) })));
    const names = files.map((f) => f.base);
    let lastStep = Date.now();
    let doneAt = 0;
    let nghe = Date.now(); // lần cuối trang Topaz còn trả lời
    while (Date.now() - t0 < MAX_RUN_MS && xong.size < n) {
      await sleep(4000);
      const fd = await wc.executeJavaScript(`${FEED}(${JSON.stringify(names)}, ${since})`, true, 45_000).catch(() => null);
      if (!fd) {
        // trang Topaz đứng hẳn: bỏ cửa sổ này, chạy lại các ô còn thiếu bằng cửa sổ mới
        if (Date.now() - nghe > TREO_MS) break;
        continue;
      }
      nghe = Date.now();
      for (let i = 0; i < n; i++) {
        const j = jobs[i];
        const it = fd[names[i]];
        if (xong.has(j.id) || !it) continue;
        if (/fail|error/i.test(it.st)) {
          xong.add(j.id);
          await report(j.id, { error: `Topaz Web báo lỗi ô ${names[i]}: ${it.st}` });
          continue;
        }
        if (!it.id || !/complete/i.test(it.st)) continue;
        // tải kết quả ô này rồi gửi lên ngay
        const got = choTai(wc, tmpDir, 10 * 60_000);
        const kieu = tocDo && tocDo < CHAM ? "jpeg" : "webp";
        const g = String(await wc.executeJavaScript(`${GET_OUT}(${JSON.stringify(it.id)}, ${JSON.stringify(it.fn)}, ${JSON.stringify(kieu)})`, true).catch(() => "loi"));
        if (!g.startsWith("ok")) continue; // lần sau thử lại
        const fp = await got;
        if (!fp) continue;
        const out = fs.readFileSync(fp);
        xong.add(j.id);
        // xếp hàng gửi, không đứng chờ gửi xong mới tải ô kế. Gửi lần lượt từng ô: 2 ô cuối tới cùng lúc thì máy chủ ghép 2 lần
        conGui++;
        gui = gui.then(() => guiO(j.id, out, path.basename(fp))).finally(() => conGui--);
      }
      const st = await wc.executeJavaScript(STATE, true, 45_000).catch(() => null);
      if (st && st.fail) break;
      if (st && st.done && !doneAt) doneAt = Date.now();
      if (doneAt && Date.now() - doneAt > 90_000) break; // trang báo xong hết mà sổ việc thiếu ô: các ô thiếu chạy lại từng ô
      // đang gửi ảnh thì im: plugin thấy app im mà vẫn hỏi việc đều là biết đang nghẽn ở khâu gửi
      if (!conGui && Date.now() - lastStep > 30_000) {
        lastStep = Date.now();
        for (const j of jobs) if (!xong.has(j.id)) await report(j.id, { step: `Topaz Web đang chạy ${set.name} (${n} ô 1 lượt, xong ${xong.size}/${n})` });
      }
    }
  };
  try {
    await lam();
  } finally {
    await gui;
    try {
      if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
    } catch {
      /* đã đóng */
    }
    HIDDEN.delete(wc.id);
    if (!w.isDestroyed()) w.destroy();
    fs.rm(tmpDir, { recursive: true, force: true }, () => {});
  }
  // ô nào lô không làm được: chạy lại từng ô như cách cũ (chậm hơn nhưng chắc)
  for (const j of jobs) if (leTung || !xong.has(j.id)) await run(j);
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
  canhCuaSo(wc);
  wc.setAudioMuted(true);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pt-cva-"));
  try {
    await report(job.id, { step: "đang mở Canva ẩn" });
    await taiTrang(w, "https://www.canva.com/features/background-remover/");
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

// Ảnh quá 100 triệu điểm ảnh (vd 11648×8736, anh Nam 18/12): Cloudflare không cắt ô nổi, nên app cắt ô trên Mac
// đúng vị trí máy chủ chia (job.o: [{ id, r: [x, y, w, h] }]), mỗi ô JPEG 95 gửi lên (o=1); đủ ô thì máy chủ giao Canva từng ô như thường
async function runCat(job) {
  await report(job.id, { step: "app đang tải ảnh gốc để cắt ô" });
  const sr = await api(`?src=${encodeURIComponent(job.id)}`);
  if (!sr.ok) return report(job.id, { error: "App không tải được ảnh gốc từ pettaito.com để cắt ô" });
  let img = nativeImage.createFromBuffer(Buffer.from(await sr.arrayBuffer()));
  if (img.isEmpty()) return report(job.id, { error: `App ${TEN} không đọc được ảnh gốc để cắt ô (chỉ đọc JPG / PNG): anh xuất ảnh sang JPG hoặc PNG rồi chạy lại` });
  const sz = img.getSize();
  if (job.W && job.H && (sz.width !== job.W || sz.height !== job.H))
    return report(job.id, { error: `App đọc ảnh ra ${sz.width}×${sz.height}, khác cỡ máy chủ đọc ${job.W}×${job.H}: chưa cắt ô` });
  const o = Array.isArray(job.o) ? job.o : [];
  for (let i = 0; i < o.length; i++) {
    const [x, y, width, height] = o[i].r;
    await report(job.id, { step: `app ${TEN} đang cắt ô ${i + 1}/${o.length} trên Mac` });
    const jpg = img.crop({ x, y, width, height }).toJPEG(95);
    if (!jpg || !jpg.length) return report(job.id, { error: `App cắt ô ${i + 1} ra ảnh rỗng` });
    let ok = false;
    for (let k = 0; k < 3 && !ok; k++) {
      ok = await report(o[i].id, { o: 1 }, { bytes: jpg, type: "image/jpeg", name: `${job.name}-o${i + 1}.jpg` });
      if (!ok) await sleep(3000);
    }
    if (!ok) return report(job.id, { error: `Gửi ô ${i + 1}/${o.length} lên pettaito.com thất bại` });
  }
  img = null;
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
