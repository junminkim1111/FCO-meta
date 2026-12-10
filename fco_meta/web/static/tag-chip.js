// Tag Input — DesignBookmark Motion (designbookmark.com/motion/tag-input).
// 칩은 자기 글자 폭으로 태어나 작은 크기에서 튀어 나오고, 떼면 폭이 줄고 흐려지면서 뒤의 것들이 저절로 밀려 온다.
// 스프링 값은 원본 tags.js 그대로: 폭 340/26, 크기 420/16(태어날 때 .5 → 1, 사라질 때 .6), 투명도 300/26 (stiffness/damping).
// FCLM: 원본은 입력창 안에 칩을 직접 만들지만, 이 사이트의 입력창에는 이미 칩 두 개(#team-chip · #view-chip)가 있어서
//       만들고 지우는 대신 "보이기/숨기기"를 이 스프링으로 움직인다. 원본의 spring 엔진(Motion)은 아래 한 덩어리로 옮겼다.
// 쓰는 곳: 입력창의 팀 칩(@닉네임)과 화면 칩(%화면) (web-ui.js showTeam / showViewTag)

const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const S = (x, k, c) => ({ x, v: 0, t: x, k, c: reduce ? 2 * Math.sqrt(k) : c });
const step = (s, dt) => { s.v += (-s.k * (s.x - s.t) - s.c * s.v) * dt; s.x += s.v * dt; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const states = new WeakMap();
const live = new Set();
let raf = 0, last = 0;

function frame(now) {
  const dt = clamp((now - last) / 1000, 0, 1 / 30); // 첫 프레임 시각이 kick 시각보다 앞설 수 있다
  last = now;
  for (const st of live) {
    for (let i = 0; i < 4; i++) { step(st.w, dt / 4); step(st.s, dt / 4); step(st.o, dt / 4); }
    render(st);
  }
  raf = live.size ? requestAnimationFrame(frame) : 0;
}
const kick = (st) => { live.add(st); if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } };

function clearStyles(chip) {
  for (const p of ["width", "opacity", "transform", "overflow", "marginRight"]) chip.style[p] = "";
}
function render(st) {
  const { chip } = st;
  const done = (s) => Math.abs(s.x - s.t) < 0.02 && Math.abs(s.v) < 0.02;
  if (done(st.w) && done(st.s) && done(st.o)) {
    live.delete(st);
    if (st.on) clearStyles(chip); // 다 자리 잡았으면 원래 레이아웃으로 돌려준다(긴 글자 줄임표 등)
    else { clearStyles(chip); chip.hidden = true; }
    return;
  }
  chip.style.overflow = "hidden"; // 폭이 움직이는 동안만 (끝나면 ✕ 배지가 칩 밖으로 나올 수 있게 푼다)
  chip.style.width = `${Math.max(0, st.w.x).toFixed(2)}px`;
  chip.style.opacity = clamp(st.o.x, 0, 1).toFixed(3);
  chip.style.transform = `scale(${st.s.x.toFixed(4)})`;
  // 사라지는 칩은 사이 간격만큼 음수 여백을 줘서 뒤의 것들이 따라 붙는다
  chip.style.marginRight = st.on ? "" : `${(-st.gap * (1 - clamp(st.w.x / st.full, 0, 1))).toFixed(2)}px`;
}

// 칩을 보이거나(on) 숨긴다(off). 글자를 먼저 바꾸고 부른다.
export function chipShow(chip, on) {
  let st = states.get(chip);
  if (!st) { st = { chip, on: !chip.hidden, w: S(0, 340, 26), s: S(1, 420, 16), o: S(1, 300, 26), full: 0, gap: 0 }; states.set(chip, st); }
  if (on === st.on) {
    if (on && live.has(st)) { st.w.t = naturalWidth(chip, st); } // 움직이는 중에 글자가 바뀌면 새 폭으로
    else if (on && !chip.hidden) { const w = chip.offsetWidth; if (w) st.full = w; }
    return;
  }
  st.on = on;
  st.gap = parseFloat(getComputedStyle(chip.parentElement || chip).columnGap) || 0;
  if (on) {
    const fresh = chip.hidden;
    chip.hidden = false;
    st.full = naturalWidth(chip, st);
    if (fresh || !live.has(st)) { st.w.x = 0; st.s.x = 0.5; st.o.x = 0; st.w.v = st.s.v = st.o.v = 0; }
    st.w.t = st.full; st.s.t = 1; st.o.t = 1;
  } else {
    if (chip.hidden) return;
    if (!live.has(st)) { st.full = chip.offsetWidth; st.w.x = st.full; st.s.x = 1; st.o.x = 1; st.w.v = st.s.v = st.o.v = 0; }
    st.w.t = 0; st.s.t = 0.6; st.o.t = 0;
  }
  kick(st);
}

// 지금 글자 기준의 자연스러운 폭(애니메이션 스타일을 잠깐 풀고 잰다)
function naturalWidth(chip, st) {
  const keep = chip.style.cssText;
  clearStyles(chip);
  const w = chip.offsetWidth;
  chip.style.cssText = keep;
  st.full = w;
  return w;
}
