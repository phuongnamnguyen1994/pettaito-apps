// Ghép dính cửa sổ kiểu Blender (chỉ chạy ở app chính, là "bộ não" chung cho mọi cửa sổ):
// - kéo 1 cửa sổ thả sát cạnh cửa sổ khác (cách ≤ SNAP px) -> hít vào, cao / rộng bằng nhau, thành 1 khối
// - kéo 1 cửa sổ trong khối -> cả khối đi theo; thu nhỏ / bấm vào 1 cửa sổ -> cả khối thu nhỏ / nổi lên
// - kéo đường ranh giữa 2 cửa sổ -> bên này to ra, bên kia nhỏ lại; kéo mép ngoài -> các cửa sổ cùng mép giãn theo
// - "Tách ra (Split)" (chuột phải / menu Window) -> gỡ cửa sổ khỏi khối
// - nhớ khối: mở lại cửa sổ đã từng ghép -> tự về đúng chỗ cạnh khối cũ
// Cửa sổ của app chính và của app con (AI ClickOn, Topaz Web… nói chuyện qua sub.sock) đều đi qua đây.
// File này không gọi Electron: mỗi cửa sổ là 1 "tay cầm" { set(b), cmd(c), grouped(on) } (xem snap-win.js).
const fs = require("fs");

const SNAP = 24; // thả cách cạnh ≤ 24px (khoảng 0,5cm trên màn Mac) thì hít
const TOL = 3; // 2 cạnh lệch ≤ 3px coi như trùng
const MIN_OVERLAP = 60; // 2 cửa sổ phải chồng nhau ít nhất 60px theo chiều kia mới hít
const ANIM_MS = 450; // thời gian trượt mượt khi thả vào chỗ
const INSERT = 90; // thả cửa sổ có tâm cách đường ranh giữa 2 cửa sổ đang dính ≤ 90px -> chen vào giữa
const ECHO_MS = 450; // vừa dời cửa sổ hộ xong: báo vị trí trong khoảng này là của mình, không phải người dùng kéo

const wins = new Map(); // id -> { id, key, h, b, min:{w,h}, vis, mini, group:Set|null, setAt }
let saved = {}; // key -> { g, b } : khối đã ghép (kể cả cửa sổ đang đóng) để mở lại đúng chỗ
let file = null;
let saveTimer = null;
let preview = () => {}; // vẽ khung mờ báo trước chỗ sẽ hít (app chính lo phần vẽ), null = ẩn
let previewFor = null; // cửa sổ đang được kéo có khung báo trước
let previewTimer = null;
let followFlag = 0; // đang thu nhỏ / mở lại cả khối hộ: bỏ qua báo min/restore dội về

const L = (b) => b.x;
const R = (b) => b.x + b.width;
const T = (b) => b.y;
const B = (b) => b.y + b.height;
const near = (a, b, t = TOL) => Math.abs(a - b) <= t;
const same = (a, b) => near(a.x, b.x) && near(a.y, b.y) && near(a.width, b.width) && near(a.height, b.height);
const round = (b) => ({ x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) });
const overlap = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);
/** 2 cửa sổ đang sát cạnh nhau thật (dính) */
function touches(a, c) {
  const vo = overlap(T(a), B(a), T(c), B(c)) >= 20;
  const ho = overlap(L(a), R(a), L(c), R(c)) >= 20;
  return (vo && (near(R(a), L(c)) || near(L(a), R(c)))) || (ho && (near(B(a), T(c)) || near(T(a), B(c))));
}

function load(path) {
  file = path;
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    if (v && typeof v === "object") saved = v;
  } catch {}
}
function persist() {
  if (!file) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.writeFileSync(file, JSON.stringify(saved));
    } catch {}
  }, 800);
}

/** ghi lại vị trí cả khối của w (để lần sau mở lại) */
function remember(w) {
  if (!w.group) return;
  const keyed = [...w.group].filter((m) => m.key);
  if (keyed.length < 1) return;
  // mã khối: lấy mã khối cũ của 1 thành viên (giữ được cửa sổ đang đóng cùng khối), chưa có thì tạo mới
  const g = keyed.map((m) => saved[m.key]?.g).find(Boolean) || `g${Date.now().toString(36)}`;
  for (const m of keyed) saved[m.key] = { g, b: round(m.b) };
  persist();
}
function forget(w) {
  if (!w.key || !saved[w.key]) return;
  const g = saved[w.key].g;
  delete saved[w.key];
  // khối chỉ còn 1 cửa sổ -> bỏ luôn
  const rest = Object.keys(saved).filter((k) => saved[k].g === g);
  if (rest.length < 2) for (const k of rest) delete saved[k];
  persist();
}

function setGroup(members) {
  const g = members.length > 1 ? new Set(members) : null;
  for (const m of members) {
    const was = !!m.group;
    m.group = g;
    if (was !== !!g) m.h.grouped?.(!!g);
  }
}

/** dời cửa sổ m hộ người dùng */
function place(m, b, anim) {
  b = round(b);
  if (same(m.b, b)) return;
  m.b = b;
  m.setAt = Date.now();
  // trượt mượt (lúc thả chuột): trong lúc trượt cửa sổ báo vị trí dở dang -> bỏ qua hẳn
  if (anim) m.animUntil = Date.now() + ANIM_MS;
  m.h.set(b, !!anim);
}

/** cửa sổ mới (app chính hoặc app con) */
function add(id, h, info = {}) {
  const had = wins.get(id);
  if (had) {
    // báo lại (app con nối lại): cập nhật, giữ khối
    had.h = h;
    if (info.b) had.b = round(info.b);
    return had;
  }
  const w = { id, key: info.key || null, h, b: round(info.b || { x: 0, y: 0, width: 800, height: 600 }), min: { w: info.minW || 200, h: info.minH || 150 }, vis: info.vis !== false, mini: false, group: null, setAt: 0 };
  wins.set(id, w);
  restore(w);
  return w;
}

/** mở lại cửa sổ từng nằm trong khối -> về chỗ cũ cạnh các cửa sổ của khối đang mở */
function restore(w) {
  const s = w.key && saved[w.key];
  if (!s) return;
  const anchor = [...wins.values()].find((o) => o !== w && o.key && saved[o.key]?.g === s.g);
  if (!anchor) return;
  const a = saved[anchor.key].b;
  const dx = anchor.b.x - a.x;
  const dy = anchor.b.y - a.y;
  place(w, { x: s.b.x + dx, y: s.b.y + dy, width: s.b.width, height: s.b.height });
  // chỉ ghép lại nếu mở ra đúng là sát cạnh khối cũ (cửa sổ kia đã đổi cỡ thì thôi, để độc lập)
  const group = anchor.group ? [...anchor.group] : [anchor];
  if (group.some((m) => touches(w.b, m.b))) setGroup(prune([...group, w]));
  else forget(w);
}

/** khối chỉ gồm các cửa sổ đang sát nhau: cửa sổ nào đã rời ra (không còn chạm) thì tự độc lập */
function prune(members) {
  const left = new Set(members);
  const parts = [];
  while (left.size) {
    const first = left.values().next().value;
    left.delete(first);
    const part = [first];
    for (let i = 0; i < part.length; i++)
      for (const o of [...left])
        if (touches(part[i].b, o.b)) {
          left.delete(o);
          part.push(o);
        }
    parts.push(part);
  }
  if (parts.length === 1) return parts[0];
  for (const p of parts) {
    setGroup(p);
    if (p.length === 1) forget(p[0]);
  }
  return parts.find((p) => p.includes(members[members.length - 1])) || parts[0];
}
/** kiểm tra lại khối của w: còn sát nhau không */
function check(w) {
  if (w.group) prune([...w.group]);
}

function remove(id) {
  const w = wins.get(id);
  if (!w) return;
  wins.delete(id);
  if (w.group) {
    remember(w); // giữ chỗ trong khối để mở lại
    setGroup([...w.group].filter((m) => m !== w));
    w.group = null;
  }
}

/** người dùng bấm "Tách ra (Split)" */
function split(id) {
  const w = wins.get(id);
  if (!w || !w.group) return false;
  const rest = [...w.group].filter((m) => m !== w);
  setGroup([w]);
  setGroup(rest);
  forget(w);
  if (rest.length > 1) remember(rest[0]);
  return true;
}
/** tách hết cả khối của cửa sổ này */
function splitAll(id) {
  const w = wins.get(id);
  if (!w || !w.group) return false;
  for (const m of [...w.group]) {
    setGroup([m]);
    forget(m);
  }
  return true;
}
/** app con thoát -> bỏ mọi cửa sổ của nó */
function removePrefix(prefix) {
  for (const id of [...wins.keys()]) if (id.startsWith(prefix)) remove(id);
}
const isGrouped = (id) => !!wins.get(id)?.group;

/**
 * cửa sổ báo tin: ev = move | moved | resize | resized | min | restore | focus | show | hide | max
 * b = vị trí mới (toạ độ màn hình)
 */
function report(id, ev, b) {
  const w = wins.get(id);
  if (!w) return;
  if (ev === "show" || ev === "hide") w.vis = ev === "show";
  if (ev === "min" || ev === "restore") {
    w.mini = ev === "min";
    if (!w.mini) check(w);
    if (followFlag || !w.group) return;
    followFlag++;
    try {
      for (const m of w.group) if (m !== w && m.mini !== w.mini) {
        m.mini = w.mini;
        m.h.cmd(w.mini ? "min" : "restore");
      }
    } finally {
      followFlag--;
    }
    return;
  }
  if (ev === "focus") {
    check(w);
    if (w.group) for (const m of w.group) if (m !== w && !m.mini && m.vis) m.h.cmd("raise");
    return;
  }
  if (ev === "max") {
    // phóng to / toàn màn hình -> tự tách khỏi khối (không bóp méo các cửa sổ bên cạnh)
    if (b) w.b = round(b);
    split(id);
    return;
  }
  if (!b) return;
  b = round(b);
  if (ev === "sync") {
    // chỗ thật của cửa sổ (không dời được theo ý mình) -> cập nhật, khối nào không còn sát thì tách
    w.b = b;
    check(w);
    return;
  }
  if (w.animUntil && Date.now() < w.animUntil) return;
  // dội về sau khi mình vừa dời hộ -> chỉ ghi nhận
  if (Date.now() - w.setAt < ECHO_MS) {
    w.b = b;
    return;
  }
  const end = ev === "moved" || ev === "resized";
  if (same(w.b, b)) {
    if (end) finish(w);
    return;
  }
  const old = w.b;
  w.b = b;
  const moving = near(old.width, b.width, 1) && near(old.height, b.height, 1);
  if (w.group) {
    // chỉ kéo theo các cửa sổ đang thật sự sát nhau (tính theo chỗ trước khi kéo)
    w.b = old;
    check(w);
    w.b = b;
  }
  if (w.group) {
    if (moving) moveGroup(w, b.x - old.x, b.y - old.y);
    else resizeGroup(w, old, b);
  }
  if (end) finish(w);
  else if (moving) showPreview(w);
}

/** đang kéo: hiện khung mờ ở chỗ cửa sổ sẽ vào nếu thả tay bây giờ (kiểu Fill & Arrange của macOS) */
function showPreview(w) {
  const plan = w.vis && !w.mini ? findSnap(w) : null;
  const box = plan ? plan.box : null;
  if (box) {
    previewFor = w;
    preview(box);
  } else if (previewFor === w) hidePreview();
  // mất tin "thả chuột" (hiếm) -> tự ẩn khung sau 1,5 giây đứng yên
  clearTimeout(previewTimer);
  if (box) previewTimer = setTimeout(hidePreview, 1500);
}
function hidePreview() {
  clearTimeout(previewTimer);
  if (!previewFor) return;
  previewFor = null;
  preview(null);
}

/** thả chuột: thử hít vào cửa sổ gần nhất, rồi ghi nhớ khối */
function finish(w) {
  hidePreview();
  check(w);
  if (w.vis && !w.mini) trySnap(w);
  if (w.group) remember(w);
}

function moveGroup(w, dx, dy) {
  for (const m of w.group) if (m !== w) place(m, { ...m.b, x: m.b.x + dx, y: m.b.y + dy });
}

/** đổi cỡ 1 cửa sổ trong khối: mọi cạnh nằm trên cùng đường với cạnh vừa kéo đi theo (như Blender) */
function resizeGroup(w, old, nb) {
  const others = [...w.group].filter((m) => m !== w);
  const E = new Map(others.map((m) => [m, { l: L(m.b), r: R(m.b), t: T(m.b), b: B(m.b) }]));
  const oe = { l: L(old), r: R(old), t: T(old), b: B(old) };
  const ne = { l: L(nb), r: R(nb), t: T(nb), b: B(nb) };
  let fixed = false;
  const changed = new Set();
  for (const [lo, hi, dim] of [["l", "r", "w"], ["t", "b", "h"]]) {
    for (const side of [lo, hi]) {
      if (oe[side] === ne[side]) continue;
      const o = oe[side];
      let n = ne[side];
      const hits = [];
      for (const m of others) {
        const e = E.get(m);
        for (const s of [lo, hi]) if (near(e[s], o)) hits.push([m, s]);
      }
      if (!hits.length) continue;
      // không bóp cửa sổ bên cạnh nhỏ hơn cỡ tối thiểu của nó
      for (const [m, s] of hits) {
        const e = E.get(m);
        if (s === lo) n = Math.min(n, e[hi] - m.min[dim]);
        else n = Math.max(n, e[lo] + m.min[dim]);
      }
      if (n !== ne[side]) {
        ne[side] = n;
        fixed = true;
      }
      for (const [m, s] of hits) {
        E.get(m)[s] = n;
        changed.add(m);
      }
    }
  }
  for (const m of changed) {
    const e = E.get(m);
    place(m, { x: e.l, y: e.t, width: e.r - e.l, height: e.b - e.t });
  }
  if (fixed) place(w, { x: ne.l, y: ne.t, width: ne.r - ne.l, height: ne.b - ne.t });
}

// đổi trục: chen theo hàng dọc (trên / dưới) dùng lại đúng code chen theo hàng ngang
const flip = (b) => ({ x: b.y, y: b.x, width: b.height, height: b.width });

/**
 * thả cửa sổ w vào giữa 2 cửa sổ đang dính (tâm w gần đường ranh): 2 bên tự dạt ra nhường chỗ, w nằm giữa.
 * Khung cả khối giữ nguyên, các cửa sổ hai bên co lại theo tỉ lệ. Trả về { box, moves } hoặc null.
 */
function findInsert(w) {
  let best = null;
  const seen = new Set();
  for (const o of wins.values()) {
    if (!o.group || seen.has(o.group) || (w.group && w.group === o.group)) continue;
    seen.add(o.group);
    const members = [...o.group].filter((m) => m.vis && !m.mini);
    if (members.length < 2) continue;
    for (const vert of [false, true]) {
      const F = vert ? flip : (b) => b;
      const wb = F(w.b);
      const cx = wb.x + wb.width / 2;
      const cy = wb.y + wb.height / 2;
      const mb = members.map((m) => ({ m, b: F(m.b), min: vert ? { w: m.min.h, h: m.min.w } : m.min }));
      // đường ranh dọc: cạnh phải của cửa sổ này trùng cạnh trái của cửa sổ kia
      for (const p of mb)
        for (const q of mb) {
          if (p === q || !near(R(p.b), L(q.b)) || overlap(T(p.b), B(p.b), T(q.b), B(q.b)) < MIN_OVERLAP) continue;
          const X = R(p.b);
          const d = Math.abs(cx - X);
          if (d > INSERT) continue;
          const line = mb.filter((e) => near(R(e.b), X) || near(L(e.b), X));
          const y0 = Math.min(...line.map((e) => T(e.b)));
          const y1 = Math.max(...line.map((e) => B(e.b)));
          if (cy < y0 || cy > y1 || (best && best.d <= d)) continue;
          const bl = Math.min(...mb.map((e) => L(e.b)));
          const br = Math.max(...mb.map((e) => R(e.b)));
          const wmin = vert ? w.min.h : w.min.w;
          const cw = Math.max(wmin, Math.min(wb.width, Math.round((br - bl) / 3)));
          const xa = X - cw / 2; // cạnh trái chỗ chen
          const xb = X + cw / 2; // cạnh phải chỗ chen
          if (xa <= bl || xb >= br) continue;
          const sl = (xa - bl) / (X - bl); // bên trái co theo tỉ lệ
          const sr = (br - xb) / (br - X);
          const moves = [];
          let ok = true;
          for (const e of mb) {
            let l = L(e.b);
            let r = R(e.b);
            if (r <= X + TOL) {
              l = bl + (l - bl) * sl;
              r = bl + (r - bl) * sl;
            } else if (l >= X - TOL) {
              l = xb + (l - X) * sr;
              r = xb + (r - X) * sr;
            } else continue; // cửa sổ vắt ngang qua đường ranh (vd 1 cái nằm trên cả 2): giữ nguyên
            if (r - l < e.min.w) ok = false;
            const nb = { x: l, y: e.b.y, width: r - l, height: e.b.height };
            moves.push([e.m, vert ? flip(nb) : nb]);
          }
          if (!ok) continue;
          const box = { x: xa, y: y0, width: cw, height: y1 - y0 };
          best = { d, kind: "insert", group: o.group, box: round(vert ? flip(box) : box), moves };
        }
    }
  }
  return best;
}

/** tìm chỗ hít khi thả w: chen vào giữa khối, hoặc dính vào cạnh gần nhất (≤ SNAP) của cửa sổ khác */
function findSnap(w) {
  if (!w.group) {
    const ins = findInsert(w);
    if (ins) return ins;
  }
  const mine = w.group || new Set([w]);
  let best = null;
  for (const o of wins.values()) {
    if (mine.has(o) || !o.vis || o.mini) continue;
    const a = w.b;
    const c = o.b;
    const vo = overlap(T(a), B(a), T(c), B(c)) >= MIN_OVERLAP;
    const ho = overlap(L(a), R(a), L(c), R(c)) >= MIN_OVERLAP;
    const cands = [];
    if (vo) cands.push(["left", R(c) - L(a)], ["right", L(c) - R(a)]);
    if (ho) cands.push(["top", B(c) - T(a)], ["bottom", T(c) - B(a)]);
    for (const [side, d] of cands) if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { o, side, d };
  }
  if (!best) return null;
  const { o, side, d } = best;
  const horiz = side === "left" || side === "right";
  const dx = horiz ? d : 0;
  const dy = horiz ? 0 : d;
  // cửa sổ lẻ: hít vào + cao (hoặc rộng) bằng cửa sổ kia; cả khối: dời nguyên khối sát vào
  const box =
    mine.size === 1
      ? horiz
        ? { x: w.b.x + dx, y: o.b.y, width: w.b.width, height: o.b.height }
        : { x: o.b.x, y: w.b.y + dy, width: o.b.width, height: w.b.height }
      : null;
  return { kind: "edge", o, dx, dy, mine, box: box ? round(box) : null };
}

/** thả chuột: làm theo chỗ đã tìm (có trượt mượt) */
function trySnap(w) {
  const plan = findSnap(w);
  if (!plan) return false;
  if (plan.kind === "insert") {
    for (const [m, b] of plan.moves) place(m, b, true);
    place(w, plan.box, true);
    setGroup([...plan.group, w]);
  } else {
    if (plan.box) place(w, plan.box, true);
    else for (const m of plan.mine) place(m, { ...m.b, x: m.b.x + plan.dx, y: m.b.y + plan.dy }, true);
    setGroup([...new Set([...plan.mine, ...(plan.o.group || [plan.o])])]);
  }
  remember(w);
  return true;
}

/** app chính đưa hàm vẽ khung báo trước: fn(box | null) */
function setPreview(fn) {
  preview = typeof fn === "function" ? fn : () => {};
}

module.exports = { setPreview, load, add, remove, removePrefix, report, split, splitAll, isGrouped, _wins: wins, _saved: () => saved };
