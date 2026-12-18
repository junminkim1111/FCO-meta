// Adapted from DesignBookmark Goo Menu: https://designbookmark.com/motion/goo-menu
// + 버튼을 누르면 방울이 흘러나오고, SVG goo 필터가 가까운 방울을 녹여 붙여 물방울처럼 떨어져 나간다.
// 스프링은 원본 tokens.css 값에서 시작 (나오기만 더 빠르게). 원본의 '토스트로 변하기'와 숨쉬기는 뺐다 (고르면 팀 칸이 바로 열린다)
const OUT = [420, 20], IN = [520, 34], RELEASE = [300, 12]; // 나오기: 원본 230 15보다 빠르게 (출렁임 비율은 그대로) · --goo-in / --goo-release
const STAGGER = 0.03; // 원본 --goo-stagger 45ms보다 짧게
const SIZE = 28; // CSS .goo의 보조 방울 지름
const OX = 40, OY = 234; // 필터 칸 안에서 + 버튼 가운데 (CSS .goo-layer 위치와 짝)
// + 위로 @, #, > 등 방울을 44px 간격으로 쌓는다.
const homePos = (i) => ({ x: 0, y: -(i + 1) * 44 });

export function mountGooMenu(root, actions) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const S = (x, k = 400, c = 30) => ({ x, v: 0, t: x, k, c });
  const tune = (s, k, c) => { s.k = k; s.c = reduced.matches ? 2 * Math.sqrt(k) : c; }; // 움직임 줄이기: 튀지 않는 임계 감쇠
  const step = (s, dt) => { s.v += (-s.k * (s.x - s.t) - s.c * s.v) * dt; s.x += s.v * dt; };
  const make = (cls, parent, tag = "div") => { const n = document.createElement(tag); n.className = cls; parent.append(n); return n; };

  const layer = make("goo-layer", root), ui = make("goo-ui", root);
  layer.ariaHidden = "true";
  const bubs = actions.map(({ mark, label }) => {
    const blob = make("blob", layer);
    const btn = make("gbtn bub", ui, "button");
    ui.prepend(btn);
    btn.type = "button"; btn.tabIndex = -1; btn.ariaLabel = label; btn.ariaHidden = "true";
    btn.innerHTML = `<span class="bub-icon" aria-hidden="true">${mark}</span><span class="tip" aria-hidden="true">${label}</span>`;
    return { blob, btn, x: S(0), y: S(0), s: S(0.5, 420, 22), pending: null, drag: null };
  });
  const mainBlob = make("blob main-blob", layer);
  const mainBtn = make("gbtn main", ui, "button");
  ui.prepend(mainBtn);
  mainBtn.type = "button"; mainBtn.ariaLabel = "첨부 메뉴"; mainBtn.ariaExpanded = "false";
  mainBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  const plus = mainBtn.firstElementChild;
  const main = { sc: S(1, 520, 16), rot: S(0, 320, 20) };
  const springs = () => [main.sc, main.rot, ...bubs.flatMap((b) => [b.x, b.y, b.s])];

  let open = false, frame = 0, last = 0;
  const kick = () => { if (!frame) { last = performance.now(); frame = requestAnimationFrame(loop); } };
  function setOpen(v) {
    if (v === open) return;
    open = v;
    root.classList.toggle("open", v);
    mainBtn.ariaExpanded = String(v);
    main.rot.t = v ? 135 : 0;
    main.sc.v -= v ? 3 : 1.6;
    bubs.forEach((b, i) => {
      b.btn.tabIndex = v ? 0 : -1;
      b.btn.ariaHidden = String(!v);
      if (v) { b.pending = { t: i * STAGGER, pos: homePos(i), spring: OUT }; b.s.t = 1; tune(b.s, 300, 14); }
      else { b.pending = { t: (bubs.length - 1 - i) * STAGGER * 0.66, pos: { x: 0, y: 0 }, spring: IN }; b.s.t = 0.5; tune(b.s, 420, 30); }
    });
    kick();
  }
  const run = (i) => { setOpen(false); actions[i].run(); };

  mainBtn.addEventListener("click", (e) => { e.stopPropagation(); setOpen(!open); });
  // 방울을 끌면 원래 위치로 돌아오고, 클릭하면 항목을 연다.
  const band = (r, d = 70) => d * (1 - 1 / (r * 0.55 / d + 1));
  bubs.forEach((b, i) => {
    const btn = b.btn;
    let suppressPointerClick = false;
    btn.addEventListener("pointerenter", (e) => {
      if (!open || b.drag || e.pointerType === "touch") return;
      b.s.t = 1.14;
      tune(b.s, 500, 18);
      kick();
    });
    btn.addEventListener("pointerleave", () => {
      if (!open || b.drag) return;
      b.s.t = 1;
      kick();
    });
    btn.addEventListener("pointerdown", (e) => {
      if (!open || !e.isPrimary || e.button !== 0) return;
      suppressPointerClick = false;
      b.drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, live: false };
      try { btn.setPointerCapture(e.pointerId); } catch {}
      b.s.t = 0.92; kick();
    });
    btn.addEventListener("pointermove", (e) => {
      const d = b.drag; if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.x0, dy = e.clientY - d.y0, r = Math.hypot(dx, dy);
      if (!d.live && r > 4) { d.live = true; b.s.t = 1.08; }
      if (!d.live) return;
      const k = band(r) / (r || 1);
      b.pending = null; tune(b.x, 900, 50); tune(b.y, 900, 50); // --spring-follow
      b.x.t = homePos(i).x + dx * k; b.y.t = homePos(i).y + dy * k; kick();
    });
    const up = (e) => {
      const d = b.drag; if (!d || d.id !== e.pointerId) return;
      b.drag = null;
      suppressPointerClick = d.live;
      if (d.live) { tune(b.x, ...RELEASE); tune(b.y, ...RELEASE); b.x.t = homePos(i).x; b.y.t = homePos(i).y; }
      b.s.t = open ? 1 : 0.5;
      kick();
    };
    btn.addEventListener("pointerup", up);
    btn.addEventListener("pointercancel", up);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (open && (!suppressPointerClick || e.detail === 0)) run(i);
    });
  });
  const onDocClick = (e) => { if (open && !root.contains(e.target)) setOpen(false); };
  const onRootKey = (e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); mainBtn.focus(); } };
  document.addEventListener("click", onDocClick);
  root.addEventListener("keydown", onRootKey);

  function render() {
    const mt = `translate(${OX}px,${OY}px) translate(-50%, -50%) scale(${main.sc.x})`;
    mainBlob.style.transform = mainBtn.style.transform = mt;
    plus.style.transform = `rotate(${main.rot.x}deg)`;
    for (const b of bubs) {
      const x = OX + b.x.x - SIZE / 2, y = OY + b.y.x - SIZE / 2, sc = b.s.x;
      const st = 1 + Math.min(Math.hypot(b.x.v, b.y.v) / 2600, 0.32), a = Math.atan2(b.y.v, b.x.v); // 움직이는 방향으로 늘어난다
      b.blob.style.transform = `translate(${x}px,${y}px) rotate(${a}rad) scale(${sc * st},${sc / st})`;
      b.btn.style.transform = `translate(${x}px,${y + SIZE / 2}px) translateY(-50%) scale(${sc})`;
      b.btn.style.opacity = Math.max(0, Math.min(1, (Math.hypot(b.x.x, b.y.x) - 14) / 30)); // 원본 (거리 - 18) / 40을 작은 크기에 맞춤
    }
  }
  // 원본은 페이지 전체에 rAF를 계속 돌린다. 여기선 움직이는 동안만 돈다
  function loop(now) {
    const dt = Math.min((now - last) / 1000, 1 / 30); last = now;
    for (const b of bubs) {
      if (b.pending && (b.pending.t -= dt) <= 0) {
        const p = b.pending; b.pending = null;
        tune(b.x, ...p.spring); tune(b.y, ...p.spring); b.x.t = p.pos.x; b.y.t = p.pos.y;
      }
    }
    for (let n = 0; n < 4; n++) springs().forEach((s) => step(s, dt / 4));
    render();
    const moving = bubs.some((b) => b.pending || b.drag) || springs().some((s) => Math.abs(s.x - s.t) > 0.01 || Math.abs(s.v) > 0.1);
    frame = moving ? requestAnimationFrame(loop) : 0;
  }
  render();
  return {
    close: () => setOpen(false),
    open: () => setOpen(true),
    destroy: () => {
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      root.classList.remove("open");
      document.removeEventListener("click", onDocClick);
      root.removeEventListener("keydown", onRootKey);
      layer.remove();
      ui.remove();
    },
  };
}
