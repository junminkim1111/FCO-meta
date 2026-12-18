// Dynamic Menu (designbookmark.com/motion/dynamic-menu): 작은 알약 버튼이 눌리면 패널로 부풀고
// 두 줄 토글이 X로 바뀌며, 선택지가 하나씩 떠오른다. 닫힐 땐 거꾸로 가라앉는다.
// 스프링 값은 원본 그대로 — 폭 320/26, 높이 240/22(조금 무르게, 폭이 먼저 펴진 뒤 내려앉게), 토글 380/24, 선택지 260/22.

const S = (x, k, c) => ({ x, v: 0, t: x, k, c });
const step = (s, dt) => { const a = -s.k * (s.x - s.t) - s.c * s.v; s.v += a * dt; s.x += s.v * dt; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const reduce = matchMedia("(prefers-reduced-motion: reduce)");
const ROW_H = 34, PAD = 6, MAX_H = 360;

// options: [{ value, label, hint? } | { node }] — hint는 오른쪽에 흐리게. floating: 떠 있는 메뉴(열린 채 시작, 닫히면 스스로 사라짐) — 경기장 위 강화 배지용
export function dynamicMenu({ label, options, value = null, onChange, ariaLabel, columns = 1, width = 240, floating = false, headH = 32, onRemove }) {
  const node = document.createElement("div");
  node.className = "dm" + (floating ? " dm-floating" : "");
  node.style.setProperty("--dm-h", `${headH}px`);
  const sizer = document.createElement("span");
  sizer.className = "dm-sizer";
  sizer.ariaHidden = "true";
  const box = document.createElement("div");
  box.className = "dm-box";
  const head = document.createElement("button");
  head.type = "button";
  head.className = "dm-head";
  head.ariaExpanded = "false";
  head.ariaHasPopup = "listbox";
  if (ariaLabel) head.ariaLabel = ariaLabel;
  const text = document.createElement("span");
  text.className = "dm-label";
  const tog = document.createElement("span");
  tog.className = "dm-tog";
  const b1 = document.createElement("i"), b2 = document.createElement("i");
  tog.append(b1, b2);
  head.append(text, tog);
  const list = document.createElement("div");
  list.className = "dm-list";
  list.role = "listbox";
  list.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
  box.append(head, list);
  node.append(sizer, box);

  let open = false, items = [], raf = 0, last = 0, timers = [];
  const W = S(0, 320, 26), H = S(headH, 240, 22), X = S(0, 380, 24);

  function setLabel(t) { text.textContent = t; sizer.textContent = t; }
  function setOptions(opts) {
    items = opts.map((o) => {
      if (o.node) return { el: o.node, s: S(0, 260, 22), o }; // 버튼 대신 넣는 줄 (예: 토글) — 눌러도 메뉴가 닫히지 않는다
      const b = document.createElement("button");
      b.type = "button";
      b.className = "dm-opt";
      b.role = "option";
      if (o.icon) { // 앞에 그림 (SVG 문자열)
        b.classList.add("has-icon");
        b.innerHTML = o.icon;
        const lb = document.createElement("span");
        lb.className = "dm-text";
        lb.textContent = o.label;
        b.append(lb);
      } else b.textContent = o.label;
      if (o.danger) b.classList.add("danger");
      if (o.hint) { const h = document.createElement("span"); h.className = "dm-hint"; h.textContent = o.hint; b.append(h); }
      b.dataset.value = String(o.value);
      b.addEventListener("click", () => { set(false, true); onChange?.(o.value); }); // 고르면 접히는 동작 없이 바로 닫는다
      return { el: b, s: S(0, 260, 22), o };
    });
    list.replaceChildren(...items.map((i) => i.el));
    mark(value);
  }
  function mark(v) {
    value = v;
    for (const i of items) {
      if (i.o.node) continue;
      const on = String(i.o.value) === String(v);
      i.el.classList.toggle("on", on);
      i.el.ariaSelected = String(on);
    }
  }

  const closedW = () => (floating ? head.scrollWidth : node.offsetWidth);
  function set(o, instant = false) {
    if (o === open) return;
    open = o;
    head.ariaExpanded = String(o);
    node.classList.toggle("is-open", o);
    timers.forEach(clearTimeout);
    timers = [];
    const rows = Math.ceil(items.length / columns);
    if (!W.x) W.x = W.t = closedW();
    W.t = o ? Math.max(width, closedW()) : closedW();
    H.t = o ? Math.min(MAX_H, headH + PAD + rows * ROW_H + PAD) : headH;
    X.t = o ? 1 : 0;
    // 한 줄씩 떠오른다 (원본: 열 때 .08 + i*.05초, 닫을 때 역순 .03초). 줄이 많으면 8줄 뒤부턴 함께
    items.forEach((it, i) => {
      const r = Math.min(Math.floor(i / columns), 8);
      const delay = o ? 0.08 + r * 0.05 : (Math.min(rows - 1, 8) - r) * 0.03;
      timers.push(setTimeout(() => { it.s.t = open ? 1 : 0; kick(); }, delay * 1000));
    });
    if (o) {
      list.scrollTop = 0;
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("keydown", onKey, true);
    } else {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", onKey, true);
      if (floating) { // 떠 있는 메뉴는 닫는 순간 바로 없앤다 (접히는 동안 알약이 잔상처럼 남지 않게)
        timers.forEach(clearTimeout); // 줄마다 걸어 둔 가라앉기 타이머가 나중에 프레임을 다시 돌리지 않게
        cancelAnimationFrame(raf);
        raf = 0;
        node.remove();
        onRemove?.();
        return;
      }
    }
    if (instant && !o) { // 스프링을 끝 값으로 옮기고 한 프레임에 정리 (잔상 없이)
      for (const s of [W, H, X, ...items.map((i) => i.s)]) { s.x = s.t = s === W ? closedW() : s === H ? headH : 0; s.v = 0; }
    } else if (reduce.matches) {
      for (const s of [W, H, X, ...items.map((i) => i.s)]) { s.x = s.t; s.v = 0; }
      items.forEach((it) => { it.s.x = it.s.t = o ? 1 : 0; });
    }
    kick();
  }
  function outside(ev) { if (!node.contains(ev.target)) set(false); }
  function onKey(ev) { if (ev.key === "Escape") { ev.stopPropagation(); set(false); head.focus(); } }

  function render() {
    box.style.width = `${W.x.toFixed(2)}px`;
    box.style.height = `${H.x.toFixed(2)}px`;
    box.style.borderRadius = "6px"; // 다른 칸·버튼과 같은 모서리
    const x = clamp(X.x, -0.1, 1.1);
    b1.style.transform = `translateY(${(-3 * (1 - x)).toFixed(2)}px) rotate(${(45 * x).toFixed(2)}deg)`;
    b2.style.transform = `translateY(${(3 * (1 - x)).toFixed(2)}px) rotate(${(-45 * x).toFixed(2)}deg)`;
    for (const it of items) {
      it.el.style.opacity = clamp(it.s.x, 0, 1).toFixed(3);
      it.el.style.transform = `translateY(${((1 - it.s.x) * 14).toFixed(2)}px)`;
    }
  }
  function frame(now) {
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    const all = [W, H, X, ...items.map((i) => i.s)];
    for (let k = 0; k < 4; k++) all.forEach((s) => step(s, dt / 4));
    render();
    if (all.some((s) => Math.abs(s.x - s.t) > 0.002 || Math.abs(s.v) > 0.02)) { raf = requestAnimationFrame(frame); return; }
    all.forEach((s) => { s.x = s.t; s.v = 0; });
    render();
    raf = 0;
    if (!open) {
      box.style.width = "";
      W.x = W.t = 0; // 닫힌 폭은 글자에 맞춰 CSS가 정한다 (라벨이 바뀌어도 맞게)
      if (floating) { node.remove(); onRemove?.(); }
    }
  }
  function kick() {
    if (raf) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }

  head.addEventListener("click", () => set(!open));
  setLabel(label);
  setOptions(options);
  if (floating) requestAnimationFrame(() => set(true));
  return Object.assign(node, {
    setLabel,
    setValue: mark,
    setOptions,
    close: () => set(false),
  });
}
