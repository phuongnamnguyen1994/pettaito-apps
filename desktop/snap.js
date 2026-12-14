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
const ECHO_MS = 450; // vừa dời cửa sổ hộ xong: báo vị trí trong khoảng này là của mình, không phải người dùng kéo

const wins = new Map(); // id -> { id, key, h, b, min:{w,h}, vis, mini, group:Set|null, setAt }
let saved = {}; // key -> { g, b } : khối đã ghép (kể cả cửa sổ đang đóng) để mở lại đúng chỗ
let file = null;
let saveTimer = null;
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
function place(m, b) {
  b = round(b);
  if (same(m.b, b)) return;
  m.b = b;
  m.setAt = Date.now();
  m.h.set(b);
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
  if (w.group) {
    if (near(old.width, b.width, 1) && near(old.height, b.height, 1)) moveGroup(w, b.x - old.x, b.y - old.y);
    else resizeGroup(w, old, b);
  }
  if (end) finish(w);
}

/** thả chuột: thử hít vào cửa sổ gần nhất, rồi ghi nhớ khối */
function finish(w) {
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

/** tìm cạnh gần nhất của cửa sổ khác (ngoài khối) để hít vào */
function trySnap(w) {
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
  if (!best) return false;
  const { o, side, d } = best;
  const horiz = side === "left" || side === "right";
  const dx = horiz ? d : 0;
  const dy = horiz ? 0 : d;
  if (mine.size === 1) {
    // cửa sổ lẻ: hít vào + cao (hoặc rộng) bằng cửa sổ kia
    const nb = horiz ? { x: w.b.x + dx, y: o.b.y, width: w.b.width, height: o.b.height } : { x: o.b.x, y: w.b.y + dy, width: o.b.width, height: w.b.height };
    place(w, nb);
  } else {
    // cả khối: dời nguyên khối sát vào
    for (const m of mine) place(m, { ...m.b, x: m.b.x + dx, y: m.b.y + dy });
  }
  const members = new Set([...mine, ...(o.group || [o])]);
  setGroup([...members]);
  remember(w);
  return true;
}

module.exports = { load, add, remove, removePrefix, report, split, splitAll, isGrouped, _wins: wins, _saved: () => saved };
