// Rubber Segment — React Bits (reactbits.dev/micro/rubber-segment), MIT.
// 원본은 React + motion 라이브러리 컴포넌트다. 이 사이트는 React·빌드 없이 ES 모듈만 쓰므로 같은 동작을 DOM으로 옮겼다.
// FCLM: motion 의 spring/tween 은 아래 makeEdge() 로 직접 계산한다(같은 duration·bounce 규약).
//       크기/색 props 는 뺐고 색은 web-ui.css 토큰을 쓴다. 쓰는 곳: 포메이션/팀컬러 분포 전환 (web-ui.js mountPills)

const DILATE = 0.19, HANDOFF = 0.15, FLICK = 110, MAX_VELOCITY = 2000, DEADZONE = 4, SLOP = 10, RUBBER = 0.55;
const STRETCH = 1, SQUASH = 3, GLIDE = 75; // 원본 기본값(stretch 100%, squash 3px, glide 75)
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const rubber = (over, dim) => (over * dim * RUBBER) / (dim + RUBBER * Math.abs(over));
const project = (v) => { const d = 1 - 0.1 * Math.pow(0.05, GLIDE / 100); return ((v / 1000) * d) / (1 - d); };
const velocityOf = (hist, now) => {
  const recent = hist.filter(([t]) => now - t <= 100);
  if (recent.length < 2) return 0;
  const [t0, x0] = recent[0], [t1, x1] = recent[recent.length - 1];
  return t1 - t0 >= 8 ? ((x1 - x0) / (t1 - t0)) * 1000 : 0;
};
const nearestSlot = (slots, x) => {
  let best = 0;
  for (let i = 1; i < slots.length; i++) {
    if (Math.abs((slots[i].l + slots[i].r) / 2 - x) < Math.abs((slots[best].l + slots[best].r) / 2 - x)) best = i;
  }
  return best;
};
const easeOut = (p) => 1 - Math.pow(1 - p, 5); // cubic-bezier(.23,1,.32,1) 근사

// 한 모서리(left/right)의 값. 애니메이션은 항상 하나만 돈다.
function makeEdge(paint) {
  const e = { v: 0, vel: 0, raf: 0, token: 0 };
  e.stop = () => { cancelAnimationFrame(e.raf); e.raf = 0; e.token++; e.vel = 0; };
  e.set = (v) => { e.v = v; paint(); };
  e.jump = (v) => { e.stop(); e.set(v); };
  // 고정 길이 tween (늘어나는 단계)
  e.tween = (to, sec) => {
    e.stop();
    const tok = e.token, from = e.v, t0 = performance.now();
    let last = t0;
    const step = (now) => {
      if (e.token !== tok) return;
      const p = Math.min(1, (now - t0) / (sec * 1000));
      const nv = from + (to - from) * easeOut(p);
      e.vel = (nv - e.v) / Math.max(1, now - last) * 1000;
      last = now;
      e.set(nv);
      if (p < 1) e.raf = requestAnimationFrame(step); else e.raf = 0;
    };
    e.raf = requestAnimationFrame(step);
  };
  // motion 의 spring(duration, bounce) 규약: ω = 2π/duration, ζ = 1 - bounce
  e.spring = (to, sec, bounce, velocity, done) => {
    const v0 = velocity ?? e.vel;
    e.stop();
    const tok = e.token, w = (2 * Math.PI) / sec, z = 1 - bounce;
    let x = e.v, v = v0, last = performance.now();
    const step = (now) => {
      if (e.token !== tok) return;
      let dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      while (dt > 0) {
        const h = Math.min(dt, 1 / 240);
        v += (-w * w * (x - to) - 2 * z * w * v) * h;
        x += v * h;
        dt -= h;
      }
      e.vel = v;
      if (Math.abs(x - to) < 0.02 && Math.abs(v) < 0.5) { e.vel = 0; e.raf = 0; e.set(to); done?.(); return; }
      e.set(x);
      e.raf = requestAnimationFrame(step);
    };
    e.raf = requestAnimationFrame(step);
  };
  return e;
}

// items: [{ value, label }]. 반환 요소: .set(value)(콜백 없이 표시만 바꿈), .value
export function rubberSegment({ items, value, onChange, ariaLabel = "보기 전환", className = "" }) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let index = Math.max(0, items.findIndex((it) => it.value === value));
  let committed = index;
  let slots = [], box = null, innerW = 0, drag = null, gen = 0, handoff = 0;

  const root = document.createElement("div");
  root.className = `rubber-segment ${className}`.trim();
  root.setAttribute("role", "radiogroup");
  root.setAttribute("aria-label", ariaLabel);

  const thumb = document.createElement("div");
  thumb.className = "rubber-segment__thumb";
  thumb.setAttribute("aria-hidden", "true");

  const paint = () => {
    thumb.style.clipPath = `inset(0 ${Math.max(0, innerW - R.v)}px 0 ${Math.max(0, L.v)}px round var(--rs-thumb-radius))`;
  };
  const L = makeEdge(paint), R = makeEdge(paint);

  const copies = [];
  const btns = items.map((it, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "rubber-segment__item";
    b.setAttribute("role", "radio");
    b.textContent = it.label;
    b.addEventListener("pointerdown", (e) => onDown(e, i));
    b.addEventListener("keydown", onKey);
    b.addEventListener("click", (e) => { if (!e.detail && i !== index) { commit(i); jumpTo(i); } }); // 화면낭독기·음성 명령의 누르기 (포인터 없이 click만 온다)
    const c = document.createElement("span");
    c.className = "rubber-segment__item rubber-segment__copy";
    c.textContent = it.label;
    thumb.append(c);
    copies.push(c);
    return b;
  });
  root.append(...btns, thumb);

  const paintChecked = () => btns.forEach((b, i) => {
    b.setAttribute("aria-checked", String(i === index));
    b.tabIndex = i === index ? 0 : -1;
  });

  const jumpTo = (i) => {
    const s = slots[i];
    if (!s) return;
    clearTimeout(handoff); gen++;
    L.jump(s.l); R.jump(s.r);
  };
  const measure = () => {
    if (!root.isConnected) return;
    // 3D 로 뒤집힌 면(감독모드)은 getBoundingClientRect 가 좌우가 뒤집혀 나오므로, 변환에 영향받지 않는 offset* 으로 잰다.
    if (!thumb.offsetWidth) return;
    innerW = thumb.offsetWidth;
    slots = btns.map((b) => ({ l: b.offsetLeft - thumb.offsetLeft, r: b.offsetLeft - thumb.offsetLeft + b.offsetWidth }));
    // 알약 위 글자(선택됨=굵게)는 굵기 때문에 폭이 달라지니, 아래 버튼 자리에 그대로 얹는다.
    copies.forEach((c, i) => { c.style.left = `${slots[i].l}px`; c.style.width = `${slots[i].r - slots[i].l}px`; });
    jumpTo(committed);
  };
  new ResizeObserver(measure).observe(root);
  document.fonts?.ready.then(measure);

  const commit = (i) => {
    committed = i;
    if (i === index) return;
    index = i;
    paintChecked();
    onChange?.(items[i].value, i);
  };

  const land = (to, v, flick, withSquash) => {
    const b = slots[to];
    if (!b) return;
    const g = ++gen;
    const dir = Math.sign((b.l + b.r) / 2 - (L.v + R.v) / 2) || 1;
    const [lead, leadTo, trail, trailTo] = dir > 0 ? [R, b.r, L, b.l] : [L, b.l, R, b.r];
    const vel = (e) => clamp(v === null ? e.vel : v, -MAX_VELOCITY, MAX_VELOCITY);
    lead.spring(leadTo, flick ? 0.4 : 0.3, flick ? 0.2 : 0, vel(lead));
    const tv = vel(trail);
    if (!withSquash) { trail.spring(trailTo, 0.3, 0, tv); return; }
    trail.spring(trailTo + dir * SQUASH, 0.3, 0, tv, () => { if (gen === g) trail.spring(trailTo, 0.16, 0, 0); });
  };
  const travel = (from, to) => {
    const a = slots[from], b = slots[to];
    if (!a || !b) return;
    clearTimeout(handoff); gen++;
    if (reduce) { L.jump(b.l); R.jump(b.r); return; }
    L.tween(b.l + (Math.min(a.l, b.l) - b.l) * STRETCH, DILATE);
    R.tween(b.r + (Math.max(a.r, b.r) - b.r) * STRETCH, DILATE);
    handoff = setTimeout(() => land(to, null, false, true), HANDOFF * 1000);
  };

  const localX = (e) => e.clientX - (box ? box.left : 0);
  function onDown(e, i) {
    if (drag?.live || e.button !== 0) return; // 눌렀다가 밖에서 뗀 낡은 drag 는 덮어쓴다
    box = thumb.getBoundingClientRect();
    const x = localX(e);
    const onThumb = x >= L.v && x <= R.v;
    // 끌어서 옮길 때만 포인터를 붙잡는다. 그냥 클릭에는 capture 이벤트가 끼어들지 않게(브라우저마다 순서가 달라 클릭이 씹힐 수 있다).
    if (onThumb) try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    drag = { id: e.pointerId, x0: x, slot: i, onThumb, live: false, offset: 0, w: 0, hist: [[e.timeStamp, x]] };
    if (onThumb) { clearTimeout(handoff); gen++; L.stop(); R.stop(); }
    else if (!reduce) e.currentTarget.dataset.pressed = "";
  }
  root.addEventListener("pointermove", (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.id || !d.onThumb) return;
    const x = localX(e);
    d.hist.push([e.timeStamp, x]);
    if (d.hist.length > 8) d.hist.shift();
    if (!d.live) {
      if (Math.abs(x - d.x0) < DEADZONE) return;
      d.live = true; d.offset = x - L.v; d.w = R.v - L.v;
      root.dataset.held = "";
    }
    const l = x - d.offset, maxL = innerW - d.w;
    if (reduce) { const c = clamp(l, 0, maxL); L.set(c); R.set(c + d.w); }
    else if (l < 0) { L.set(0); R.set(d.w - rubber(-l, d.w)); }
    else if (l > maxL) { R.set(innerW); L.set(maxL + rubber(l - maxL, d.w)); }
    else { L.set(l); R.set(l + d.w); }
  });
  const release = () => {
    const d = drag;
    drag = null;
    delete root.dataset.held;
    delete btns[d.slot]?.dataset.pressed;
    return d;
  };
  const onUp = (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.id) return;
    release();
    const x = localX(e);
    if (!d.live) {
      if (Math.abs(x - d.x0) <= SLOP && d.slot !== committed) { const from = committed; commit(d.slot); travel(from, d.slot); }
      return;
    }
    const v = velocityOf(d.hist, e.timeStamp);
    const flick = Math.abs(v) > FLICK;
    let to = nearestSlot(slots, (L.v + R.v) / 2 + project(v));
    if (flick && to === committed) to = clamp(to + Math.sign(v), 0, items.length - 1);
    commit(to);
    if (reduce) jumpTo(to); else land(to, v, flick, flick);
  };
  root.addEventListener("pointerup", onUp);
  const onCancel = (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.id) return;
    release();
    if (!d.live) return;
    if (reduce) jumpTo(committed); else land(committed, null, false, false);
  };
  root.addEventListener("pointercancel", onCancel);
  root.addEventListener("lostpointercapture", (e) => { if (drag?.live) onCancel(e); }); // 끌던 중에만. 클릭은 pointerup 이 처리

  function onKey(e) {
    const last = items.length - 1;
    let next = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = Math.min(last, index + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = Math.max(0, index - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    if (next === null) return;
    e.preventDefault();
    if (next === index) return;
    commit(next); jumpTo(next); btns[next].focus();
  }

  root.set = (v) => {
    const i = items.findIndex((it) => it.value === v);
    if (i < 0 || i === index) return;
    index = committed = i;
    paintChecked();
    jumpTo(i);
  };
  Object.defineProperty(root, "value", { get: () => items[index].value });
  paintChecked();
  return root;
}
